import { describe, expect, it } from 'vitest'
import { countSubnames, getSubnameCount } from './subnameCounts'

const OWNED = [
  'alice.eth',
  'pay.alice.eth',
  'team.alice.eth',
  'dev.team.alice.eth',
  'bob.eth',
]

describe('countSubnames', () => {
  it('counts every owned name below a name, at any depth', () => {
    const counts = countSubnames(OWNED)

    expect(counts.get('alice.eth')).toBe(3)
    expect(counts.get('team.alice.eth')).toBe(1)
    expect(counts.get('dev.team.alice.eth')).toBeUndefined()
    expect(counts.get('bob.eth')).toBeUndefined()
  })

  it('counts a name once when several accounts own it', () => {
    const counts = countSubnames(['pay.alice.eth', 'pay.alice.eth'])

    expect(counts.get('alice.eth')).toBe(1)
  })
})

describe('getSubnameCount', () => {
  const data = countSubnames(OWNED)

  it.each([
    ['a parent with several', { data, isError: false }, 'alice.eth', 3],
    ['a name with none', { data, isError: false }, 'bob.eth', 0],
    [
      'counts a refetch failed to replace',
      { data, isError: true },
      'alice.eth',
      3,
    ],
    [
      'a first read in flight',
      { data: undefined, isError: false },
      'alice.eth',
      'pending',
    ],
    [
      'a first read that failed',
      { data: undefined, isError: true },
      'alice.eth',
      'unavailable',
    ],
  ] as const)('reads %s', (_, state, name, expected) => {
    expect(getSubnameCount(state, name)).toBe(expected)
  })
})
