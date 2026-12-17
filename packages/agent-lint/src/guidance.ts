import type { Finding } from './types.ts'

/** What to write instead, for linter messages that only say what is wrong. */
export const GUIDANCE: Readonly<Record<string, string>> = {
  'lint/style/noNestedTernary':
    'Three or more branches use match from ts-pattern; two branches may be a ternary.',
}

/** The finding with its rule's guidance added to the first line of its message. */
export const withGuidance = <T extends Pick<Finding, 'rule' | 'message'>>(
  finding: T,
): T => {
  const guidance = GUIDANCE[finding.rule]
  if (guidance === undefined) return finding
  const [first = '', ...rest] = finding.message.split('\n')
  return {
    ...finding,
    message: [`${first} ${guidance}`.trim(), ...rest].join('\n'),
  }
}
