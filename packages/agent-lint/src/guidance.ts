import type { Finding } from './types.ts'

const appended =
  (guidance: string) =>
  (first: string): string =>
    `${first} ${guidance}`.trim()

/** The name a naming-convention message reports, as in "Variable name `found` must match ...". */
const REPORTED_NAME = /name `([^`]+)`/u

/**
 * The boolean name the wiki asks for: `found` becomes `isFound`. A name that
 * ends in s is often a verb (`fits`), where `is` would not read, so there it
 * asks for a name that starts with one of the words.
 */
const booleanName = (first: string): string => {
  const name = REPORTED_NAME.exec(first)?.[1]
  if (name?.endsWith('s') === true) {
    return `A boolean starts with is, has, should or can: write a name for \`${name}\` that starts with one of them.`
  }
  const example =
    name === undefined
      ? 'isReady'
      : `is${name.charAt(0).toUpperCase()}${name.slice(1)}`
  return `A boolean starts with is, has, should or can: write \`${example}\`${name === undefined ? '' : ` for \`${name}\``}.`
}

/**
 * What to write instead, for linter messages that only say what is wrong,
 * taken from the wiki's rule: each turns the first line of the message into
 * one that says what to write.
 */
export const GUIDANCE: Readonly<Record<string, (first: string) => string>> = {
  'lint/style/noNestedTernary': appended(
    'Three or more branches use match from ts-pattern; two branches may be a ternary.',
  ),
  '@typescript-eslint/naming-convention': booleanName,
  '@eslint-react/no-leaked-conditional-rendering': appended(
    'Make the left side of && a boolean, such as `count > 0 && ...` or `value != null && ...`.',
  ),
}

/** The finding with the first line of its message saying what to write, where its rule has guidance. */
export const withGuidance = <T extends Pick<Finding, 'rule' | 'message'>>(
  finding: T,
): T => {
  const guide = GUIDANCE[finding.rule]
  if (guide === undefined) return finding
  const [first = '', ...rest] = finding.message.split('\n')
  return { ...finding, message: [guide(first), ...rest].join('\n') }
}
