import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { exitCode, rate, severityOf } from '../src/severity.ts'
import type { Finding, RatedFinding } from '../src/types.ts'

const SWITCHED_ON: ReadonlySet<string> = new Set([
  'lint/suspicious/noExplicitAny',
  'plugin/no-empty-catch',
  'agent/no-foreign-testid',
])

const finding = (rule: string, path: string): Finding => ({
  tool: 'biome',
  rule,
  path,
  line: 1,
  endLine: 1,
  message: 'm',
  reason: 'changed-line',
})

describe('severityOf', () => {
  it.each([
    'apps/portal/src/a.test.tsx',
    'packages/utils/src/neverthrow/__tests__/b.test.ts',
    'e2e/helpers/standIn.ts',
    'apps/manager/src/Button.stories.tsx',
    'apps/manager/src/features/migration/service/_fixtures/index.ts',
    'apps/manager/src/features/profile/MOCK.ts',
    'apps/manager/src/lib/smart-account/SmartAccountContext.mocks.ts',
    'apps/manager/src/test-utils/safeWallet.fixture.ts',
    'apps/manager/src/features/og/avatarImage.fixture.ts',
    'apps/manager/src/utils/test-utils.tsx',
    'apps/manager/src/utils/xstate-store.test-d.ts',
    'workers/api-worker/test-db.setup.ts',
    'apps/manager/src/features/profile/service/__mocks__/changeResolver.ts',
    'packages/utils/src/neverthrow/__tests__/helpers.ts',
    'apps/manager/.storybook/main.ts',
  ])('warns for a rule the settings switch on in the test kind %s', (path) => {
    expect(
      severityOf({ rule: 'lint/suspicious/noExplicitAny', path }, SWITCHED_ON),
    ).toBe('warning')
  })

  it.each([
    'apps/portal/src/a.tsx',
    'packages/utils/src/invariant.ts',
    'apps/manager/src/storybook.ts',
  ])('fails for the same rule in the source file %s', (path) => {
    expect(
      severityOf({ rule: 'lint/suspicious/noExplicitAny', path }, SWITCHED_ON),
    ).toBe('error')
  })

  it("fails for a linter's own default rule in a test, as the repo's gate does", () => {
    expect(
      severityOf(
        {
          rule: 'lint/correctness/noUnsafeOptionalChaining',
          path: 'src/a.test.ts',
        },
        SWITCHED_ON,
      ),
    ).toBe('error')
  })

  it('fails for the eslint-disable reason check in a test too, as the wiki says', () => {
    expect(
      severityOf({ rule: 'text/eslint-disable-reason', path: 'src/a.test.ts' }),
    ).toBe('error')
  })

  it.each([
    'plugin/no-skipped-tests',
    'agent/no-foreign-testid',
    'testing-library/prefer-find-by',
    'testing-library/prefer-user-event',
  ])('fails for %s, a rule only for tests, in a test', (rule) => {
    expect(severityOf({ rule, path: 'src/a.test.tsx' })).toBe('error')
  })

  it('reads the registry when no set is given', () => {
    expect(
      severityOf({ rule: 'plugin/no-empty-catch', path: 'src/a.test.ts' }),
    ).toBe('warning')
    expect(
      severityOf({ rule: 'plugin/no-empty-catch', path: 'src/a.ts' }),
    ).toBe('error')
  })

  it('never warns outside a test kind, whatever the rule', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...SWITCHED_ON, 'lint/style/useConst', 'TS2532'),
        fc.stringMatching(/^[a-z]{1,8}(?:\/[a-z]{1,8}){0,3}\.tsx?$/u),
        (rule, path) => severityOf({ rule, path }, SWITCHED_ON) === 'error',
      ),
    )
  })
})

describe('rate', () => {
  it('keeps every finding and adds its severity', () => {
    const findings = [
      finding('plugin/no-empty-catch', 'src/a.test.tsx'),
      finding('plugin/no-empty-catch', 'src/a.tsx'),
    ]
    expect(rate(findings, SWITCHED_ON)).toEqual([
      { ...findings[0], severity: 'warning' },
      { ...findings[1], severity: 'error' },
    ])
  })
})

describe('exitCode', () => {
  const rated = (severity: RatedFinding['severity']): RatedFinding => ({
    ...finding('plugin/no-empty-catch', 'src/a.ts'),
    severity,
  })

  it('is 0 when the change adds nothing', () => {
    expect(exitCode({ findings: [], errors: [] })).toBe(0)
  })

  it('is 0 when the change adds only warnings', () => {
    expect(
      exitCode({ findings: [rated('warning'), rated('warning')], errors: [] }),
    ).toBe(0)
  })

  it('is 1 when the change adds an error, with or without warnings', () => {
    expect(
      exitCode({ findings: [rated('warning'), rated('error')], errors: [] }),
    ).toBe(1)
  })

  it('is 2 when a checker could not run', () => {
    expect(
      exitCode({
        findings: [rated('warning')],
        errors: ['biome did not start'],
      }),
    ).toBe(2)
  })
})
