import { describe, expect, it } from 'vitest'
import {
  canResumePrimaryName,
  getPrimaryNamePlan,
  getResolverSetupReason,
  isPlannedSigner,
  type PrimaryNamePlanInput,
  shouldBundlePrimaryNameCalls,
  shouldShowResolverSetup,
} from './primaryNamePlan'

const ACCOUNT = '0xAbCdEf0000000000000000000000000000000001'
const OTHER = '0x2222222222222222222222222222222222222222'

const input = (
  overrides: Partial<PrimaryNamePlanInput> = {},
): PrimaryNamePlanInput => ({
  name: 'alice.eth',
  account: ACCOUNT,
  isExpired: false,
  primaryName: null,
  forwardAddress: ACCOUNT,
  isOwner: true,
  canSetAddress: true,
  reach: 'reachable',
  hasAddrReverse: false,
  ...overrides,
})
const plan = (overrides: Partial<PrimaryNamePlanInput> = {}) =>
  getPrimaryNamePlan(input(overrides))

it('distinguishes a missing resolver from a resolver the owner cannot write to', () => {
  expect(getResolverSetupReason(null)).toBe('missing-resolver')
  expect(getResolverSetupReason(OTHER)).toBe('no-permission')
})

describe('getPrimaryNamePlan', () => {
  const subname = {
    name: 'claws.paws.eth',
    primaryName: 'claws.eth',
    forwardAddress: null,
    canSetAddress: false,
  }

  it('only offers resolver setup while the shared transaction modal is idle', () => {
    const setup = plan(subname)
    expect(shouldShowResolverSetup(setup, false, null)).toBe(true)
    expect(shouldShowResolverSetup(setup, true, null)).toBe(false)
    expect(
      shouldShowResolverSetup(setup, false, { account: ACCOUNT, nonce: 'n' }),
    ).toBe(false)
    expect(shouldShowResolverSetup(plan(), false, null)).toBe(false)
  })

  it('keeps setup through failed reads and releases it after a successful retry', () => {
    const failed = input({ ...subname, forwardAddress: undefined })
    const ready = input({ ...subname, forwardAddress: ACCOUNT })
    const visible = (
      current: PrimaryNamePlanInput,
      status: 'idle' | 'pending' | 'error' | 'success',
    ) =>
      shouldShowResolverSetup(
        getPrimaryNamePlan(current),
        false,
        null,
        status,
        current,
      )
    expect(visible(failed, 'error')).toBe(true)
    expect(visible(ready, 'pending')).toBe(true)
    expect(visible(ready, 'success')).toBe(false)
    expect(visible(failed, 'idle')).toBe(false)
    expect(visible(input(subname), 'success')).toBe(true)
  })

  it.each([
    { isOwner: false },
    { isExpired: true },
    { account: undefined },
    { primaryName: subname.name },
    { reach: 'unreachable' as const },
  ])('does not keep setup after losing eligibility: %o', (overrides) => {
    const current = input({
      ...subname,
      forwardAddress: undefined,
      ...overrides,
    })
    for (const status of ['pending', 'error'] as const) {
      expect(
        shouldShowResolverSetup(
          getPrimaryNamePlan(current),
          false,
          null,
          status,
          current,
        ),
      ).toBe(false)
    }
  })

  it('guides a subname owner through resolver setup before attempting any writes', () => {
    expect(plan(subname)).toEqual({ kind: 'needs-resolver' })
    expect(plan({ ...subname, canSetAddress: true })).toEqual({
      kind: 'ready',
      calls: ['forward', 'default-reverse'],
    })
    expect(plan({ ...subname, forwardAddress: ACCOUNT })).toEqual({
      kind: 'ready',
      calls: ['default-reverse'],
    })
  })

  it.each<[string, Partial<PrimaryNamePlanInput>]>([
    ['a visitor cannot edit the subname', { ...subname, isOwner: false }],
    ['the subname has expired', { ...subname, isExpired: true }],
    ['subname authority is pending', { ...subname, canSetAddress: undefined }],
    [
      'the subname resolver is unreachable',
      { ...subname, reach: 'unreachable' },
    ],
    ['no wallet is connected', { account: undefined }],
    ['the name has expired', { isExpired: true }],
    ['the name is already the primary name', { primaryName: 'alice.eth' }],
    ['the primary name is still loading', { primaryName: undefined }],
    ['the forward record is still loading', { forwardAddress: undefined }],
    ['ownership is unknown', { isOwner: undefined }],
    ['address authority is unknown', { canSetAddress: undefined }],
    ['the addr.reverse read is unknown', { hasAddrReverse: undefined }],
    [
      'the name only resolves to the account',
      { isOwner: false, canSetAddress: false },
    ],
    [
      'the name points elsewhere and the account cannot change it',
      { forwardAddress: OTHER, canSetAddress: false },
    ],
    [
      'the forward record would go to a resolver lookups do not reach',
      { forwardAddress: OTHER, reach: 'unreachable' },
    ],
    [
      'reach is still being checked',
      { forwardAddress: null, reach: 'checking' },
    ],
  ])('hides the action when %s', (_, overrides) => {
    expect(plan(overrides)).toEqual({ kind: 'hidden' })
  })

  it.each<[string, Partial<PrimaryNamePlanInput>, readonly string[]]>([
    ['the name already resolves to the account', {}, ['default-reverse']],
    [
      'replacing a different primary name',
      { primaryName: 'previous.eth' },
      ['default-reverse'],
    ],
    [
      'an owner without address authority whose name resolves to them',
      { canSetAddress: false, reach: 'unreachable' },
      ['default-reverse'],
    ],
    [
      'the forward record is unset',
      { forwardAddress: null },
      ['forward', 'default-reverse'],
    ],
    [
      'a role holder repointing a name it does not own',
      { forwardAddress: OTHER, isOwner: false },
      ['forward', 'default-reverse'],
    ],
    [
      'an addr.reverse entry would shadow the default',
      { forwardAddress: OTHER, hasAddrReverse: true },
      ['forward', 'default-reverse', 'addr-reverse'],
    ],
  ])('plans the writes for %s', (_, overrides, calls) => {
    expect(plan(overrides)).toEqual({ kind: 'ready', calls })
  })

  it('compares the forward record case-insensitively', () => {
    expect(
      plan({ forwardAddress: '0xabcdef0000000000000000000000000000000001' }),
    ).toEqual({
      kind: 'ready',
      calls: ['default-reverse'],
    })
  })
})

describe('shouldBundlePrimaryNameCalls', () => {
  it.each([
    [['forward', 'default-reverse'], true, false, true],
    [['forward', 'default-reverse'], false, false, false],
    [['forward', 'default-reverse'], true, true, false],
    [['default-reverse'], true, false, false],
  ] as const)(
    'bundles %j with atomic support %s and a declined upgrade %s: %s',
    (calls, canBatchAtomically, hasDeclinedUpgrade, expected) => {
      expect(
        shouldBundlePrimaryNameCalls({
          calls,
          canBatchAtomically,
          hasDeclinedUpgrade,
        }),
      ).toBe(expected)
    },
  )
})

describe('isPlannedSigner', () => {
  const scope = { account: ACCOUNT.toLowerCase() as `0x${string}`, nonce: 'n' }

  it.each([
    [ACCOUNT, true, true],
    [OTHER, true, false],
    [ACCOUNT, false, false],
  ] as const)(
    'checks reopening for %s with pending state %s',
    (account, isInFlight, expected) => {
      expect(canResumePrimaryName({ scope, account, isInFlight })).toBe(
        expected,
      )
    },
  )

  it('accepts the wallet the attempt was planned for, in any case', () => {
    expect(isPlannedSigner(scope, ACCOUNT)).toBe(true)
  })

  it.each<[string, Parameters<typeof isPlannedSigner>]>([
    ['another wallet', [scope, OTHER]],
    ['no wallet', [scope, undefined]],
    ['no attempt', [null, ACCOUNT]],
  ])('refuses %s', (_, args) => {
    expect(isPlannedSigner(...args)).toBe(false)
  })
})
