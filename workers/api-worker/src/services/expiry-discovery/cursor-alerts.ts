import { TaggedError } from '@ens-apps/utils/neverthrow'
import { fromAsyncThrowable } from 'neverthrow'
import * as v from 'valibot'
import { KV_KEY } from '#core/kv/index.js'
import { makeTelegramRequest } from '#services/telegram/utils.js'
import { logger } from '#utils/logger.js'

const STALL_RUN_LIMIT = 3
const SECONDS_PER_HOUR = 3600

const stallStateSchema = v.object({
  hour: v.pipe(v.number(), v.integer(), v.minValue(0)),
  runsByStage: v.record(
    v.string(),
    v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(STALL_RUN_LIMIT)),
  ),
})

type StallState = v.InferOutput<typeof stallStateSchema>

type StageProgress = {
  readonly stageId: string
  readonly cursorStart: number
  readonly queryCursor: number
  readonly cursorEnd: number
  readonly hasMore: boolean
}

class ExpiryCursorAlertError extends TaggedError('EXPIRY_CURSOR_ALERT_ERROR')<{
  readonly cause: unknown
}> {}

const toAlertError = (cause: unknown) => new ExpiryCursorAlertError({ cause })

const skippedRanges = (
  stages: readonly StageProgress[],
  savedStageIds: readonly string[],
) =>
  stages
    .filter(
      ({ stageId, cursorStart, queryCursor, cursorEnd }) =>
        savedStageIds.includes(stageId) &&
        cursorStart < queryCursor &&
        queryCursor <= cursorEnd,
    )
    .map(
      ({ stageId, cursorStart, queryCursor }) =>
        `${stageId}: skipped expiry timestamps (${cursorStart}, ${queryCursor}]`,
    )

const advanceStallState = (
  nowSec: number,
  previous: StallState | undefined,
  stages: readonly StageProgress[],
): { readonly state: StallState; readonly alerts: readonly string[] } => {
  const hour = Math.floor(nowSec / SECONDS_PER_HOUR)
  if (previous && previous.hour >= hour) {
    return { state: previous, alerts: [] }
  }
  const previousRuns = previous?.hour === hour - 1 ? previous.runsByStage : {}
  const counts = stages.map(({ stageId }) => ({
    stageId,
    runs: (previousRuns[stageId] ?? 0) + 1,
  }))
  return {
    state: {
      hour,
      runsByStage: Object.fromEntries(
        counts.map(({ stageId, runs }) => [
          stageId,
          Math.min(runs, STALL_RUN_LIMIT),
        ]),
      ),
    },
    alerts: counts
      .filter(({ runs }) => runs === STALL_RUN_LIMIT)
      .map(
        ({ stageId, runs }) =>
          `${stageId}: cursor stalled for ${runs} consecutive runs`,
      ),
  }
}

const recordStalls = fromAsyncThrowable(
  async (kv: KVNamespace, nowSec: number, stages: readonly StageProgress[]) => {
    const stalled = stages.filter(
      ({ hasMore, cursorEnd, queryCursor }) =>
        hasMore && cursorEnd === queryCursor,
    )
    if (stalled.length === 0) return []

    const key = KV_KEY.EXPIRY_DISCOVERY.STALL_STATE
    const stored = await kv.get(key, 'json')
    const parsed = v.safeParse(stallStateSchema, stored)
    const previous = parsed.success ? parsed.output : undefined
    const { state, alerts } = advanceStallState(nowSec, previous, stalled)
    if (state !== previous) await kv.put(key, JSON.stringify(state))
    return alerts
  },
  toAlertError,
)

const sendAlert = fromAsyncThrowable(
  async (token: string, chatId: string, text: string) =>
    makeTelegramRequest(token, 'sendMessage', { chat_id: chatId, text }),
  toAlertError,
)

export async function reportExpiryCursorAlerts({
  env,
  nowSec,
  savedStageIds,
  stages,
}: {
  readonly env: CloudflareBindings
  readonly nowSec: number
  readonly savedStageIds: readonly string[]
  readonly stages: readonly StageProgress[]
}): Promise<void> {
  const stalls = await recordStalls(env.KV, nowSec, stages)
  if (stalls.isErr()) {
    logger.error('Failed to track expiry stage stalls', { error: stalls.error })
  }

  const alerts = [
    ...skippedRanges(stages, savedStageIds),
    ...stalls.unwrapOr([]),
  ]
  if (alerts.length === 0) return
  logger.warn('Expiry discovery cursor alert', { alerts })

  const chatId = env.TELEGRAM?.ALERT_CHAT_ID?.trim()
  if (!chatId) return
  const token = env.TELEGRAM_BOT_TOKEN
  if (!token) {
    logger.error('Expiry cursor Telegram alert failed: token is not configured')
    return
  }
  const sent = await sendAlert(
    token,
    chatId,
    [`Expiry discovery cursor alert (${env.CHAIN})`, ...alerts].join('\n'),
  ).andThen((result) => result)
  if (sent.isErr()) {
    logger.error('Expiry cursor Telegram alert failed')
  }
}
