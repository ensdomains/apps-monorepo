import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { agentPlugin } from '../rules/index.ts'
import {
  baseFindingsFrom,
  countKey,
  isParseFailure,
  OWN_TEXT_RULES,
  selectAdded,
  selectNew,
  toolPathKey,
} from '../src/filter.ts'
import { packageDir } from '../src/paths.ts'
import type {
  BaseCounts,
  BaseFindings,
  BaseLines,
  ChangedFile,
  Diagnostic,
  LineRange,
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

/** One hunk: head lines `start` to `end` replace `count` base lines from `baseStart`. */
const hunk = (
  start: number,
  end: number,
  baseStart: number,
  count: number,
): LineRange & { readonly replaces: BaseLines } => ({
  start,
  end,
  replaces: { start: baseStart, count },
})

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

  it('lists two findings on one line by column, whatever order they came in', () => {
    const early = diag({ rule: 'r2', line: 4, endLine: 4, column: 3 })
    const late = diag({ rule: 'r1', line: 4, endLine: 4, column: 9 })
    const columnsOf = (diagnostics: ReadonlyArray<Diagnostic>) =>
      selectNew({
        diagnostics,
        changed: [modified([{ start: 1, end: 10 }])],
        fileLevelRules: noFileRules,
      }).map((f) => `${f.rule}:${f.column}`)
    expect(columnsOf([early, late])).toEqual(['r2:3', 'r1:9'])
    expect(columnsOf([late, early])).toEqual(['r2:3', 'r1:9'])
  })
})

describe('selectAdded: only what the change added', () => {
  const CAST = 'agent/no-unchecked-cast'
  const ANY = 'lint/suspicious/noExplicitAny'
  const TERNARY = 'lint/style/noNestedTernary'
  const RESTRICTED = 'lint/nursery/noJsRestrictedProperties'
  const CAST_MESSAGE = 'This cast narrows `unknown` to `Send` without a check.'

  /** A file of `length` lines, each a comment unless `lines` sets it (1-based). */
  const fileOf = (
    lines: Readonly<Record<number, string>>,
    length = 60,
  ): string =>
    Array.from(
      { length },
      (_, index) => lines[index + 1] ?? `// line ${index + 1}`,
    ).join('\n')

  /** A finding of `rule` on `snippet`, located where it stands on `line` of `text`. */
  const at = (
    text: string,
    line: number,
    snippet: string,
    rule: string,
    occurrence = 0,
  ): Diagnostic => {
    const lineText = text.split('\n')[line - 1] ?? ''
    const column =
      lineText
        .split(snippet)
        .slice(0, occurrence + 1)
        .join(snippet).length + 1
    return diag({
      tool: rule === CAST ? 'eslint' : 'biome',
      rule,
      line,
      endLine: line,
      column,
      endColumn: column + snippet.length,
      message: rule === CAST ? CAST_MESSAGE : `${rule} message`,
    })
  }

  const measuredAt = (
    diagnostics: ReadonlyArray<Diagnostic>,
    baseText: string,
    tools: ReadonlyArray<Diagnostic['tool']> = ['biome', 'eslint', 'text'],
  ): BaseFindings => ({
    measured: new Set(tools.map((tool) => toolPathKey(tool, 'src/a.ts'))),
    diagnostics,
    texts: new Map([['src/a.ts', baseText]]),
  })
  const heads = (headText: string): ReadonlyMap<string, string> =>
    new Map([['src/a.ts', headText]])
  const lineAndRule = (found: ReadonlyArray<Diagnostic>) =>
    found.map((f) => [f.line, f.rule])

  const BASE_CAST = fileOf({ 52: '  const forward = client.request as Send' })
  const RENAMED_CAST = fileOf({ 52: '  const send = client.request as Send' })
  const baseCast = at(BASE_CAST, 52, 'client.request as Send', CAST)
  const renamedCast = at(RENAMED_CAST, 52, 'client.request as Send', CAST)

  it('leaves out the finding on a renamed line that already had it', () => {
    const found = selectAdded({
      diagnostics: [renamedCast],
      changed: [modified([hunk(52, 52, 52, 1)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([baseCast], BASE_CAST),
      headTexts: heads(RENAMED_CAST),
    })
    expect(found.counted).toEqual([])
    expect(lineAndRule(found.preExisting)).toEqual([[52, CAST]])
  })

  it('leaves it out in a moved file too, the base read at the new path', () => {
    const found = selectAdded({
      diagnostics: [renamedCast],
      changed: [
        {
          path: 'src/a.ts',
          status: 'renamed',
          oldPath: 'src/old.ts',
          ranges: [hunk(52, 52, 52, 1)],
        },
      ],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([baseCast], BASE_CAST),
      headTexts: heads(RENAMED_CAST),
    })
    expect(found.counted).toEqual([])
    expect(lineAndRule(found.preExisting)).toEqual([[52, CAST]])
  })

  it('matches through the hunk, not the line number, when lines above moved', () => {
    const head = fileOf({ 54: '  const send = client.request as Send' })
    const found = selectAdded({
      diagnostics: [at(head, 54, 'client.request as Send', CAST)],
      changed: [modified([hunk(10, 11, 9, 0), hunk(54, 54, 52, 1)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([baseCast], BASE_CAST),
      headTexts: heads(head),
    })
    expect(found.counted).toEqual([])
    expect(lineAndRule(found.preExisting)).toEqual([[54, CAST]])
  })

  it('counts a new finding of another rule added after the old one on a renamed line', () => {
    const head = fileOf({
      52: '  const send = client.request as Send; const extra: any = 1',
    })
    const found = selectAdded({
      diagnostics: [
        at(head, 52, 'client.request as Send', CAST),
        at(head, 52, 'any', ANY),
      ],
      changed: [modified([hunk(52, 52, 52, 1)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([baseCast], BASE_CAST),
      headTexts: heads(head),
    })
    expect(lineAndRule(found.counted)).toEqual([[52, ANY]])
    expect(lineAndRule(found.preExisting)).toEqual([[52, CAST]])
  })

  const BASE_TERNARY = fileOf({ 20: 'export const pick = a ? 1 : b ? 2 : 3' })
  const baseTernary = at(BASE_TERNARY, 20, 'b ? 2 : 3', TERNARY)

  it('counts both findings when the nested ternary gains a level', () => {
    const head = fileOf({ 20: 'export const pick = a ? 1 : b ? 2 : c ? 3 : 4' })
    const found = selectAdded({
      diagnostics: [
        at(head, 20, 'b ? 2 : c ? 3 : 4', TERNARY),
        at(head, 20, 'c ? 3 : 4', TERNARY),
      ],
      changed: [modified([hunk(20, 20, 20, 1)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([baseTernary], BASE_TERNARY),
      headTexts: heads(head),
    })
    expect(found.counted).toHaveLength(2)
    expect(found.preExisting).toEqual([])
  })

  it('counts a differently built finding of the same rule in the same hunk', () => {
    const head = fileOf({
      20: "export const pick = typeof a === 'string' ? a : a instanceof URL ? a.href : a.url",
    })
    const found = selectAdded({
      diagnostics: [at(head, 20, 'a instanceof URL ? a.href : a.url', TERNARY)],
      changed: [modified([hunk(20, 20, 20, 1)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([baseTernary], BASE_TERNARY),
      headTexts: heads(head),
    })
    expect(lineAndRule(found.counted)).toEqual([[20, TERNARY]])
    expect(found.preExisting).toEqual([])
  })

  it('counts a new finding of the rule on another line of the hunk while the old line lost its own', () => {
    const base = fileOf({
      30: "  if (source?.kind === 'l2') {",
      31: '    yield* ResultAsync.fromPromise(',
    })
    const head = fileOf({
      30: "  if (source?.kind === 'l2') { yield* ResultAsync.fromPromise(Promise.resolve(1), toError)",
      31: '    yield* fromPromise(',
    })
    const found = selectAdded({
      diagnostics: [at(head, 30, 'ResultAsync.fromPromise', RESTRICTED)],
      changed: [modified([hunk(30, 31, 30, 2)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt(
        [at(base, 31, 'ResultAsync.fromPromise', RESTRICTED)],
        base,
      ),
      headTexts: heads(head),
    })
    expect(lineAndRule(found.counted)).toEqual([[30, RESTRICTED]])
    expect(found.preExisting).toEqual([])
  })

  const BASE_PAIR = fileOf({ 40: 'export const pair: [any, any] = [a, b]' })
  const basePair = [
    at(BASE_PAIR, 40, 'any', ANY, 0),
    at(BASE_PAIR, 40, 'any', ANY, 1),
  ]

  it('leaves out the one that stays when two findings of a rule on a line become one of them', () => {
    const head = fileOf({ 40: 'export const single: [any] = [a]' })
    const found = selectAdded({
      diagnostics: [at(head, 40, 'any', ANY)],
      changed: [modified([hunk(40, 40, 40, 1)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt(basePair, BASE_PAIR),
      headTexts: heads(head),
    })
    expect(found.counted).toEqual([])
    expect(lineAndRule(found.preExisting)).toEqual([[40, ANY]])
  })

  it('counts the one when two findings of a rule on a line become a new one', () => {
    const head = fileOf({ 40: 'export const single: any = a' })
    const found = selectAdded({
      diagnostics: [at(head, 40, 'any', ANY)],
      changed: [modified([hunk(40, 40, 40, 1)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt(basePair, BASE_PAIR),
      headTexts: heads(head),
    })
    expect(lineAndRule(found.counted)).toEqual([[40, ANY]])
    expect(found.preExisting).toEqual([])
  })

  it('lets each base finding account for one head finding only', () => {
    const head = fileOf({
      52: '  const send = client.request as Send',
      53: '  const send = client.request as Send',
    })
    const found = selectAdded({
      diagnostics: [
        at(head, 52, 'client.request as Send', CAST),
        at(head, 53, 'client.request as Send', CAST),
      ],
      changed: [modified([hunk(52, 53, 52, 1)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([baseCast], BASE_CAST),
      headTexts: heads(head),
    })
    expect(lineAndRule(found.counted)).toEqual([[53, CAST]])
    expect(lineAndRule(found.preExisting)).toEqual([[52, CAST]])
  })

  it('counts the finding when its message differs from the base one', () => {
    const found = selectAdded({
      diagnostics: [{ ...renamedCast, message: 'narrows `unknown` to `Hex`' }],
      changed: [modified([hunk(52, 52, 52, 1)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([baseCast], BASE_CAST),
      headTexts: heads(RENAMED_CAST),
    })
    expect(lineAndRule(found.counted)).toEqual([[52, CAST]])
  })

  it('counts the finding when the stage gave no span, or no text is known', () => {
    const { column: _column, endColumn: _end, ...noSpan } = renamedCast
    const withoutSpan = selectAdded({
      diagnostics: [noSpan],
      changed: [modified([hunk(52, 52, 52, 1)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([baseCast], BASE_CAST),
      headTexts: heads(RENAMED_CAST),
    })
    const withoutHeadText = selectAdded({
      diagnostics: [renamedCast],
      changed: [modified([hunk(52, 52, 52, 1)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([baseCast], BASE_CAST),
    })
    expect(lineAndRule(withoutSpan.counted)).toEqual([[52, CAST]])
    expect(lineAndRule(withoutHeadText.counted)).toEqual([[52, CAST]])
  })

  it('does not match a base finding outside the lines the hunk replaced', () => {
    const base = fileOf({ 51: '  const forward = client.request as Send' })
    const found = selectAdded({
      diagnostics: [renamedCast],
      changed: [modified([hunk(52, 52, 52, 1)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt(
        [at(base, 51, 'client.request as Send', CAST)],
        base,
      ),
      headTexts: heads(RENAMED_CAST),
    })
    expect(lineAndRule(found.counted)).toEqual([[52, CAST]])
  })

  it('still leaves out an old finding on an untouched line, and does not list it', () => {
    const base = fileOf({ 10: '  const forward = client.request as Send' })
    const head = fileOf({
      10: '  const forward = client.request as Send',
      52: 'export const loose: any = 1',
    })
    const found = selectAdded({
      diagnostics: [
        at(head, 10, 'client.request as Send', CAST),
        at(head, 52, 'any', ANY),
      ],
      changed: [modified([hunk(52, 52, 52, 1)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt(
        [at(base, 10, 'client.request as Send', CAST)],
        base,
      ),
      headTexts: heads(head),
    })
    expect(lineAndRule(found.counted)).toEqual([[52, ANY]])
    expect(found.preExisting).toEqual([])
  })

  it('counts every finding in a new file', () => {
    const found = selectAdded({
      diagnostics: [renamedCast],
      changed: [
        { path: 'src/a.ts', status: 'added', ranges: [hunk(1, 60, 0, 0)] },
      ],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([baseCast], BASE_CAST),
      headTexts: heads(RENAMED_CAST),
    })
    expect(lineAndRule(found.counted)).toEqual([[52, CAST]])
  })

  it('counts a finding on a pure insertion, even beside the same old finding', () => {
    const head = fileOf({
      52: '  const forward = client.request as Send',
      53: '  const forward = client.request as Send',
    })
    const found = selectAdded({
      diagnostics: [
        at(head, 52, 'client.request as Send', CAST),
        at(head, 53, 'client.request as Send', CAST),
      ],
      changed: [modified([hunk(53, 53, 52, 0)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([baseCast], BASE_CAST),
      headTexts: heads(head),
    })
    expect(lineAndRule(found.counted)).toEqual([[53, CAST]])
  })

  it('counts everything when a stage could not parse the base or has no base run for the file', () => {
    const unmeasured = selectAdded({
      diagnostics: [renamedCast],
      changed: [modified([hunk(52, 52, 52, 1)])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([baseCast], BASE_CAST, ['biome', 'text']),
      headTexts: heads(RENAMED_CAST),
    })
    const noBase = selectAdded({
      diagnostics: [renamedCast],
      changed: [modified([hunk(52, 52, 52, 1)])],
      fileLevelRules: noFileRules,
      headTexts: heads(RENAMED_CAST),
    })
    expect(lineAndRule(unmeasured.counted)).toEqual([[52, CAST]])
    expect(lineAndRule(noBase.counted)).toEqual([[52, CAST]])
  })

  it('counts the finding when the range does not say which base lines it replaced', () => {
    const found = selectAdded({
      diagnostics: [renamedCast],
      changed: [modified([{ start: 52, end: 52 }])],
      fileLevelRules: noFileRules,
      baseFindings: measuredAt([baseCast], BASE_CAST),
      headTexts: heads(RENAMED_CAST),
    })
    expect(lineAndRule(found.counted)).toEqual([[52, CAST]])
  })

  it('reports a rise elsewhere in the file when the changed lines hold only old findings', () => {
    const base = fileOf({ 52: 'export const loose: any = 1' })
    const head = fileOf(
      {
        52: 'export const looser: any = 1',
        90: 'export const other: any = 2',
      },
      95,
    )
    const found = selectAdded({
      diagnostics: [at(head, 52, 'any', ANY), at(head, 90, 'any', ANY)],
      changed: [modified([hunk(52, 52, 52, 1)])],
      fileLevelRules: noFileRules,
      base: {
        measured: new Set([toolPathKey('biome', 'src/a.ts')]),
        counts: new Map([[countKey(at(base, 52, 'any', ANY)), 1]]),
      },
      baseFindings: measuredAt([at(base, 52, 'any', ANY)], base),
      headTexts: heads(head),
    })
    expect(found.counted.map((f) => [f.line, f.reason])).toEqual([
      [90, 'count-rose'],
    ])
    expect(lineAndRule(found.preExisting)).toEqual([[52, ANY]])
  })

  // Every line holds the same cast, so any base finding in a hunk's replaced lines could match.
  const SAME = '  const value = request as Send'
  const sameText = fileOf({}, 0).concat(
    Array.from({ length: 250 }, () => SAME).join('\n'),
  )
  const castOn = (line: number, rule: string): Diagnostic => ({
    ...at(sameText, line, 'request as Send', CAST),
    rule,
  })
  const arbRange = fc
    .tuple(
      fc.integer({ min: 1, max: 200 }),
      fc.integer({ min: 0, max: 20 }),
      fc.integer({ min: 1, max: 200 }),
      fc.integer({ min: 0, max: 20 }),
    )
    .map(([start, length, baseStart, baseCount]) =>
      hunk(start, start + length, baseStart, baseCount),
    )
  const arbDiag = fc
    .tuple(fc.constantFrom('r1', 'r2'), fc.integer({ min: 1, max: 250 }))
    .map(([rule, line]) => castOn(line, rule))
  const arbInput = fc.record({
    diagnostics: fc.uniqueArray(arbDiag, {
      maxLength: 30,
      selector: (d) => `${d.rule}:${d.line}`,
    }),
    atBase: fc.uniqueArray(arbDiag, {
      maxLength: 30,
      selector: (d) => `${d.rule}:${d.line}`,
    }),
    ranges: fc.array(arbRange, { maxLength: 6 }),
  })

  it('leaves out only what selectNew would count, each matched to a distinct base finding of its rule in its hunk', () => {
    fc.assert(
      fc.property(arbInput, ({ diagnostics, atBase, ranges }) => {
        const input = {
          diagnostics,
          changed: [modified(ranges)],
          fileLevelRules: noFileRules,
        }
        const found = selectAdded({
          ...input,
          baseFindings: measuredAt(atBase, sameText),
          headTexts: heads(sameText),
        })
        expect(found.counted.length + found.preExisting.length).toBe(
          selectNew(input).length,
        )
        // Per range and rule, no more left out than the replaced lines held.
        const rangeOf = (d: Diagnostic): number =>
          ranges.findIndex((r) => d.line >= r.start && d.line <= r.end)
        const overMatched = [
          ...Map.groupBy(
            found.preExisting,
            (d) => `${rangeOf(d)}:${d.rule}`,
          ).values(),
        ].some((group) => {
          const first = group[0]
          const range = first === undefined ? undefined : ranges[rangeOf(first)]
          if (first === undefined || range === undefined) return true
          const twins = atBase.filter(
            (old) =>
              old.rule === first.rule &&
              old.line >= range.replaces.start &&
              old.line < range.replaces.start + range.replaces.count,
          )
          return group.length > twins.length
        })
        expect(overMatched).toBe(false)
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
        expect(selectAdded({ ...input, headTexts: heads(sameText) })).toEqual({
          counted: selectNew(input),
          preExisting: [],
        })
      }),
    )
  })
})

describe('selectAdded: a finding of an own-text rule on lines the change left alone', () => {
  const VALUE = 'agent/no-arbitrary-tailwind'
  const BADGE = "export const badge = cn('w-[13px]')"
  const REASON = "// 13px: the exported badge's exact width"
  const UNTOUCHED = 'new-on-untouched-line'
  const ownText: ReadonlySet<string> = new Set([VALUE])

  /** The text of `lines`, one per line. */
  const textOf = (lines: ReadonlyArray<string>): string => lines.join('\n')
  /** The value's finding on `line` of `text`, as ESLint reports it. */
  const valueOn = (text: string, line: number): Diagnostic => {
    const column = (text.split('\n')[line - 1] ?? '').indexOf('w-[13px]') + 1
    return diag({
      tool: 'eslint',
      rule: VALUE,
      line,
      endLine: line,
      column,
      endColumn: column + 'w-[13px]'.length,
      message: '`w-[13px]`: use a token',
    })
  }
  const measured = (
    diagnostics: ReadonlyArray<Diagnostic>,
    text: string,
  ): BaseFindings => ({
    measured: new Set([toolPathKey('eslint', 'src/a.ts')]),
    diagnostics,
    texts: new Map([['src/a.ts', text]]),
  })
  const selected = (input: {
    readonly base: string
    readonly baseFound: ReadonlyArray<Diagnostic>
    readonly head: string
    readonly headFound: ReadonlyArray<Diagnostic>
    readonly file: ChangedFile
    readonly rules?: ReadonlySet<string>
    readonly baseFindings?: BaseFindings
  }) =>
    selectAdded({
      diagnostics: input.headFound,
      changed: [input.file],
      fileLevelRules: noFileRules,
      ownTextRules: input.rules ?? ownText,
      baseFindings: input.baseFindings ?? measured(input.baseFound, input.base),
      headTexts: new Map([['src/a.ts', input.head]]),
    })

  // The reason on line 2 is deleted: base line 3 is head line 2.
  const BASE = textOf(['// head', REASON, BADGE])
  const HEAD = textOf(['// head', BADGE])
  const DELETED: ChangedFile = {
    ...modified([]),
    deletions: [{ after: 1, start: 2, count: 1 }],
  }

  it('counts it once, with its reason and a note, when the base had none at its base line', () => {
    const found = selected({
      base: BASE,
      baseFound: [],
      head: HEAD,
      headFound: [valueOn(HEAD, 2)],
      file: DELETED,
    })
    expect(found.counted.map((f) => [f.line, f.reason, f.note])).toEqual([
      [
        2,
        UNTOUCHED,
        'this line did not change, but at the base it had no such problem: another edit of the change caused it, such as a removed or changed comment',
      ],
    ])
    expect(found.preExisting).toEqual([])
  })

  it('leaves it out when the base had it at the line the hunks map it to, after an insertion and a deletion above', () => {
    const base = textOf(['// one', '// two', BADGE, '// four'])
    const head = textOf(['// new', '// one', BADGE, '// four'])
    const found = selected({
      base,
      baseFound: [valueOn(base, 3)],
      head,
      headFound: [valueOn(head, 3)],
      file: {
        ...modified([hunk(1, 1, 0, 0)]),
        deletions: [{ after: 2, start: 2, count: 1 }],
      },
    })
    expect(found.counted).toEqual([])
  })

  it('counts it when the base finding at that line flags other text', () => {
    const base = textOf(['// head', "export const badge = cn('p-2 w-[13px]')"])
    const found = selected({
      base,
      baseFound: [valueOn(base, 2)],
      head: HEAD,
      headFound: [valueOn(HEAD, 2)],
      file: modified([hunk(1, 1, 1, 1)]),
    })
    expect(found.counted.map((f) => f.reason)).toEqual([UNTOUCHED])
  })

  it('leaves it out for a rule outside the set, an unmeasured base, and a hunk above that does not say what it replaced', () => {
    const outside = selected({
      base: BASE,
      baseFound: [],
      head: HEAD,
      headFound: [valueOn(HEAD, 2)],
      file: DELETED,
      rules: new Set(),
    })
    const unmeasured = selected({
      base: BASE,
      baseFound: [],
      head: HEAD,
      headFound: [valueOn(HEAD, 2)],
      file: DELETED,
      baseFindings: { ...measured([], BASE), measured: new Set() },
    })
    const unsaid = selected({
      base: BASE,
      baseFound: [],
      head: HEAD,
      headFound: [valueOn(HEAD, 2)],
      file: modified([{ start: 1, end: 1 }]),
    })
    expect([outside, unmeasured, unsaid].map((s) => s.counted)).toEqual([
      [],
      [],
      [],
    ])
  })

  it('leaves out a finding whose later lines a hunk changed or removed', () => {
    const multiLine = { ...valueOn(HEAD, 2), endLine: 4 }
    const head = textOf(['// head', BADGE, '// three', '// four'])
    const changedBelow = selected({
      base: head,
      baseFound: [],
      head,
      headFound: [multiLine],
      file: modified([hunk(4, 4, 4, 1)]),
    })
    const removedWithin = selected({
      base: head,
      baseFound: [],
      head,
      headFound: [multiLine],
      file: { ...modified([]), deletions: [{ after: 3, start: 4, count: 1 }] },
    })
    expect([changedBelow.counted, removedWithin.counted]).toEqual([[], []])
  })

  it('reports a finding once when the per-file count rose too, as count-rose', () => {
    const found = selectAdded({
      diagnostics: [valueOn(HEAD, 2)],
      changed: [DELETED],
      fileLevelRules: noFileRules,
      ownTextRules: ownText,
      base: {
        measured: new Set([toolPathKey('eslint', 'src/a.ts')]),
        counts: new Map(),
      },
      baseFindings: measured([], BASE),
      headTexts: new Map([['src/a.ts', HEAD]]),
    })
    expect(found.counted.map((f) => f.reason)).toEqual(['count-rose'])
  })

  it('changes nothing for other rules, and adds only findings with its reason', () => {
    const SAME = "export const value = cn('w-[13px]')"
    const sameText = Array.from({ length: 250 }, () => SAME).join('\n')
    const on = (rule: string, line: number): Diagnostic => ({
      ...valueOn(sameText, line),
      rule,
    })
    const arbFinding = fc
      .tuple(fc.constantFrom(VALUE, 'r2'), fc.integer({ min: 1, max: 250 }))
      .map(([rule, line]) => on(rule, line))
    const arbHunk = fc
      .tuple(
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 0, max: 20 }),
      )
      .map(([start, length, baseStart, baseCount]) =>
        hunk(start, start + length, baseStart, baseCount),
      )
    const arbDeletion = fc
      .tuple(
        fc.integer({ min: 0, max: 250 }),
        fc.integer({ min: 1, max: 250 }),
        fc.integer({ min: 1, max: 5 }),
      )
      .map(([after, start, count]) => ({ after, start, count }))
    const unique = {
      maxLength: 30,
      selector: (d: Diagnostic) => `${d.rule}:${d.line}`,
    }
    fc.assert(
      fc.property(
        fc.uniqueArray(arbFinding, unique),
        fc.uniqueArray(arbFinding, unique),
        fc.array(arbHunk, { maxLength: 6 }),
        fc.array(arbDeletion, { maxLength: 4 }),
        (headFound, baseFound, ranges, deletions) => {
          const input = {
            diagnostics: headFound,
            changed: [{ ...modified(ranges), deletions }],
            fileLevelRules: noFileRules,
            baseFindings: measured(baseFound, sameText),
            headTexts: new Map([['src/a.ts', sameText]]),
          }
          const without = selectAdded(input)
          const withSet = selectAdded({ ...input, ownTextRules: ownText })
          expect(withSet.preExisting).toEqual(without.preExisting)
          expect(withSet.counted.filter((f) => f.reason !== UNTOUCHED)).toEqual(
            without.counted,
          )
          expect(
            withSet.counted
              .filter((f) => f.reason === UNTOUCHED)
              .every((f) => f.rule === VALUE),
          ).toBe(true)
        },
      ),
    )
  })
})

describe('OWN_TEXT_RULES', () => {
  /** Rule files that read comments and stay out of the set, each with why. */
  const LEFT_OUT: Readonly<Record<string, string>> = {
    'rules/noSilentFallback.ts':
      "reads a called parameter's declared name through the type checker, and the tool lints a base text with the other files of the head, so its verdict at the base can differ from the true base's",
    'biome/plugins/no-empty-catch.grit':
      "a Biome plugin: the Biome stage compares each rule's count per file with the base",
    'biome/plugins/effect-in-named-hook.grit':
      "a Biome plugin: the Biome stage compares each rule's count per file with the base",
    'biome/plugins/icon-button-name.grit':
      "a Biome plugin: the Biome stage compares each rule's count per file with the base",
  }
  const READS_COMMENTS =
    /getAllComments|getCommentsBefore|getCommentsAfter|getCommentsInside|getJSDocComment|\.comments\b|leadingComments|trailingComments|includeComments:\s*true/u
  /** A pattern line of a plugin, not one of its own comments, that matches comment text. */
  const MATCHES_COMMENTS = /^(?!\s*\/\/).*(?:\/\/|\/\\\*|\/\[\*\])/mu
  const filesIn = (folder: string, extension: string): ReadonlyArray<string> =>
    readdirSync(join(packageDir, folder))
      .filter((name) => name.endsWith(extension))
      .map((name) => `${folder}/${name}`)
  const textOf = (path: string): string =>
    readFileSync(join(packageDir, path), 'utf8')
  const ruleIdOf = (path: string): string =>
    `agent/${/name: '(?<name>[^']+)'/u.exec(textOf(path))?.groups?.name ?? ''}`

  it('holds every rule file that reads comments, or names it here with why not', () => {
    const readers = [
      ...filesIn('rules', '.ts').filter((path) =>
        READS_COMMENTS.test(textOf(path)),
      ),
      ...filesIn('biome/plugins', '.grit').filter((path) =>
        MATCHES_COMMENTS.test(textOf(path)),
      ),
    ]
    const unplaced = readers.filter(
      (path) => !(path in LEFT_OUT) && !OWN_TEXT_RULES.has(ruleIdOf(path)),
    )
    expect(unplaced).toEqual([])
    expect(Object.keys(LEFT_OUT).every((path) => readers.includes(path))).toBe(
      true,
    )
  })

  it('holds only agent rules that exist and read no types', () => {
    const rules: Readonly<Record<string, unknown>> = agentPlugin.rules
    const files = filesIn('rules', '.ts')
    expect(
      [...OWN_TEXT_RULES].every((id) => {
        const file = files.find((path) => ruleIdOf(path) === id)
        return (
          id.replace(/^agent\//u, '') in rules &&
          file !== undefined &&
          !/getParserServices|getTypeChecker/u.test(textOf(file))
        )
      }),
    ).toBe(true)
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
      texts: new Map([['src/a.ts', 'export const a = 1']]),
    })
    expect(found.texts.get('src/a.ts')).toBe('export const a = 1')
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
