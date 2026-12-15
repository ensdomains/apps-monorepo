import { describe, expect, it } from 'vitest'
import { formatUsd } from './formatUsdCeil'

describe('formatUsd', () => {
  it('formats numbers as USD with two decimal places', () => {
    expect(formatUsd(5)).toBe('$5.00')
    expect(formatUsd(100)).toBe('$100.00')
    expect(formatUsd(0)).toBe('$0.00')
    expect(formatUsd(1000)).toBe('$1,000.00')
  })

  it('does not round to whole dollars', () => {
    expect(formatUsd(99.93)).toBe('$99.93')
    expect(formatUsd(5.5)).toBe('$5.50')
  })

  it('returns "—" for non-finite values', () => {
    expect(formatUsd(NaN)).toBe('—')
    expect(formatUsd(Infinity)).toBe('—')
    expect(formatUsd(-Infinity)).toBe('—')
  })
})
