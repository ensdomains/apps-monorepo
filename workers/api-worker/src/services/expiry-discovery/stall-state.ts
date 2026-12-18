import * as v from 'valibot'

const STALL_RUN_LIMIT = 3
const SECONDS_PER_HOUR = 3600

export const stallStateSchema = v.object({
  hour: v.pipe(v.number(), v.integer(), v.minValue(0)),
  runsByStage: v.record(
    v.string(),
    v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(STALL_RUN_LIMIT)),
  ),
})

export type StallState = v.InferOutput<typeof stallStateSchema>

export type StageProgress = {
  readonly stageId: string
  readonly cursorStart: number
  readonly queryCursor: number
  readonly cursorEnd: number
  readonly hasMore: boolean
}

/** Stages that still have pages left but did not move past where they started reading. */
export const getStalledStages = (
  stages: readonly StageProgress[],
): readonly StageProgress[] =>
  stages.filter(
    ({ hasMore, cursorEnd, queryCursor }) =>
      hasMore && cursorEnd === queryCursor,
  )

/** Counts consecutive hourly stalls per stage; alerts once when a stage reaches the limit. */
export const advanceStallState = (
  nowSec: number,
  previous: StallState | undefined,
  stalled: readonly StageProgress[],
): { readonly state: StallState; readonly alerts: readonly string[] } => {
  const hour = Math.floor(nowSec / SECONDS_PER_HOUR)
  if (previous && previous.hour >= hour) {
    return { state: previous, alerts: [] }
  }
  const previousRuns = previous?.hour === hour - 1 ? previous.runsByStage : {}
  const counts = stalled.map(({ stageId }) => ({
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
