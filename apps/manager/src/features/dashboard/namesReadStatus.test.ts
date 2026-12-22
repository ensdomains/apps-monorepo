import { describe, expect, it } from 'vitest'
import { toChipCount, toNamesReadStatus } from './namesReadStatus'

const read = (overrides: Partial<Parameters<typeof toNamesReadStatus>[0]>) =>
  toNamesReadStatus({
    isScanComplete: true,
    isResolvingAddresses: false,
    isGraceSuccess: true,
    isGraceError: false,
    isSubnamesOnly: false,
    ...overrides,
  })

describe('toNamesReadStatus', () => {
  it.each([
    ['everything read', {}, true, false],
    ['more pages to scan', { isScanComplete: false }, false, false],
    ['an address not known yet', { isResolvingAddresses: true }, false, false],
    ['grace still loading', { isGraceSuccess: false }, false, false],
    [
      'grace failed',
      { isGraceSuccess: false, isGraceError: true },
      false,
      true,
    ],
    [
      'subnames, which no grace name can be, with grace failed',
      { isSubnamesOnly: true, isGraceSuccess: false, isGraceError: true },
      true,
      false,
    ],
    [
      'subnames with an address not known yet',
      { isSubnamesOnly: true, isResolvingAddresses: true },
      false,
      false,
    ],
  ] as const)('%s', (_, overrides, isComplete, isGraceError) => {
    expect(read(overrides)).toEqual({ isComplete, isGraceError })
  })
})

const names = (overrides: Partial<Parameters<typeof toChipCount>[0]> = {}) => ({
  total: 4,
  isPending: false,
  isError: false,
  isComplete: true,
  isResolvingAddresses: false,
  ...overrides,
})

describe('toChipCount', () => {
  it.each([
    ['a finished read', {}, true, 4],
    ['a first read still loading', { isPending: true }, true, undefined],
    ['a failed read', { isError: true }, true, undefined],
    ['an unfinished scan', { isComplete: false }, true, undefined],
    [
      'an unfinished scan whose indexer total is enough',
      { isComplete: false },
      false,
      4,
    ],
    [
      'an indexer total before every address is known',
      { isComplete: false, isResolvingAddresses: true },
      false,
      undefined,
    ],
  ] as const)('%s', (_, overrides, requiresComplete, expected) => {
    expect(toChipCount(names(overrides), requiresComplete)).toBe(expected)
  })
})
