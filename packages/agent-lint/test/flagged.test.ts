import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { flaggedText, maskIdentifiers } from '../src/flagged.ts'

describe('maskIdentifiers', () => {
  it('replaces each identifier with one placeholder and collapses whitespace', () => {
    expect(maskIdentifiers('const   forward =\n  client.request')).toBe(
      'const _ = _._',
    )
  })

  it('keeps keywords and type keywords, so different constructs stay apart', () => {
    expect(maskIdentifiers('value as unknown')).toBe('_ as unknown')
    expect(maskIdentifiers('typeof value === "string"')).toBe(
      'typeof _ === "string"',
    )
    expect(maskIdentifiers('const value: any')).not.toBe(
      maskIdentifiers('const value: never'),
    )
  })

  it('keeps string, template and number literals as they are', () => {
    expect(maskIdentifiers(`call('a b', \`x \${y}\`, 0x1f, 2n)`)).toBe(
      `_('a b', \`x \${y}\`, 0x1f, 2n)`,
    )
  })

  it('gives a rename the same text', () => {
    const names = fc.stringMatching(/^[a-z][a-zA-Z0-9]{0,8}$/u)
    fc.assert(
      fc.property(names, names, (first, second) => {
        fc.pre(![first, second].some((name) => maskIdentifiers(name) !== '_'))
        expect(maskIdentifiers(`const ${first} = request as Send`)).toBe(
          maskIdentifiers(`const ${second} = request as Send`),
        )
      }),
    )
  })
})

describe('flaggedText', () => {
  const text = [
    '  const forward = client.request as Send',
    '  return a',
    '    ? b',
    '    : c',
  ].join('\n')

  it('reads from the start of the span line to the end of the span, masked', () => {
    expect(
      flaggedText({ line: 1, endLine: 1, column: 19, endColumn: 41 }, text),
    ).toBe('const _ = _._ as _')
  })

  it('reads a span over several lines', () => {
    expect(
      flaggedText({ line: 2, endLine: 4, column: 10, endColumn: 8 }, text),
    ).toBe('return _ ? _ : _')
  })

  it('has no text when the stage gave no span, or the span is not in the file', () => {
    expect(flaggedText({ line: 1, endLine: 1 }, text)).toBeUndefined()
    expect(
      flaggedText({ line: 9, endLine: 9, column: 1, endColumn: 2 }, text),
    ).toBeUndefined()
    expect(
      flaggedText({ line: 1, endLine: 1, column: 30, endColumn: 90 }, text),
    ).toBeUndefined()
  })
})
