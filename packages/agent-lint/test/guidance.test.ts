import { describe, expect, it } from 'vitest'
import { GUIDANCE, withGuidance } from '../src/guidance.ts'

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

  it('replaces the naming-convention pattern with the name to write', () => {
    expect(
      withGuidance({
        rule: '@typescript-eslint/naming-convention',
        message:
          'Variable name `found` must match the RegExp: /^(?:(?:is|has|should|can|cannot)[A-Z0-9]|(?:IS|HAS|SHOULD|CAN)_[A-Z0-9_]+$)/u',
      }).message,
    ).toBe(
      'A boolean starts with is, has, should or can: write `isFound` for `found`.',
    )
  })

  it('asks for a name that starts with is, has, should or can when the name ends in s, where is would not read', () => {
    expect(
      withGuidance({
        rule: '@typescript-eslint/naming-convention',
        message: 'Variable name `fits` must match the RegExp: /^(?:is)/u',
      }).message,
    ).toBe(
      'A boolean starts with is, has, should or can: write a name for `fits` that starts with one of them.',
    )
  })

  it('still says what to write when the message names no variable', () => {
    expect(
      withGuidance({
        rule: '@typescript-eslint/naming-convention',
        message: 'Something else.',
      }).message,
    ).toBe('A boolean starts with is, has, should or can: write `isReady`.')
  })

  it('tells a leaky && to make its left side a boolean', () => {
    expect(
      withGuidance({
        rule: '@eslint-react/no-leaked-conditional-rendering',
        message:
          'Potential leaked value that might cause unintentionally rendered values or rendering crashes.',
      }).message,
    ).toBe(
      'Potential leaked value that might cause unintentionally rendered values or rendering crashes. Make the left side of && a boolean, such as `count > 0 && ...` or `value != null && ...`.',
    )
  })

  it('gives every guided message in one line', () => {
    expect(
      Object.values(GUIDANCE).filter((guide) =>
        guide('Message.').includes('\n'),
      ),
    ).toEqual([])
  })
})
