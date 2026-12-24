import { matchesGlob } from 'node:path'
import type { Diagnostic } from './types.ts'

type TextRule = {
  readonly id: string
  /** The message, or a function that words it for the line that breaks the rule. */
  readonly message: string | ((line: string) => string)
  /** The 1-based lines of a file's text that break the rule. */
  readonly lines: (text: string, path: string) => ReadonlyArray<number>
}

const ESLINT_DISABLE = /(?:\/\/|\/\*)\s*eslint-disable(?:-next-line|-line)?\b/u
/** A suppression of an accessibility rule, or of every rule at once (no `a11y` group). */
const A11Y_SUPPRESSION =
  /(?:\/\/|\/\*)\s*biome-ignore(?:-all|-start)?\s+lint(?:(?<a11y>\/a11y\b)|\s*:|\s*(?:\*\/|$))/u
const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\u{FE0F}/u

/**
 * A comment or a string literal, whichever starts first, so `//` inside a
 * string or after `http:` never reads as a comment. Regex literals are not
 * tokenized; a stray quote in one can skew the rest of its line.
 */
const COMMENT_OR_STRING =
  /(?<![:\\])\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`/gu

/** A line with its string literals emptied, so text inside strings never counts as a comment. */
const withoutStrings = (line: string): string =>
  line.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/gu, "''")

/** A rule that judges each line by itself. */
const eachLine =
  (breaks: (line: string) => boolean) =>
  (text: string): ReadonlyArray<number> =>
    text.split('\n').flatMap((line, index) => (breaks(line) ? [index + 1] : []))

type Comment = {
  readonly text: string
  /** The 1-based line the comment starts on. */
  readonly line: number
}

/** Every `//` and block comment of `text`, strings skipped. */
const commentsOf = (text: string): ReadonlyArray<Comment> =>
  [...text.matchAll(COMMENT_OR_STRING)].flatMap(({ 0: token, index }) =>
    token.startsWith('/')
      ? [{ text: token, line: text.slice(0, index).split('\n').length }]
      : [],
  )

/** The lines of `text` where an emoji sits inside a `//` or block comment. */
const emojiCommentLines = (text: string): ReadonlyArray<number> =>
  EMOJI.test(text)
    ? commentsOf(text).flatMap((comment) =>
        comment.text
          .split('\n')
          .flatMap((line, offset) =>
            EMOJI.test(line) ? [comment.line + offset] : [],
          ),
      )
    : []

/**
 * Where a suppression starts inside a comment: at the comment's opening, or at
 * the start of a line inside a block comment, after its `*`.
 */
const SUPPRESSION_START =
  /(?:^|\n)[ \t]*(?:\/\/+|\/\*+|\*+)?[ \t]*(?=eslint-disable|biome-ignore|@ts-(?:expect-error|ignore)\b)/gu

/**
 * The reason each kind of suppression gives: after ` -- ` for ESLint, after
 * the rule's colon for Biome, after the directive for TypeScript. A
 * suppression with no reason at all is left to the check that demands one:
 * `text/eslint-disable-reason`, Biome itself, typescript-eslint's
 * `ban-ts-comment`.
 */
const SUPPRESSION_REASON =
  /^(?:eslint-disable(?:-next-line|-line)?\b[\s\S]*?\s--\s+(?<eslint>[\s\S]*)|biome-ignore(?:-all|-start)?\s+\S+?:\s*(?<biome>\S[\s\S]*)|@ts-(?:expect-error|ignore)\b[\s\-:]*(?<typescript>\S[\s\S]*))$/u

/**
 * A leading word that marks a reason as still to be written, with its ticket
 * in brackets if any; the words after it are judged as the reason.
 */
const PLACEHOLDER = /^(?:todo|fixme|tbd|xxx)\b(?:\([^)]*\))?[\s:-]*/iu

/**
 * Reasons that would read the same at any site, compared in lower case with
 * a final full stop dropped.
 */
const STOCK_REASONS: ReadonlySet<string> = new Set([
  '<explanation>',
  'n/a',
  'as above',
  'same as above',
  'see above',
  'see below',
  'explained above',
  'no reason',
  'on purpose',
  'by design',
  'false positive',
  'known issue',
  'legacy code',
  'old code',
  'generated code',
  'generated file',
  'auto-generated',
  'auto generated',
  'temporary fix',
  'temporary workaround',
  'quick fix',
  'fix later',
  'will fix later',
  'it works',
  'this is safe',
  "it's safe",
  'safe here',
  'not needed',
  'needed here',
  'required here',
  'trust me',
  'type error',
  'ts error',
  'lint error',
  'test',
  'tests',
  'test only',
  'tests only',
  'test code',
  'test file',
  'for tests',
  'for testing',
  'only in tests',
  'test mock',
  'test mocks',
  'test fixture',
  'test fixtures',
])

/**
 * A word that names something in the code: an inner capital, a digit, or a
 * character a prose word does not hold (`isReady`, `useEffect`, `cookieStore.set`).
 */
const isCodeName = (word: string): boolean =>
  /[A-Z0-9]/u.test(word.slice(1)) || /[`_$.()[\]#/<>]/u.test(word)

/**
 * Where typescript-eslint's `ban-ts-comment`, as `src/eslintConfig.ts` sets it,
 * reports a ts directive itself: the TypeScript files ESLint lints, short of
 * its ignores, with a description shorter than its minimum length. A file with
 * a comment that names the rule, or an eslint-disable that names no rule, could
 * switch it off, so there the text check still reports. test/text.test.ts keeps
 * these equal to the settings.
 */
export const BAN_TS_COMMENT_REACH = {
  files: /\.(?:tsx?|mts|cts)$/u,
  ignores: [
    '**/node_modules/**',
    '**/dist/**',
    '**/.wrangler/**',
    '**/*.gen.ts',
    '**/*.gen.d.ts',
    '**/worker-configuration.d.ts',
    '**/packages/agent-lint/fixtures/**',
    '**/packages/agent-lint/test/rule-fixtures/**',
  ],
  minimumDescriptionLength: 3,
} as const

/** ban-ts-comment's own reading of a directive: a `//` comment's text, a block comment's last line. */
const LINE_DIRECTIVE = /^\/*\s*@ts-(?:expect-error|ignore)(?<description>.*)/u
const BLOCK_DIRECTIVE =
  /^\s*(?:\/|\*)*\s*@ts-(?:expect-error|ignore)(?<description>.*)/u

/** The length ban-ts-comment counts: user-perceived characters. */
const lengthOf = (text: string): number =>
  [...new Intl.Segmenter().segment(text)].length

/** Whether ban-ts-comment reports the ts directive this comment holds. */
const banTsCommentReports = (comment: string): boolean => {
  const description = comment.startsWith('//')
    ? LINE_DIRECTIVE.exec(comment.slice(2))?.groups?.description
    : BLOCK_DIRECTIVE.exec(
        comment
          .slice(2, -2)
          .split(/\r\n|[\r\n\u2028\u2029]/u)
          .at(-1) ?? '',
      )?.groups?.description
  return (
    description !== undefined &&
    lengthOf(description.trim()) < BAN_TS_COMMENT_REACH.minimumDescriptionLength
  )
}

/** An eslint-disable comment that names no rule, and so switches every rule off. */
const ESLINT_DISABLE_EVERY_RULE =
  /eslint-disable(?:-next-line|-line)?[ \t]*(?:\*\/|--|$)/mu

/** Whether ban-ts-comment runs on this file with nothing able to switch it off. */
const banTsCommentRunsOn = (path: string, text: string): boolean =>
  BAN_TS_COMMENT_REACH.files.test(path) &&
  !BAN_TS_COMMENT_REACH.ignores.some((glob) => matchesGlob(path, glob)) &&
  !text.includes('ban-ts-comment') &&
  !ESLINT_DISABLE_EVERY_RULE.test(text)

/** Whether a suppression's reason says nothing about its own line. */
export const isNoReason = (reason: string): boolean => {
  const normal = reason
    .replace(/\*\/[\s\S]*$/u, '')
    .replace(/\s*\n[ \t]*\*?/gu, ' ')
    .trim()
    .replace(/[.!]+$/u, '')
    .replace(/\s+/gu, ' ')
  const words = normal.split(' ').filter((word) => word !== '')
  const afterPlaceholder = normal.replace(PLACEHOLDER, '')
  if (afterPlaceholder !== normal) {
    // `TODO: fix later` is no reason; `TODO(WEB-1): the lib types lack the field` is one.
    const rest = afterPlaceholder.split(' ').filter((word) => word !== '')
    return rest.length <= 2 || isNoReason(afterPlaceholder)
  }
  return (
    words.length === 0 ||
    STOCK_REASONS.has(normal.toLowerCase()) ||
    (words.length === 1 && !isCodeName(words[0] ?? ''))
  )
}

/**
 * The lines where a suppression comment starts whose reason is no reason. A
 * ts directive that ban-ts-comment reports in this file is left to it, so one
 * fault gets one finding.
 */
const vagueReasonLines = (
  text: string,
  path: string,
): ReadonlyArray<number> => {
  const isBanTsCommentOn = banTsCommentRunsOn(path, text)
  return commentsOf(text).flatMap((comment) => {
    const lastLine = comment.line + comment.text.split('\n').length - 1
    const starts = [...comment.text.matchAll(SUPPRESSION_START)].map(
      (match) => ({
        at: match.index + match[0].length,
        line:
          comment.line +
          comment.text.slice(0, match.index + match[0].length).split('\n')
            .length -
          1,
      }),
    )
    return starts.flatMap((start, order) => {
      const end = starts[order + 1]?.at ?? comment.text.length
      // The next suppression's own opening is not part of this one's reason.
      const suppression = comment.text
        .slice(start.at, end)
        .replace(/\n[ \t]*(?:\/\/+|\/\*+|\*+)?[ \t]*$/u, '')
      const groups = SUPPRESSION_REASON.exec(suppression)?.groups
      const reason = groups?.eslint ?? groups?.biome ?? groups?.typescript
      if (reason === undefined || !isNoReason(reason)) return []
      const isLeftToBanTsComment =
        groups?.typescript !== undefined &&
        isBanTsCommentOn &&
        start.line === lastLine &&
        banTsCommentReports(comment.text)
      return isLeftToBanTsComment ? [] : [start.line]
    })
  })
}

/**
 * Checks no linter can make: they read comments, which Biome plugins cannot
 * see, so they run over the text of each changed file.
 */
export const TEXT_RULES: ReadonlyArray<TextRule> = [
  {
    id: 'text/no-a11y-suppression',
    message: (line) =>
      A11Y_SUPPRESSION.exec(withoutStrings(line))?.groups?.a11y === undefined
        ? 'A suppression with a bare `lint` silences every rule, the accessibility rules too: name the one rule it is for, with a reason specific to its line.'
        : 'Do not suppress an accessibility rule; fix the markup (STYLEGUIDE.md: never suppress a11y warnings).',
    lines: eachLine((line) => A11Y_SUPPRESSION.test(withoutStrings(line))),
  },
  {
    id: 'text/eslint-disable-reason',
    message:
      'Do not add an eslint-disable comment: rewrite the code, or raise the rule with the owner.',
    lines: eachLine((line) => {
      const code = withoutStrings(line)
      return ESLINT_DISABLE.test(code) && !/\s--\s+\S/u.test(code)
    }),
  },
  {
    id: 'text/specific-suppression-reason',
    message:
      'A suppression is no fix: rewrite the code, or raise the rule with the owner. A reason that is a placeholder, a stock phrase or a single word would read the same anywhere; a reason names the check, type or state that makes this line safe.',
    lines: vagueReasonLines,
  },
  {
    id: 'text/no-emoji-in-comments',
    message: 'No emojis in comments; say it in words.',
    lines: emojiCommentLines,
  },
]

/** Every line of `text` that breaks a text rule, located in `path`. */
export const checkText = (
  path: string,
  text: string,
): ReadonlyArray<Diagnostic> => {
  const lines = text.split('\n')
  return TEXT_RULES.flatMap((rule) =>
    rule.lines(text, path).map(
      (line): Diagnostic => ({
        tool: 'text',
        rule: rule.id,
        path,
        line,
        endLine: line,
        // A text rule judges the whole line.
        column: 1,
        endColumn: (lines[line - 1] ?? '').length + 1,
        message:
          typeof rule.message === 'string'
            ? rule.message
            : rule.message(lines[line - 1] ?? ''),
      }),
    ),
  ).toSorted((a, b) => a.line - b.line)
}
