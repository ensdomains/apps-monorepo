import { describe, expect, it } from 'vitest'
import { deploySaltOf, planResolver } from './registration.resolverChoice'

const ADDRESS = '0x00000000000000000000000000000000000000aa'

describe('planResolver', () => {
  it.each([
    ['no choice', undefined, { kind: 'deployable' }],
    ["the wallet's own resolver", { kind: 'wallet' }, { kind: 'deployable' }],
    [
      'an existing resolver',
      { kind: 'existing', address: ADDRESS },
      { kind: 'given', address: ADDRESS },
    ],
    [
      'a new resolver',
      { kind: 'new', salt: 7n },
      { kind: 'deployable', salt: 7n },
    ],
  ] as const)('plans %s', (_, choice, plan) => {
    expect(planResolver(choice)).toEqual(plan)
  })
})

describe('deploySaltOf', () => {
  it('uses the fresh salt only for a new resolver', () => {
    expect(deploySaltOf({ kind: 'new', salt: 7n })).toBe(7n)
    expect(deploySaltOf({ kind: 'wallet' })).toBeUndefined()
    expect(deploySaltOf({ kind: 'existing', address: ADDRESS })).toBeUndefined()
    expect(deploySaltOf(undefined)).toBeUndefined()
  })
})
