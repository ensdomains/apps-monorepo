import { RULES } from './registry.ts'
import { isTestLike } from './testLike.ts'
import type { Finding, RatedFinding, Severity } from './types.ts'

/** Every rule agent-lint's settings switch on (test/registry.test.ts keeps the registry complete). */
const SWITCHED_ON: ReadonlySet<string> = new Set(RULES.map((entry) => entry.id))

/**
 * Rules that fail in test kinds too: the eslint-disable reason check, whose
 * wiki entry (suppression-with-reason) ends "Also in tests.", and the four
 * rules that exist only for tests, which as warnings could never fail a run.
 */
export const FAIL_IN_TESTS_TOO: ReadonlySet<string> = new Set([
  'text/eslint-disable-reason',
  'plugin/no-skipped-tests',
  'agent/no-foreign-testid',
  'testing-library/prefer-find-by',
  'testing-library/prefer-user-event',
])

/**
 * A rule the settings switch on fails in source code and only warns in test
 * kinds: tests, end-to-end tests, their helpers and fixtures, mocks and
 * stories. A rule the linter checks by its own defaults, which the settings
 * leave alone, fails in test kinds too: Biome's recommended rules, as in the
 * repo's own gate, and the rules of Biome's test domain, which the agent
 * settings switch on and main's gate does not run. So do the rules in
 * FAIL_IN_TESTS_TOO.
 */
export const severityOf = (
  finding: Pick<Finding, 'rule' | 'path'>,
  switchedOn: ReadonlySet<string> = SWITCHED_ON,
): Severity =>
  isTestLike(finding.path) &&
  switchedOn.has(finding.rule) &&
  !FAIL_IN_TESTS_TOO.has(finding.rule)
    ? 'warning'
    : 'error'

export const rate = (
  findings: ReadonlyArray<Finding>,
  switchedOn: ReadonlySet<string> = SWITCHED_ON,
): ReadonlyArray<RatedFinding> =>
  findings.map((finding) => ({
    ...finding,
    severity: severityOf(finding, switchedOn),
  }))

/**
 * 2 when a checker could not run, 1 when the change adds an error, and 0 when
 * it adds nothing or only warnings.
 */
export const exitCode = (input: {
  readonly findings: ReadonlyArray<RatedFinding>
  readonly errors: ReadonlyArray<string>
}): number => {
  if (input.errors.length > 0) return 2
  return input.findings.some((finding) => finding.severity === 'error') ? 1 : 0
}
