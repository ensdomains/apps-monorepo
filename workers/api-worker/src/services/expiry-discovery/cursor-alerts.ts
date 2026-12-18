import { TaggedError } from '@ens-apps/utils/neverthrow'
import { fromAsyncThrowable } from 'neverthrow'
import * as v from 'valibot'
import { KV_KEY } from '#core/kv/index.js'
import { makeTelegramRequest } from '#services/telegram/utils.js'
import { logger } from '#utils/logger.js'
import {
  advanceStallState,
  getStalledStages,
  type StageProgress,
  stallStateSchema,
} from './stall-state.js'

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

const recordStalls = fromAsyncThrowable(
  async (kv: KVNamespace, nowSec: number, stages: readonly StageProgress[]) => {
    const stalled = getStalledStages(stages)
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
