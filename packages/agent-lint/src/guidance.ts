import type { Finding } from './types.ts'

const appended =
  (guidance: string) =>
  (first: string): string =>
    `${first} ${guidance}`.trim()

/** The name a naming-convention message reports, as in "Variable name `found` must match ...". */
const REPORTED_NAME = /name `([^`]+)`/u

/** The first letter after a prefix and digits, which must be a capital: the `f` of `is2fa`. */
const LETTER_AFTER_DIGITS = /(?<=^(?:is|has|should|can)[0-9]+)[a-z]/u

/** A negative boolean: the `cannot` of `cannotSave`, which reads as `canSave` turned around. */
const NEGATIVE_PREFIX = /^cannot(?=[A-Z0-9])/u

/**
 * The boolean name the wiki asks for: `found` becomes `isFound`. A name that
 * has its prefix and digits needs only a capital after them: `is2fa`
 * becomes `is2Fa`. A negative `cannotSave` becomes `canSave`, with every
 * reader of it negated. A name that ends in s is often a verb (`fits`), where
 * `is` would not read, so there it asks for a name that starts with one of
 * the words.
 */
const booleanName = (first: string): string => {
  const name = REPORTED_NAME.exec(first)?.[1]
  const withCapital = name?.replace(LETTER_AFTER_DIGITS, (letter) =>
    letter.toUpperCase(),
  )
  if (withCapital !== undefined && withCapital !== name) {
    return `A boolean starts with is, has, should or can, and a capital follows any digits: write \`${withCapital}\` for \`${name}\`.`
  }
  if (name !== undefined && NEGATIVE_PREFIX.test(name)) {
    return `A boolean starts with is, has, should or can: write \`${name.replace(NEGATIVE_PREFIX, 'can')}\` for \`${name}\`, and negate it where it is read.`
  }
  if (name?.endsWith('s') === true) {
    return `A boolean starts with is, has, should or can: write a name for \`${name}\` that starts with one of them.`
  }
  const example =
    name === undefined
      ? 'isReady'
      : `is${name.charAt(0).toUpperCase()}${name.slice(1)}`
  return `A boolean starts with is, has, should or can: write \`${example}\`${name === undefined ? '' : ` for \`${name}\``}.`
}

/** naming-convention's message for a name in the wrong form, which already says what to write. */
const FORM_MESSAGE = /must match one of the following formats/u

/** prefer-query-options' message for a query key typed as an array, in a filter or a client call. */
export const TYPED_QUERY_KEY =
  /^Prefer referencing a queryKey from a queryOptions\(\) result/u

/** Where a typed query key comes from instead; no-literal-query-keys' own message says the same. */
const QUERY_KEY_FUNCTION =
  "Take the key from the resource's key function, made with createQueryKey or qk; do not type the array."

/** How to reach every query of one group, true whether or not the key function returns a group's key. */
const QUERY_KEY_GROUP =
  "For every query of one group, filter on the key function's name, `predicate: (query) => query.queryKey[0] === namesQueryKey.key`, or, for keys made with qk, pass `queryKey: $qk({ $scope: 'names' })`."

const QUERY_KEY_SOURCE = `${QUERY_KEY_FUNCTION} ${QUERY_KEY_GROUP}`

/**
 * What to write instead, for linter messages that only say what is wrong,
 * taken from the wiki's rule: each turns the first line of the message into
 * one that says what to write.
 */
export const GUIDANCE: Readonly<Record<string, (first: string) => string>> = {
  'lint/style/noNestedTernary': appended(
    'Three or more branches use match from ts-pattern; two branches may be a ternary.',
  ),
  '@typescript-eslint/naming-convention': (first) =>
    FORM_MESSAGE.test(first) ? first : booleanName(first),
  '@eslint-react/no-leaked-conditional-rendering': appended(
    'Make the left side of && a boolean, such as `count > 0 && ...` or `value != null && ...`.',
  ),
  '@tanstack/query/prefer-query-options': (first) =>
    TYPED_QUERY_KEY.test(first) ? appended(QUERY_KEY_SOURCE)(first) : first,
  'plugin/no-literal-query-keys': appended(QUERY_KEY_GROUP),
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
