import { describe, expect, it } from 'vitest'
import { normalizeOrLower } from './normalizeOrLower'

describe('normalizeOrLower', () => {
  it('uses the normalized spelling for history lookups when possible', () => {
    expect(normalizeOrLower('Cafe\u0301.ETH')).toBe('café.eth')
  })

  it('preserves invalid labels in the lowercased lookup key', () => {
    expect(normalizeOrLower('Bad Name.Alice.ETH')).toBe('bad name.alice.eth')
  })
})
