import { describe, expect, it } from 'vitest'
import { checkText, TEXT_RULES } from '../src/text.ts'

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

  it('skips test-like files, whose comments may quote emoji test data', () => {
    expect(checkText('a.test.ts', '// Done ✅')).toEqual([])
  })
})

describe("the text rules' messages", () => {
  it('teach no suppression form to write', () => {
    expect(
      TEXT_RULES.filter((rule) =>
        /\/\/\s*(?:biome-ignore|eslint-disable)/u.test(rule.message),
      ).map((rule) => rule.id),
    ).toEqual([])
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
