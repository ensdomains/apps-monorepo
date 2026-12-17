import { describe, expect, it } from 'vitest'
import { formatReport, summarizeUntyped } from '../src/report.ts'
import type { RatedFinding } from '../src/types.ts'

const none = { base: 'abcdef1234567', checked: 3, findings: [], errors: [] }

describe('summarizeUntyped', () => {
  it('counts the files per folder, the folder with most files first', () => {
    expect(
      summarizeUntyped([
        'packages/b/vitest.config.ts',
        'packages/a/src/x.test.ts',
        'packages/a/src/y.test.ts',
      ]),
    ).toEqual({
      count: 3,
      folders: [
        { folder: 'packages/a/src', count: 2 },
        { folder: 'packages/b', count: 1 },
      ],
      files: [
        'packages/b/vitest.config.ts',
        'packages/a/src/x.test.ts',
        'packages/a/src/y.test.ts',
      ],
    })
  })

  it('has nothing to count when every file had types', () => {
    expect(summarizeUntyped([])).toEqual({ count: 0, folders: [], files: [] })
  })
})

const finding = (
  path: string,
  severity: 'error' | 'warning',
): RatedFinding => ({
  tool: 'biome',
  rule: 'lint/suspicious/noExplicitAny',
  path,
  line: 2,
  endLine: 2,
  message: 'Unexpected any.',
  reason: 'changed-line',
  severity,
})

describe('formatReport', () => {
  it('tells the reader to rewrite the code or raise the rule, and names no suppression form to write', () => {
    const text = formatReport({
      ...none,
      findings: [finding('src/a.ts', 'error')],
      untyped: [],
    })
    expect(text).toContain('Fix these by rewriting the code')
    expect(text).toContain('raise it with the owner')
    expect(text).not.toMatch(/\/\/\s*(?:biome-ignore|eslint-disable)/u)
  })

  it('counts errors and warnings in the head line and marks each finding', () => {
    const lines = formatReport({
      ...none,
      findings: [
        finding('src/a.ts', 'error'),
        finding('src/a.test.ts', 'warning'),
      ],
      untyped: [],
    }).split('\n')
    expect(lines[0]).toBe(
      'agent-lint: 2 new problem(s) in 2 file(s) since abcdef123: 1 error(s), 1 warning(s).',
    )
    expect(lines).toContain(
      '      2  error    lint/suspicious/noExplicitAny  Unexpected any.',
    )
    expect(lines).toContain(
      '      2  warning  lint/suspicious/noExplicitAny  Unexpected any.',
    )
  })

  it('says that warnings do not fail the run, only when there are warnings', () => {
    const note = 'Warnings are findings in tests'
    expect(
      formatReport({
        ...none,
        findings: [finding('src/a.test.ts', 'warning')],
        untyped: [],
      }),
    ).toContain(note)
    expect(
      formatReport({
        ...none,
        findings: [finding('src/a.ts', 'error')],
        untyped: [],
      }),
    ).not.toContain(note)
  })

  it('says nothing about type information when every file had it', () => {
    expect(formatReport({ ...none, untyped: [] })).toBe(
      'agent-lint: no new problems in 3 changed file(s) since abcdef123.',
    )
  })

  it('counts the files linted without types and names their folders, under the head line', () => {
    expect(
      formatReport({
        ...none,
        untyped: [
          'packages/a/src/x.test.ts',
          'packages/a/src/y.test.ts',
          'packages/b/vitest.config.ts',
        ],
      }),
    ).toBe(
      [
        'agent-lint: no new problems in 3 changed file(s) since abcdef123.',
        'agent-lint linted 3 file(s) outside any tsconfig.json without type information: the ESLint rules that read types did not run on them.',
        '  packages/a/src (2)',
        '  packages/b (1)',
      ].join('\n'),
    )
  })

  it('lists ten folders and counts the rest', () => {
    const untyped = Array.from({ length: 12 }, (_, i) => `f${i}/vite.config.ts`)
    const lines = formatReport({ ...none, untyped }).split('\n')
    expect(lines).toHaveLength(1 + 1 + 10 + 1)
    expect(lines.at(-1)).toBe('  and 2 more folder(s)')
  })

  it('keeps the untyped-files notice ahead of the findings', () => {
    const text = formatReport({
      ...none,
      findings: [
        {
          tool: 'biome',
          rule: 'lint/style/noNestedTernary',
          path: 'src/a.ts',
          line: 4,
          endLine: 4,
          message: 'No nested ternary.',
          reason: 'changed-line',
          severity: 'error',
        },
      ],
      untyped: ['vitest.config.ts'],
    })
    expect(text.indexOf('linted 1 file(s)')).toBeGreaterThan(
      text.indexOf('1 new problem(s)'),
    )
    expect(text.indexOf('linted 1 file(s)')).toBeLessThan(
      text.indexOf('src/a.ts'),
    )
  })
})
