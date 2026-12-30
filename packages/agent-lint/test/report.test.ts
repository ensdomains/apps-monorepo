import { describe, expect, it } from 'vitest'
import { formatReport, summarizeUntyped } from '../src/report.ts'
import type { Finding, RatedFinding, UntypedFile } from '../src/types.ts'

const none = { base: 'abcdef1234567', checked: 3, findings: [], errors: [] }

const untypedFile = (path: string): UntypedFile => ({
  path,
  reason: 'no tsconfig.json in its folder or any folder above it',
})

describe('summarizeUntyped', () => {
  it('counts the files per folder, the folder with most files first, and keeps each reason', () => {
    const files = [
      untypedFile('packages/b/vitest.config.ts'),
      untypedFile('packages/a/src/x.test.ts'),
      untypedFile('packages/a/src/y.test.ts'),
    ]
    expect(summarizeUntyped(files)).toEqual({
      count: 3,
      folders: [
        { folder: 'packages/a/src', count: 2 },
        { folder: 'packages/b', count: 1 },
      ],
      files,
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

  it('names each file linted without types and why, one line each, under the head line', () => {
    expect(
      formatReport({
        ...none,
        untyped: [
          {
            path: 'packages/tm/src/x.test.ts',
            reason: 'packages/tm/tsconfig.json excludes it',
          },
          untypedFile('vitest.config.ts'),
        ],
      }),
    ).toBe(
      [
        'agent-lint: no new problems in 3 changed file(s) since abcdef123.',
        'agent-lint linted 2 changed file(s) without type information, so the ESLint rules that read types did not run on them:',
        '  packages/tm/src/x.test.ts: packages/tm/tsconfig.json excludes it',
        '  vitest.config.ts: no tsconfig.json in its folder or any folder above it',
      ].join('\n'),
    )
  })

  it('names every such file, however many', () => {
    const untyped = Array.from({ length: 12 }, (_, i) =>
      untypedFile(`f${i}/vite.config.ts`),
    )
    const lines = formatReport({ ...none, untyped }).split('\n')
    expect(lines).toHaveLength(1 + 1 + 12)
    expect(lines.at(-1)).toBe(
      '  f11/vite.config.ts: no tsconfig.json in its folder or any folder above it',
    )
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
      untyped: [untypedFile('vitest.config.ts')],
    })
    expect(text.indexOf('linted 1 changed file(s)')).toBeGreaterThan(
      text.indexOf('1 new problem(s)'),
    )
    expect(text.indexOf('linted 1 changed file(s)')).toBeLessThan(
      text.indexOf('src/a.ts'),
    )
  })

  it('groups the findings Biome fixes by itself under the one command that fixes them', () => {
    const sorted = (path: string, line: number): RatedFinding => ({
      ...finding(path, 'error'),
      rule: 'lint/nursery/useSortedClasses',
      line,
      message: 'These CSS classes should be sorted.',
    })
    const lines = formatReport({
      ...none,
      findings: [
        finding('src/a.ts', 'error'),
        sorted('src/b.tsx', 3),
        sorted('src/b.tsx', 9),
      ],
      untyped: [],
      selfFixes: [
        {
          rule: 'lint/nursery/useSortedClasses',
          command: 'biome lint --write --only=nursery/useSortedClasses x',
          findings: 2,
          paths: ['src/b.tsx'],
        },
      ],
    }).split('\n')
    expect(lines[0]).toBe(
      'agent-lint: 3 new problem(s) in 2 file(s) since abcdef123: 3 error(s), 0 warning(s).',
    )
    expect(lines.filter((line) => line.includes('These CSS classes'))).toEqual(
      [],
    )
    const start = lines.indexOf(
      'lint/nursery/useSortedClasses: 2 finding(s) in 1 file(s), which Biome fixes by itself. These files had no such finding before the change, so the command sorts only class lists the change wrote. Run it from any folder:',
    )
    expect(lines.slice(start + 1, start + 4)).toEqual([
      '  biome lint --write --only=nursery/useSortedClasses x',
      '  src/b.tsx:3  error',
      '  src/b.tsx:9  error',
    ])
  })

  it('lists a class-order finding in a file the command does not cover as an ordinary finding', () => {
    const sorted = (path: string, line: number): RatedFinding => ({
      ...finding(path, 'error'),
      rule: 'lint/nursery/useSortedClasses',
      line,
      message: 'These CSS classes should be sorted.',
    })
    const lines = formatReport({
      ...none,
      findings: [sorted('src/b.tsx', 3), sorted('src/old.tsx', 7)],
      untyped: [],
      selfFixes: [
        {
          rule: 'lint/nursery/useSortedClasses',
          command: 'biome lint --write --only=nursery/useSortedClasses x',
          findings: 1,
          paths: ['src/b.tsx'],
        },
      ],
    }).split('\n')
    expect(lines.filter((line) => line.includes('These CSS classes'))).toEqual([
      '      7  error    lint/nursery/useSortedClasses  These CSS classes should be sorted.',
    ])
    expect(lines).toContain('src/old.tsx')
    expect(lines).toContain('  src/b.tsx:3  error')
    expect(lines).not.toContain('  src/old.tsx:7  error')
  })
})

describe('files it does not lint', () => {
  it('names each one with why, under the head line', () => {
    const lines = formatReport({
      ...none,
      untyped: [],
      skipped: [{ path: 'src/link.ts', reason: 'a symbolic link' }],
    }).split('\n')
    expect(lines.slice(1, 3)).toEqual([
      'agent-lint did not lint 1 changed file(s):',
      '  src/link.ts: a symbolic link',
    ])
  })
})

describe('a check that could not finish', () => {
  it('says so in the first line, and never that there are no new problems', () => {
    const lines = formatReport({
      ...none,
      errors: ['biome did not start: not found'],
      untyped: [],
    }).split('\n')
    expect(lines[0]).toBe(
      'agent-lint could not finish 1 check(s), so this report is incomplete: 0 new problem(s) in 0 file(s) since abcdef123 in the checks that ran.',
    )
    expect(lines.join('\n')).not.toContain('no new problems')
    expect(lines).toContain('  biome did not start: not found')
  })
})

describe('findings that were there before the change', () => {
  const old = (line: number): Finding => ({
    tool: 'eslint',
    rule: 'agent/no-unchecked-cast',
    path: 'src/old.ts',
    line,
    endLine: line,
    message: 'This cast narrows `unknown` without a check.',
    reason: 'changed-line',
  })

  it('says how many were left out and names each by its place and rule, right under the head line', () => {
    const lines = formatReport({
      ...none,
      untyped: [],
      preExisting: [old(52), old(60)],
    }).split('\n')
    expect(lines.slice(1, 4)).toEqual([
      '2 finding(s) on the changed lines were already there before the change and are not counted:',
      '  src/old.ts:52  agent/no-unchecked-cast',
      '  src/old.ts:60  agent/no-unchecked-cast',
    ])
  })

  it('keeps them apart from the new findings, which are listed and counted as before', () => {
    const text = formatReport({
      ...none,
      findings: [finding('src/a.ts', 'error')],
      untyped: [],
      preExisting: [old(52)],
    })
    expect(text.split('\n')[0]).toBe(
      'agent-lint: 1 new problem(s) in 1 file(s) since abcdef123: 1 error(s), 0 warning(s).',
    )
    expect(text).toContain(
      '\nsrc/a.ts\n      2  error    lint/suspicious/noExplicitAny  Unexpected any.',
    )
    expect(text).toContain('  src/old.ts:52  agent/no-unchecked-cast')
  })

  it('says nothing of them when there were none', () => {
    const text = formatReport({ ...none, untyped: [], preExisting: [] })
    expect(text).not.toContain('already there before the change')
  })

  it('says plainly that compiler findings are not compared with the base, when one is listed', () => {
    const compiler: RatedFinding = {
      ...finding('src/a.ts', 'error'),
      tool: 'tsc',
      rule: 'TS2532',
      message: "Object is possibly 'undefined'.",
    }
    const withCompiler = formatReport({
      ...none,
      findings: [compiler],
      untyped: [],
    })
    const withoutCompiler = formatReport({
      ...none,
      findings: [finding('src/a.ts', 'error')],
      untyped: [],
    })
    expect(withCompiler).toContain(
      'The compiler stage (TS codes) is not run on the base version, so it still counts every finding on a changed line, also one that was there before.',
    )
    expect(withoutCompiler).not.toContain('The compiler stage')
  })
})
