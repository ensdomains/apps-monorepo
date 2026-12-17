import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  baseFindingsFrom,
  countKey,
  isParseFailure,
  selectAdded,
  selectNew,
  toolPathKey,
} from '../src/filter.ts'
import type {
  BaseCounts,
  BaseFindings,
  ChangedFile,
  Diagnostic,
} from '../src/types.ts'

const diag = (over: Partial<Diagnostic> = {}): Diagnostic => ({
  tool: 'biome',
  rule: 'lint/style/useBlockStatements',
  path: 'src/a.ts',
  line: 1,
  endLine: 1,
  message: 'm',
  ...over,
})

const modified = (
  ranges: ChangedFile['ranges'],
  path = 'src/a.ts',
): ChangedFile => ({
  path,
  status: 'modified',
  ranges,
})

const noFileRules: ReadonlySet<string> = new Set()

describe('selectNew', () => {
  it('keeps a problem on a changed line and drops one on an untouched line', () => {
    const found = selectNew({
      diagnostics: [
        diag({ line: 5, endLine: 5 }),
        diag({ line: 20, endLine: 20 }),
      ],
      changed: [modified([{ start: 4, end: 6 }])],
      fileLevelRules: noFileRules,
    })
    expect(found.map((f) => [f.line, f.reason])).toEqual([[5, 'changed-line']])
  })

  it('counts a multi-line problem by its first line', () => {
    const problem = diag({ line: 2, endLine: 9 })
    const onLast = selectNew({
      diagnostics: [problem],
      changed: [modified([{ start: 9, end: 9 }])],
      fileLevelRules: noFileRules,
    })
    const onFirst = selectNew({
      diagnostics: [problem],
      changed: [modified([{ start: 2, end: 2 }])],
      fileLevelRules: noFileRules,
    })
    expect([onLast.length, onFirst.length]).toEqual([0, 1])
  })

  it('ignores problems in files the change does not touch', () => {
    const found = selectNew({
      diagnostics: [diag({ path: 'src/other.ts' })],
      changed: [modified([{ start: 1, end: 100 }])],
      fileLevelRules: noFileRules,
    })
    expect(found).toEqual([])
  })

  it('applies whole-file rules only to new names: added files and renames that change the name', () => {
    const rule = 'lint/style/useFilenamingConvention'
    const found = selectNew({
      diagnostics: [
        diag({ rule, path: 'src/renamed.ts', line: 1, endLine: 1 }),
        diag({ rule, path: 'src/kept.ts', line: 1, endLine: 1 }),
        diag({ rule, path: 'lib/moved.ts', line: 1, endLine: 1 }),
      ],
      changed: [
        {
          path: 'src/renamed.ts',
          status: 'renamed',
          oldPath: 'src/x.ts',
          ranges: [],
        },
        modified([{ start: 30, end: 31 }], 'src/kept.ts'),
        {
          path: 'lib/moved.ts',
          status: 'renamed',
          oldPath: 'src/moved.ts',
          ranges: [],
        },
      ],
      fileLevelRules: new Set([rule]),
    })
    expect(found.map((f) => [f.path, f.reason])).toEqual([
      ['src/renamed.ts', 'file-rule'],
    ])
  })

  it('reports problems off the changed lines when the count rose from the base', () => {
    const a = diag({
      tool: 'tsc',
      rule: 'TS2532',
      path: 'src/b.ts',
      line: 3,
      endLine: 3,
    })
    const b = diag({
      tool: 'tsc',
      rule: 'TS2532',
      path: 'src/b.ts',
      line: 8,
      endLine: 8,
    })
    const base: BaseCounts = {
      measured: new Set([toolPathKey('tsc', 'src/b.ts')]),
      counts: new Map([[countKey(a), 1]]),
    }
    const found = selectNew({
      diagnostics: [a, b],
      changed: [],
      fileLevelRules: noFileRules,
      base,
    })
    expect(found.map((f) => [f.line, f.reason, f.note])).toEqual([
      [3, 'count-rose', '1 at the base, 2 now'],
      [8, 'count-rose', '1 at the base, 2 now'],
    ])
  })

  it('treats a measured file with no base entry as having had none', () => {
    const a = diag({
      tool: 'tsc',
      rule: 'TS7006',
      path: 'src/c.ts',
      line: 4,
      endLine: 4,
    })
    const found = selectNew({
      diagnostics: [a],
      changed: [],
      fileLevelRules: noFileRules,
      base: {
        measured: new Set([toolPathKey('tsc', 'src/c.ts')]),
        counts: new Map(),
      },
    })
    expect(found.map((f) => f.reason)).toEqual(['count-rose'])
  })

  it('does not double-report when changed lines already explain the rise', () => {
    const onLine = diag({ line: 5, endLine: 5 })
    const elsewhere = diag({ line: 50, endLine: 50 })
    const found = selectNew({
      diagnostics: [onLine, elsewhere],
      changed: [modified([{ start: 5, end: 5 }])],
      fileLevelRules: noFileRules,
      base: {
        measured: new Set([toolPathKey('biome', 'src/a.ts')]),
        counts: new Map([[countKey(onLine), 1]]),
      },
    })
    expect(found.map((f) => [f.line, f.reason])).toEqual([[5, 'changed-line']])
  })

  const arbRange = fc
    .tuple(fc.integer({ min: 1, max: 200 }), fc.integer({ min: 0, max: 20 }))
    .map(([start, len]) => ({ start, end: start + len }))
  const arbDiag = fc
    .tuple(
      fc.constantFrom('src/a.ts', 'src/b.ts'),
      fc.constantFrom('r1', 'r2'),
      fc.integer({ min: 1, max: 250 }),
      fc.integer({ min: 0, max: 5 }),
    )
    .map(([path, rule, line, span]) =>
      diag({ path, rule, line, endLine: line + span }),
    )
  const arbInput = fc.record({
    diagnostics: fc.array(arbDiag, { maxLength: 30 }),
    ranges: fc.array(arbRange, { maxLength: 6 }),
  })

  it('only ever returns problems it was given', () => {
    fc.assert(
      fc.property(arbInput, ({ diagnostics, ranges }) => {
        const found = selectNew({
          diagnostics,
          changed: [modified(ranges)],
          fileLevelRules: noFileRules,
        })
        const given = new Set(diagnostics)
        expect(
          found.every(({ reason: _r, note: _n, ...d }) =>
            [...given].some((g) => JSON.stringify(g) === JSON.stringify(d)),
          ),
        ).toBe(true)
      }),
    )
  })

  it('keeps every problem that starts on a changed line and nothing else, without a base', () => {
    fc.assert(
      fc.property(arbInput, ({ diagnostics, ranges }) => {
        const found = selectNew({
          diagnostics,
          changed: [modified(ranges)],
          fileLevelRules: noFileRules,
        })
        const touches = (d: Diagnostic) =>
          d.path === 'src/a.ts' &&
          ranges.some((r) => d.line >= r.start && d.line <= r.end)
        expect(found.length).toBe(diagnostics.filter(touches).length)
        expect(
          found.every((f) => touches(f) && f.reason === 'changed-line'),
        ).toBe(true)
      }),
    )
  })

  it('reports nothing off the changed lines when no count rose', () => {
    fc.assert(
      fc.property(arbInput, ({ diagnostics, ranges }) => {
        const counts = new Map(
          [...Map.groupBy(diagnostics, countKey)].map(([key, ds]) => [
            key,
            ds.length,
          ]),
        )
        const found = selectNew({
          diagnostics,
          changed: [modified(ranges)],
          fileLevelRules: noFileRules,
          base: {
            measured: new Set([
              toolPathKey('biome', 'src/a.ts'),
              toolPathKey('biome', 'src/b.ts'),
            ]),
            counts,
          },
        })
        expect(found.every((f) => f.reason === 'changed-line')).toBe(true)
      }),
    )
  })

  it('lists findings by path, then line', () => {
    const found = selectNew({
      diagnostics: [
        diag({ path: 'src/b.ts', line: 2, endLine: 2 }),
        diag({ path: 'src/a.ts', line: 9, endLine: 9 }),
        diag({ path: 'src/a.ts', line: 3, endLine: 3 }),
      ],
      changed: [
        modified([{ start: 1, end: 10 }]),
        modified([{ start: 1, end: 10 }], 'src/b.ts'),
      ],
      fileLevelRules: noFileRules,
    })
    expect(found.map((f) => `${f.path}:${f.line}`)).toEqual([
      'src/a.ts:3',
      'src/a.ts:9',
      'src/b.ts:2',
    ])
  })
})

describe('selectAdded: only what the change added', () => {
  const CAST = 'agent/no-unchecked-cast'
  const ANY = 'lint/suspicious/noExplicitAny'
  const cast = (line: number): Diagnostic =>
    diag({ tool: 'eslint', rule: CAST, line, endLine: line })
  const loose = (line: number): Diagnostic =>
    diag({ tool: 'biome', rule: ANY, line, endLine: line })
  const measuredAt = (
    diagnostics: ReadonlyArray<Diagnostic>,
    tools: ReadonlyArray<Diagnostic['tool']> = ['biome', 'eslint', 'text'],
  ): BaseFindings => ({
    measured: new Set(tools.map((tool) => toolPathKey(tool, 'src/a.ts'))),
    diagnostics,
  })
  /** Line 52 rewritten in place, as a rename does: `@@ -52 +52 @@`. */
  const renamedLine = modified([
    { start: 52, end: 52, replaces: { start: 52, count: 1 } },
  ])
  const lineAndRule = (found: ReadonlyArray<Diagnostic>) =>
    found.map((f) => [f.line, f.rule])

  it('counts nothing for a rename on a line that already had the finding', () => {
    const found = selectAdded({
      diagnostics: [cast(52)],
      changed: [renamedLine],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([cast(52)]),
    })
    expect(found.counted).toEqual([])
    expect(lineAndRule(found.preExisting)).toEqual([[52, CAST]])
  })

  it('matches through the hunk, not the line number, when lines above moved', () => {
    // Two lines added above, and the cast line renamed: base line 52 is head line 54.
    const found = selectAdded({
      diagnostics: [cast(54)],
      changed: [
        modified([
          { start: 10, end: 11, replaces: { start: 9, count: 0 } },
          { start: 54, end: 54, replaces: { start: 52, count: 1 } },
        ]),
      ],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([cast(52)]),
    })
    expect(found.counted).toEqual([])
    expect(lineAndRule(found.preExisting)).toEqual([[54, CAST]])
  })

  it('counts only the new finding on a line that already had another one', () => {
    const found = selectAdded({
      diagnostics: [cast(52), loose(52)],
      changed: [renamedLine],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([cast(52)]),
    })
    expect(lineAndRule(found.counted)).toEqual([[52, ANY]])
    expect(lineAndRule(found.preExisting)).toEqual([[52, CAST]])
  })

  it('counts every finding of a rule in a hunk that now has more of them than the base lines it replaced', () => {
    const found = selectAdded({
      diagnostics: [cast(52), cast(53)],
      changed: [
        modified([{ start: 52, end: 53, replaces: { start: 52, count: 1 } }]),
      ],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([cast(52)]),
    })
    expect(lineAndRule(found.counted)).toEqual([
      [52, CAST],
      [53, CAST],
    ])
    expect(found.preExisting).toEqual([])
  })

  it('does not match a base finding outside the lines the hunk replaced', () => {
    const found = selectAdded({
      diagnostics: [cast(52)],
      changed: [renamedLine],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([cast(51), cast(53)]),
    })
    expect(lineAndRule(found.counted)).toEqual([[52, CAST]])
  })

  it('still leaves out an old finding on an untouched line, and does not list it', () => {
    const found = selectAdded({
      diagnostics: [cast(10), loose(52)],
      changed: [renamedLine],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([cast(10)]),
    })
    expect(lineAndRule(found.counted)).toEqual([[52, ANY]])
    expect(found.preExisting).toEqual([])
  })

  it('counts every finding in a new file', () => {
    const found = selectAdded({
      diagnostics: [cast(1)],
      changed: [
        {
          path: 'src/a.ts',
          status: 'added',
          ranges: [{ start: 1, end: 3, replaces: { start: 0, count: 0 } }],
        },
      ],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([cast(1)]),
    })
    expect(lineAndRule(found.counted)).toEqual([[1, CAST]])
  })

  it('counts a finding on a pure insertion, even next to the same old finding', () => {
    const found = selectAdded({
      diagnostics: [cast(52), cast(53)],
      changed: [
        modified([{ start: 53, end: 53, replaces: { start: 52, count: 0 } }]),
      ],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([cast(52)]),
    })
    expect(lineAndRule(found.counted)).toEqual([[53, CAST]])
  })

  it('counts the finding when that stage has no base run for the file, or the base did not parse', () => {
    const unmeasured = selectAdded({
      diagnostics: [cast(52)],
      changed: [renamedLine],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([cast(52)], ['biome', 'text']),
    })
    const noBase = selectAdded({
      diagnostics: [cast(52)],
      changed: [renamedLine],
      fileLevelRules: noFileRules,
    })
    expect(lineAndRule(unmeasured.counted)).toEqual([[52, CAST]])
    expect(lineAndRule(noBase.counted)).toEqual([[52, CAST]])
  })

  it('counts the finding when the range does not say which base lines it replaced', () => {
    const found = selectAdded({
      diagnostics: [cast(52)],
      changed: [modified([{ start: 52, end: 52 }])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([cast(52)]),
    })
    expect(lineAndRule(found.counted)).toEqual([[52, CAST]])
  })

  it('reports a rise elsewhere in the file when the changed lines hold only old findings', () => {
    const found = selectAdded({
      diagnostics: [loose(52), loose(90)],
      changed: [renamedLine],
      fileLevelRules: noFileRules,
      base: {
        measured: new Set([toolPathKey('biome', 'src/a.ts')]),
        counts: new Map([[countKey(loose(52)), 1]]),
      },
      baseFindings: measuredAt([loose(52)]),
    })
    expect(found.counted.map((f) => [f.line, f.reason])).toEqual([
      [90, 'count-rose'],
    ])
    expect(lineAndRule(found.preExisting)).toEqual([[52, ANY]])
  })

  const arbRange = fc
    .tuple(
      fc.integer({ min: 1, max: 200 }),
      fc.integer({ min: 0, max: 20 }),
      fc.integer({ min: 1, max: 200 }),
      fc.integer({ min: 0, max: 20 }),
    )
    .map(([start, length, baseStart, baseCount]) => ({
      start,
      end: start + length,
      replaces: { start: baseStart, count: baseCount },
    }))
  const arbDiag = fc
    .tuple(
      fc.constantFrom('r1', 'r2'),
      fc.constantFrom<Diagnostic['tool']>('biome', 'eslint'),
      fc.integer({ min: 1, max: 250 }),
    )
    .map(([rule, tool, line]) => diag({ rule, tool, line, endLine: line }))
  const arbInput = fc.record({
    diagnostics: fc.array(arbDiag, { maxLength: 30 }),
    atBase: fc.array(arbDiag, { maxLength: 30 }),
    ranges: fc.array(arbRange, { maxLength: 6 }),
  })

  it('leaves out only what selectNew would count, and only with a same-rule base finding in the replaced lines', () => {
    fc.assert(
      fc.property(arbInput, ({ diagnostics, atBase, ranges }) => {
        const input = {
          diagnostics,
          changed: [modified(ranges)],
          fileLevelRules: noFileRules,
        }
        const found = selectAdded({
          ...input,
          baseFindings: measuredAt(atBase),
        })
        const all = selectNew(input)
        expect(found.counted.length + found.preExisting.length).toBe(all.length)
        const hasBaseTwin = (finding: Diagnostic): boolean =>
          ranges.some(
            (range) =>
              finding.line >= range.start &&
              finding.line <= range.end &&
              atBase.some(
                (old) =>
                  countKey(old) === countKey(finding) &&
                  old.line >= range.replaces.start &&
                  old.line < range.replaces.start + range.replaces.count,
              ),
          )
        expect(found.preExisting.every(hasBaseTwin)).toBe(true)
      }),
    )
  })

  it('counts the same as selectNew without base findings', () => {
    fc.assert(
      fc.property(arbInput, ({ diagnostics, ranges }) => {
        const input = {
          diagnostics,
          changed: [modified(ranges)],
          fileLevelRules: noFileRules,
        }
        expect(selectAdded(input)).toEqual({
          counted: selectNew(input),
          preExisting: [],
        })
      }),
    )
  })
})

describe('baseFindingsFrom', () => {
  it('measures a file for each stage that checked its base, unless any stage could not parse it', () => {
    const found = baseFindingsFrom({
      stages: [
        {
          tool: 'biome',
          measured: ['src/a.ts', 'src/broken.ts'],
          diagnostics: [diag({ path: 'src/a.ts' })],
        },
        {
          tool: 'eslint',
          measured: ['src/a.ts'],
          diagnostics: [diag({ tool: 'eslint', path: 'src/a.ts' })],
        },
        { tool: 'text', measured: ['src/broken.ts'], diagnostics: [] },
      ],
      unparsed: new Set(['src/broken.ts']),
    })
    expect([...found.measured]).toEqual([
      toolPathKey('biome', 'src/a.ts'),
      toolPathKey('eslint', 'src/a.ts'),
    ])
    expect(found.diagnostics.map((d) => d.tool)).toEqual(['biome', 'eslint'])
  })
})

describe('isParseFailure', () => {
  it("reads Biome's parse and syntax categories as a file that did not parse, and nothing else", () => {
    expect(
      [
        'parse',
        'parse/noBadThing',
        'syntax/correctness/x',
        'lint/parseInt',
      ].map((rule) => isParseFailure({ rule })),
    ).toEqual([true, true, true, false])
  })
})
