import { matchesGlob } from 'node:path'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { eslintConfig } from '../src/eslintConfig.ts'
import { FAIL_IN_TESTS_TOO } from '../src/severity.ts'
import {
  BAN_TS_COMMENT_REACH,
  checkText,
  isNoReason,
  TEXT_RULES,
} from '../src/text.ts'

const rulesOn = (text: string): ReadonlyArray<string> =>
  checkText('a.ts', text).map((d) => `${d.line} ${d.rule}`)

describe('checkText', () => {
  it('flags a suppressed accessibility rule', () => {
    expect(
      rulesOn(
        [
          '// biome-ignore lint/a11y/useButtonType: legacy button',
          '// biome-ignore lint/style/noNestedTernary: generated table',
        ].join('\n'),
      ),
    ).toEqual(['1 text/no-a11y-suppression'])
  })

  it('flags a suppression of every rule at once, which silences the accessibility rules too', () => {
    expect(
      rulesOn(
        [
          '{/* biome-ignore lint: the card is clickable as a whole */}',
          '// biome-ignore-all lint: the whole file is drawn by hand',
          '// biome-ignore-start lint : a block of legacy markup',
          '/* biome-ignore lint */',
          '// biome-ignore lint',
          '// biome-ignore-end lint: the block ends here',
          '// biome-ignore lint/style/noNestedTernary: generated table',
          '// biome-ignore lint/suspicious/noExplicitAny: the SDK types the payload loosely',
        ].join('\n'),
      ),
    ).toEqual([
      '1 text/no-a11y-suppression',
      '2 text/no-a11y-suppression',
      '3 text/no-a11y-suppression',
      '4 text/no-a11y-suppression',
      '5 text/no-a11y-suppression',
    ])
  })

  it('flags an eslint-disable without a reason, in each form', () => {
    expect(
      rulesOn(
        [
          '// eslint-disable-next-line functional/no-let',
          'let x = 1 // eslint-disable-line functional/no-let',
          '/* eslint-disable functional/immutable-data */',
          '// eslint-disable-next-line functional/no-let -- the loop index is reassigned',
          '/* eslint-enable functional/immutable-data */',
        ].join('\n'),
      ),
    ).toEqual([
      '1 text/eslint-disable-reason',
      '2 text/eslint-disable-reason',
      '3 text/eslint-disable-reason',
    ])
  })

  it('ignores the same words inside a string', () => {
    expect(
      rulesOn(
        [
          "const example = '// eslint-disable-next-line functional/no-let'",
          'const other = "// biome-ignore lint/a11y/useButtonType: x"',
        ].join('\n'),
      ),
    ).toEqual([])
  })

  it('leaves ordinary lines alone', () => {
    expect(rulesOn('export const a = 1\n// a comment -- with dashes')).toEqual(
      [],
    )
  })

  it('flags an emoji in a line comment, a trailing comment and a block comment, on the line that holds it', () => {
    expect(
      rulesOn(
        [
          '// Done ✅',
          'const a = 1 // trailing 🚀',
          '/** 👇 one-line block */',
          '/*',
          ' * plain line',
          ' * 📊 second line',
          ' */',
        ].join('\n'),
      ),
    ).toEqual([
      '1 text/no-emoji-in-comments',
      '2 text/no-emoji-in-comments',
      '3 text/no-emoji-in-comments',
      '6 text/no-emoji-in-comments',
    ])
  })

  it('leaves an emoji in a string, a template, a URL or JSX text alone, and a check mark in a comment', () => {
    expect(
      rulesOn(
        [
          "const a = '👋 hello // not a comment'",
          'const b = `Done ✅ /* nor this */`',
          'const url = "http://example.com/🙂"',
          'const c = <p>See https://ens.domains 🎉</p>',
          '// Saved ✓ (a check mark is no emoji)',
          "const d = 'it\\'s fine' // plain",
        ].join('\n'),
      ),
    ).toEqual([])
  })

  it('flags an emoji in the comments of test-like files too', () => {
    expect(
      checkText('a.test.ts', '// Done ✅\nexpect(label).toBe("✅")').map(
        (d) => `${d.line} ${d.rule}`,
      ),
    ).toEqual(['1 text/no-emoji-in-comments'])
  })
})

const REASON = 'text/specific-suppression-reason'

describe('the reason a suppression gives', () => {
  it('flags a placeholder, a stock phrase or a single word, in each suppression form', () => {
    expect(
      rulesOn(
        [
          '// eslint-disable-next-line functional/no-let -- TODO',
          'let x = 1 // eslint-disable-line functional/no-let -- false positive.',
          '// biome-ignore lint/suspicious/noExplicitAny: test only',
          '/** biome-ignore-all lint/correctness/noNestedComponentDefinitions: shadcn */',
          '// biome-ignore lint/suspicious/noExplicitAny: <explanation>',
          '// @ts-expect-error - TODO: Fix args',
          '// @ts-ignore: Legacy',
          '/* @ts-expect-error intentional */',
          '// biome-ignore lint/suspicious/noExplicitAny: FIXME later',
          '// biome-ignore lint/suspicious/noExplicitAny: TODO(WEB-123): will fix later',
        ].join('\n'),
      ),
    ).toEqual([
      `1 ${REASON}`,
      `2 ${REASON}`,
      `3 ${REASON}`,
      `4 ${REASON}`,
      `5 ${REASON}`,
      `6 ${REASON}`,
      `7 ${REASON}`,
      `8 ${REASON}`,
      `9 ${REASON}`,
      `10 ${REASON}`,
    ])
  })

  it('flags a vague reason in JSX and inside a block comment, on the line of its suppression', () => {
    expect(
      rulesOn(
        [
          '{/* biome-ignore lint/suspicious/noArrayIndexKey: Test code */}',
          '/**',
          ' * biome-ignore-all lint/suspicious/noExplicitAny: the error classes take any payload',
          ' * biome-ignore-all lint/complexity/noBannedTypes: generated file',
          ' */',
        ].join('\n'),
      ),
    ).toEqual([`1 ${REASON}`, `4 ${REASON}`])
  })

  it('passes a reason that names its own check, type or state, and one that runs on to the next line', () => {
    expect(
      rulesOn(
        [
          '// biome-ignore lint/style/noNonNullAssertion: guarded by isL2Funded',
          '// biome-ignore lint/style/noNonNullAssertion: isL2Funded',
          '// biome-ignore lint/suspicious/noArrayIndexKey: static gridlines',
          '// @ts-expect-error JSON.rawJSON is missing from the lib types',
          '// @ts-expect-error TODO(WEB-123): viem 2 types lack the authorizationList field; remove on upgrade',
          '// eslint-disable-next-line import/first -- the mock must be hoisted above this import',
          '/* eslint-disable-next-line functional/no-let -- the',
          '   loop index is reassigned on each pass */',
          '/**',
          ' * biome-ignore-all lint/complexity/noBannedTypes: Needs {} for default values',
          ' * biome-ignore-all lint/suspicious/noConfusingVoidType: Needed to make it optional',
          ' */',
        ].join('\n'),
      ),
    ).toEqual([])
  })

  it('reads the reason of a suppression from its own comment, never from the comment lines below', () => {
    expect(
      rulesOn(
        [
          '// biome-ignore-start lint/suspicious/noExplicitAny: legacy',
          'export const payload: any = {}',
          '// biome-ignore-all lint/suspicious/noExplicitAny: TODO',
          '// fix later',
          '// biome-ignore-all lint/style/noNonNullAssertion: shadcn',
          '// biome-ignore-all lint/suspicious/noExplicitAny: the SDK types the payload as any',
          '// biome-ignore lint/style/noNonNullAssertion: guarded',
          '// by the isL2Funded guard on this transition',
          '// biome-ignore-start lint/suspicious/noExplicitAny: legacy',
          '// temporary workaround',
          '// biome-ignore-start lint/suspicious/noExplicitAny: legacy',
          '// Walk the frontier breadth first.',
          '// biome-ignore-all lint/style/noNonNullAssertion: generated',
          '//   by the schema compiler, which asserts every field it emits',
          '// eslint-disable functional/no-let -- loop',
          '// counters are reassigned on each pass of the frontier walk',
        ].join('\n'),
      ),
    ).toEqual([1, 3, 5, 7, 9, 11, 13, 15].map((line) => `${line} ${REASON}`))
  })

  it('leaves a ts directive to ban-ts-comment where that rule reports it, so it gets one finding', () => {
    const directives = [
      'export const title = (',
      '  <Title>',
      '    {/* @ts-expect-error */}',
      '    <Legacy />',
      '  </Title>',
      ')',
      '/* @ts-expect-error */',
      '// @ts-expect-error ok',
      '/**',
      ' * @ts-ignore ok */',
    ].join('\n')
    expect(checkText('apps/portal/src/Title.tsx', directives)).toEqual([])
  })

  it('still flags a ts directive where ban-ts-comment does not report it', () => {
    const lines = (path: string, text: string): ReadonlyArray<number> =>
      checkText(path, text).map((finding) => finding.line)
    // Files ESLint does not lint, or with a comment that could switch the rule off.
    expect(
      lines('apps/portal/src/legacy.js', '/* @ts-expect-error */'),
    ).toEqual([1])
    expect(
      lines('packages/agent-lint/fixtures/x/a.ts', '/* @ts-expect-error */'),
    ).toEqual([1])
    expect(
      lines(
        'apps/portal/src/a.ts',
        '/* eslint-disable @typescript-eslint/ban-ts-comment -- the next line is generated by protoc */\n/* @ts-expect-error */',
      ),
    ).toEqual([2])
    expect(
      lines(
        'apps/portal/src/a.ts',
        '/* eslint @typescript-eslint/ban-ts-comment: "off" */\n// @ts-expect-error ok',
      ),
    ).toEqual([2])
    expect(
      lines(
        'apps/portal/src/a.ts',
        '/* eslint-disable -- the whole file is generated by protoc */\n/* @ts-expect-error */',
      ),
    ).toEqual([2])
    // Descriptions ban-ts-comment accepts by length, and a directive it does not read.
    expect(
      lines(
        'apps/portal/src/a.ts',
        [
          '// @ts-expect-error: ok',
          '/* @ts-expect-error intentional */',
          '/* @ts-expect-error',
          '   ok */',
        ].join('\n'),
      ),
    ).toEqual([1, 2, 3])
  })

  it('leaves a ts directive to ban-ts-comment in a file whose eslint-disable comments name other rules', () => {
    expect(
      checkText(
        'apps/portal/src/a.ts',
        [
          '/* eslint-disable functional/no-let -- the counters are reset on each pass */',
          '// eslint-disable-next-line functional/immutable-data -- the buffer is ours',
          '// @ts-expect-error ok',
        ].join('\n'),
      ),
    ).toEqual([])
  })

  it("keeps ban-ts-comment's reach equal to the ESLint settings", () => {
    const configs = eslintConfig('.')
    const globalIgnores = configs.flatMap((config) =>
      Object.keys(config).every((key) => key === 'ignores')
        ? (config.ignores ?? [])
        : [],
    )
    expect(globalIgnores).toEqual(BAN_TS_COMMENT_REACH.ignores)
    const banning = configs.filter(
      (config) =>
        config.rules?.['@typescript-eslint/ban-ts-comment'] !== undefined,
    )
    expect(banning).toHaveLength(1)
    const [block] = banning
    expect(block?.ignores).toBeUndefined()
    expect(block?.rules?.['@typescript-eslint/ban-ts-comment']).toEqual([
      'error',
      expect.objectContaining({
        'ts-expect-error': 'allow-with-description',
        'ts-ignore': 'allow-with-description',
        minimumDescriptionLength: BAN_TS_COMMENT_REACH.minimumDescriptionLength,
      }),
    ])
    const globs = (block?.files ?? []).flat()
    fc.assert(
      fc.property(
        fc.constantFrom(
          'a.ts',
          'a.tsx',
          'a.mts',
          'a.cts',
          'a.d.ts',
          'a.js',
          'a.jsx',
          'a.mjs',
          'a.cjs',
        ),
        (name) => {
          const path = `apps/portal/src/${name}`
          expect(BAN_TS_COMMENT_REACH.files.test(path)).toBe(
            globs.some(
              (glob) => typeof glob === 'string' && matchesGlob(path, glob),
            ),
          )
        },
      ),
    )
    expect(FAIL_IN_TESTS_TOO.has('@typescript-eslint/ban-ts-comment')).toBe(
      true,
    )
    expect(FAIL_IN_TESTS_TOO.has(REASON)).toBe(true)
  })

  it('leaves a suppression with no reason to the check that demands one', () => {
    expect(
      rulesOn(
        [
          '// @ts-expect-error',
          '// biome-ignore lint/suspicious/noExplicitAny:',
          '// eslint-disable-next-line functional/no-let',
        ].join('\n'),
      ),
    ).toEqual(['3 text/eslint-disable-reason'])
  })

  it('ignores the same words inside a string or later in a comment', () => {
    expect(
      rulesOn(
        [
          "const example = '// biome-ignore lint/suspicious/noExplicitAny: test only'",
          '// A comment that quotes biome-ignore lint/x: shadcn is no suppression',
          'const note = `// @ts-expect-error TODO`',
        ].join('\n'),
      ),
    ).toEqual([])
  })

  it('counts any lone prose word as no reason, and a lone code name as one', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z][a-z'-]{0,15}$/u), (word) => {
        expect(isNoReason(word)).toBe(true)
        expect(isNoReason(` ${word}. */`)).toBe(true)
      }),
    )
    // A placeholder or a one-word stock reason stays no reason in any case.
    const noReasonWords: ReadonlySet<string> = new Set([
      'todo',
      'fixme',
      'tbd',
      'xxx',
      'test',
      'tests',
    ])
    fc.assert(
      fc.property(
        fc
          .stringMatching(/^[a-z]{1,8}[A-Z0-9][A-Za-z0-9]{0,8}$/u)
          .filter((name) => !noReasonWords.has(name.toLowerCase())),
        (name) => {
          expect(isNoReason(name)).toBe(false)
        },
      ),
    )
  })

  it('reads a placeholder or a one-word stock reason in mixed case as no reason', () => {
    expect(
      ['xXx', 'toDo', 'tbD', 'fixMe', 'tesT', 'tesTs'].filter(
        (word) => !isNoReason(word),
      ),
    ).toEqual([])
  })

  it('reads a stock phrase in any case and with a full stop', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('test only', 'false positive', 'see above', 'it works'),
        fc.boolean(),
        fc.boolean(),
        (phrase, upper, stop) => {
          const written = upper ? phrase.toUpperCase() : phrase
          expect(isNoReason(stop ? `${written}.` : written)).toBe(true)
        },
      ),
    )
  })
})

describe("the text rules' messages", () => {
  it('teach no suppression form to write', () => {
    const brokenLines = [
      '// biome-ignore lint/a11y/useButtonType: legacy button',
      '// biome-ignore lint: the card is clickable as a whole',
    ]
    expect(
      TEXT_RULES.filter((rule) =>
        (typeof rule.message === 'string'
          ? [rule.message]
          : brokenLines.map(rule.message)
        ).some((message) =>
          /\/\/\s*(?:biome-ignore|eslint-disable)/u.test(message),
        ),
      ).map((rule) => rule.id),
    ).toEqual([])
  })

  it('word a suppression of every rule apart from one of an accessibility rule', () => {
    const messageOn = (line: string) => checkText('a.ts', line)[0]?.message
    expect(
      messageOn('// biome-ignore lint/a11y/useButtonType: legacy button'),
    ).toMatch(/^Do not suppress an accessibility rule/u)
    expect(
      messageOn('// biome-ignore lint: the card is clickable as a whole'),
    ).toMatch(/^A suppression with a bare `lint` silences every rule/u)
  })

  it('flags the whole line, so the flagged text is the line', () => {
    const line = 'export const kept = 1 // done \u2705'
    expect(
      checkText('a.ts', `// first\n${line}\n`).map((d) => [
        d.line,
        d.column,
        d.endColumn,
      ]),
    ).toEqual([[2, 1, line.length + 1]])
  })
})
