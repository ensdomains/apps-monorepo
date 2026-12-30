import type { NameHistoryRow } from '@ens-apps/indexer/bigname'
import type { Address } from 'viem'
import { beforeEach, describe, expect, it } from 'vitest'
import { getResolverSetter, isResolverKept, keepResolver } from './oldResolver'

const ALICE = '0x5bb21b30e912871d27182e7b7f9c37c888269cb2'
const BOB = '0x676ad4839a3cbb3739000153e4802bf4ce6aef3f'
const RESOLVER = '0x9f823e71024a295c2ab83972761158103562ceb5'
const OTHER = '0x231b0ee14048e9dccd1d247744d114a4eb5e8e63'

const owner = (address: Address) =>
  ({ type: 'authority', data: { owner: address } }) as NameHistoryRow
const resolver = (address: Address) =>
  ({
    type: 'resolver',
    data: { resolver: { chain_id: 1, address } },
  }) as NameHistoryRow

describe('getResolverSetter', () => {
  it.each([
    [
      'an old owner set it',
      [owner(ALICE), resolver(RESOLVER), owner(BOB)],
      BOB,
    ],
    [
      // The history of starknet.id, after an import for ALICE.
      'the owner set it before an old owner had the name',
      [
        owner(ALICE),
        owner(BOB),
        resolver(RESOLVER),
        resolver(OTHER),
        owner(ALICE),
      ],
      ALICE,
    ],
    [
      'the owner set it again',
      [resolver(RESOLVER), owner(ALICE), resolver(RESOLVER), owner(BOB)],
      ALICE,
    ],
    ['only a different resolver', [resolver(OTHER), owner(BOB)], null],
    ['no owner in the history', [resolver(RESOLVER)], null],
  ] as const)('%s', (_, rows, expected) => {
    expect(getResolverSetter(rows, RESOLVER)).toBe(expected)
  })
})

describe('keepResolver', () => {
  beforeEach(() => localStorage.clear())

  it('remembers one resolver of one name', () => {
    keepResolver('example.com', RESOLVER)
    expect(isResolverKept('example.com', RESOLVER)).toBe(true)
    expect(isResolverKept('example.com', OTHER)).toBe(false)
    expect(isResolverKept('example.org', RESOLVER)).toBe(false)
  })
})
