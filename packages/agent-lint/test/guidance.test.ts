import { describe, expect, it } from 'vitest'
import { withGuidance } from '../src/guidance.ts'

describe('withGuidance', () => {
  it('tells a nested ternary to use match for three or more branches', () => {
    expect(
      withGuidance({
        rule: 'lint/style/noNestedTernary',
        message: 'Do not nest ternary expressions.',
      }).message,
    ).toBe(
      'Do not nest ternary expressions. Three or more branches use match from ts-pattern; two branches may be a ternary.',
    )
  })

  it('adds the guidance to the first line, the one the report prints', () => {
    expect(
      withGuidance({
        rule: 'lint/style/noNestedTernary',
        message: 'Do not nest ternary expressions.\nMore detail.',
      }).message.split('\n'),
    ).toEqual([
      'Do not nest ternary expressions. Three or more branches use match from ts-pattern; two branches may be a ternary.',
      'More detail.',
    ])
  })

  it('leaves a rule without guidance as it is', () => {
    const finding = { rule: 'lint/style/useConst', message: 'Use const.' }
    expect(withGuidance(finding)).toBe(finding)
  })
})
