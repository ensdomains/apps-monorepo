import type { Diagnostic } from './types.ts'

/**
 * Words that stay as they are when identifiers are masked: keywords, type
 * keywords and the literal-like names, so that `as unknown` and `as any`, or
 * `typeof` and `instanceof`, still read differently.
 */
const KEPT_WORDS: ReadonlySet<string> = new Set([
  'abstract',
  'any',
  'as',
  'asserts',
  'async',
  'await',
  'bigint',
  'boolean',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'declare',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'function',
  'get',
  'if',
  'implements',
  'import',
  'in',
  'infer',
  'instanceof',
  'interface',
  'is',
  'keyof',
  'let',
  'namespace',
  'never',
  'new',
  'null',
  'number',
  'object',
  'of',
  'override',
  'private',
  'protected',
  'public',
  'readonly',
  'return',
  'satisfies',
  'set',
  'static',
  'string',
  'super',
  'switch',
  'symbol',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'unique',
  'unknown',
  'var',
  'void',
  'while',
  'with',
  'yield',
])

/** A string or template literal, a number, or a word; literals are matched first so their insides stay. */
const TOKEN =
  /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`|\d[\w.]*|[\p{L}_$][\p{L}\p{N}_$]*/gu

const PLACEHOLDER = '_'

/**
 * The text with each identifier replaced by one placeholder and whitespace
 * collapsed: a rename leaves it as it was. Keywords and literals stay.
 */
export const maskIdentifiers = (text: string): string =>
  text
    .replace(TOKEN, (token) =>
      /^[\p{L}_$]/u.test(token) && !KEPT_WORDS.has(token) ? PLACEHOLDER : token,
    )
    .replace(/\s+/gu, ' ')
    .trim()

/**
 * The characters of a line as the tool counts columns: Biome counts Unicode
 * code points, ESLint and the text checks count UTF-16 code units, as
 * JavaScript strings do.
 */
const unitsOf = (
  line: string,
  tool: Diagnostic['tool'],
): ReadonlyArray<string> =>
  tool === 'biome' ? Array.from(line) : line.split('')

/**
 * The masked text a finding flags, read from the start of its first line to
 * the end of its span: the span alone can be too narrow to tell two findings
 * apart (a restricted member access is the same two names wherever it is
 * called), and what stands before it on its line places it. Undefined when
 * the tool gave no span, or the span does not fit the text.
 */
export const flaggedText = (
  d: Pick<Diagnostic, 'line' | 'endLine' | 'column' | 'endColumn'> & {
    readonly tool?: Diagnostic['tool']
  },
  text: string,
): string | undefined => {
  if (d.column === undefined || d.endColumn === undefined) return undefined
  const lines = text.split('\n')
  const first = lines[d.line - 1]
  const last = lines[d.endLine - 1]
  if (first === undefined || last === undefined) return undefined
  const tool = d.tool ?? 'eslint'
  const lastUnits = unitsOf(last, tool)
  const isInLine =
    d.column >= 1 &&
    d.column - 1 <= unitsOf(first, tool).length &&
    d.endColumn >= 1 &&
    d.endColumn - 1 <= lastUnits.length &&
    (d.endLine > d.line || d.endColumn >= d.column)
  if (!isInLine) return undefined
  const end = lastUnits.slice(0, d.endColumn - 1).join('')
  return maskIdentifiers(
    [...lines.slice(d.line - 1, d.endLine - 1), end].join('\n'),
  )
}
