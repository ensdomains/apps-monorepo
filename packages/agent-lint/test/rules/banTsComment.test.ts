import { Linter } from 'eslint'
import { describe, expect, it } from 'vitest'
import { untypedEslintConfig } from '../../src/eslintConfig.ts'

const RULE = '@typescript-eslint/ban-ts-comment'
const ROOT = '/repo'

/** The lines where agent-lint's own settings report `RULE` in `code`. */
const reportedLines = (path: string, code: string): ReadonlyArray<number> =>
  new Linter({ cwd: ROOT })
    .verify(code, [...untypedEslintConfig(ROOT)], {
      filename: `${ROOT}/${path}`,
    })
    .filter((message) => message.ruleId === RULE)
    .map((message) => message.line)

describe('ban-ts-comment in the agent settings', () => {
  it('reports a @ts-expect-error or @ts-ignore with no description, and a @ts-nocheck', () => {
    expect(
      reportedLines(
        'src/a.ts',
        [
          '// @ts-expect-error',
          'export const a: number = "one"',
          '// @ts-ignore',
          'export const b: number = "two"',
          '/* @ts-expect-error - */',
          'export const c: number = "three"',
        ].join('\n'),
      ),
    ).toEqual([1, 3, 5])
    expect(reportedLines('src/b.ts', '// @ts-nocheck\nexport {}')).toEqual([1])
  })

  it('passes a directive that gives its reason, and a @ts-check', () => {
    expect(
      reportedLines(
        'src/a.ts',
        [
          '// @ts-check',
          '// @ts-expect-error the lib types lack JSON.rawJSON',
          'export const a: number = "one"',
          '// @ts-ignore - process is not defined in the browser',
          'export const b: number = "two"',
        ].join('\n'),
      ),
    ).toEqual([])
  })

  it('reports in test files too, where the wiki entry also holds', () => {
    expect(
      reportedLines(
        'src/a.test.ts',
        '// @ts-expect-error\nexport const a: number = "one"',
      ),
    ).toEqual([1])
  })
})
