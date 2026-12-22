import { describe, expect, it } from 'vitest'
import {
  advanceStallState,
  getStalledStages,
  type StageProgress,
  type StallState,
} from './stall-state.js'

const HOUR = 3600

const stage = (overrides: Partial<StageProgress> = {}): StageProgress => ({
  stageId: 'expiry-30d',
  cursorStart: 100,
  queryCursor: 100,
  cursorEnd: 100,
  hasMore: true,
  ...overrides,
})

/** Runs `advanceStallState` once per entry, carrying the state, and returns each run's alerts. */
const runHours = (hours: readonly number[]) => {
  let state: StallState | undefined
  return hours.map((hour) => {
    const next = advanceStallState(hour * HOUR, state, [stage()])
    state = next.state
    return next.alerts
  })
}

describe('getStalledStages', () => {
  it.each([
    { case: 'pages left and no progress', overrides: {}, stalled: true },
    {
      case: 'pages left and progress',
      overrides: { cursorEnd: 150 },
      stalled: false,
    },
    {
      case: 'a finished window',
      overrides: { hasMore: false },
      stalled: false,
    },
  ])('$case: stalled is $stalled', ({ overrides, stalled }) => {
    expect(getStalledStages([stage(overrides)])).toHaveLength(stalled ? 1 : 0)
  })
})

describe('advanceStallState', () => {
  it('alerts once, on the third consecutive hourly stall', () => {
    expect(runHours([10, 11, 12, 13])).toEqual([
      [],
      [],
      ['expiry-30d: cursor stalled for 3 consecutive runs'],
      [],
    ])
  })

  it('restarts the count after an hour without a stall', () => {
    expect(
      runHours([10, 11, 13, 14, 15]).map((alerts) => alerts.length),
    ).toEqual([0, 0, 0, 0, 1])
  })

  it('counts a second run in the same hour once', () => {
    expect(runHours([10, 10, 10, 11]).flat()).toEqual([])
  })
})
