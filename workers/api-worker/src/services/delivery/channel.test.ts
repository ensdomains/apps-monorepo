import { describe, expect, it } from 'vitest'
import { isPushExpirationAhead } from './channel.js'

const NOW = 1_700_000_000_000

describe('isPushExpirationAhead', () => {
  it.each([
    { case: 'no expiry', expirationTime: null, expected: true },
    { case: 'an expiry still ahead', expirationTime: NOW + 1, expected: true },
    { case: 'an expiry at this instant', expirationTime: NOW, expected: false },
    {
      case: 'an expiry already passed',
      expirationTime: NOW - 1,
      expected: false,
    },
  ])('treats $case as $expected', ({ expirationTime, expected }) => {
    expect(isPushExpirationAhead(expirationTime, NOW)).toBe(expected)
  })
})
