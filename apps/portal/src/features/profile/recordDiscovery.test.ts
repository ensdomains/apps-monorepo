import { expect, it } from 'vitest'
import { recordDiscovery } from './recordDiscovery'

it.each([
  [true, true, 0, 'loading'],
  [true, false, 0, 'unavailable'],
  [true, false, 2, 'partial'],
  [false, false, 0, 'empty'],
  [false, true, 2, 'complete'],
] as const)(
  'distinguishes partial=%s fetching=%s count=%s',
  (isPartial, isFetching, count, expected) => {
    expect(recordDiscovery({ isPartial, isFetching, count })).toBe(expected)
  },
)
