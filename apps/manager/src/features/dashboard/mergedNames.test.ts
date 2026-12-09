import type { NameSummary } from '@ens-apps/indexer/reads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toDashboardName } from './dashboardNames'
import {
  type DashboardName,
  formatShownExpiry,
  type MergedItem,
  mergedRowMetadata,
  toMergedItems,
  withShownExpiry,
} from './mergedNames'
import { formatDashboardDate } from './utils'

const makeName = (overrides: Partial<DashboardName> = {}): DashboardName => ({
  key: '0x01',
  name: 'alice.eth',
  protocol: 'v2',
  expiryDate: 100n,
  servedExpiry: null,
  graceEndsAt: null,
  createdAt: 100n,
  nameRoles: ['owner'],
  isLapsed: false,
  ...overrides,
})

const makeMerged = (overrides: Partial<MergedItem> = {}): MergedItem => ({
  kind: 'v2',
  key: '0x01',
  sortName: 'alice.eth',
  sortExpiry: 100n,
  sortCreated: 100n,
  name: makeName(),
  isMigrationEligible: false,
  isMigrationUpgradeable: false,
  ...overrides,
})

const makeMergedV2 = (overrides: Partial<MergedItem> = {}) =>
  makeMerged(overrides)

const makeMergedV1 = (overrides: Partial<MergedItem> = {}) =>
  makeMerged({
    kind: 'v1',
    sortName: 'bob.eth',
    sortExpiry: 0n,
    sortCreated: null,
    ...overrides,
  })

describe('toMergedItems', () => {
  it('keeps the order it is given and marks only eligible ENSv1 names for upgrade', () => {
    const items = toMergedItems(
      [
        makeName({ key: '0x2', name: 'zeta.eth' }),
        makeName({ key: '0x1', name: 'alpha.eth', protocol: 'v1' }),
        makeName({ key: '0x3', name: 'beta.eth', protocol: 'v1' }),
      ],
      new Set(['0x1', '0x2']),
    )

    expect(
      items.map(({ sortName, kind, isMigrationEligible }) => [
        sortName,
        kind,
        isMigrationEligible,
      ]),
    ).toEqual([
      ['zeta.eth', 'v2', false],
      ['alpha.eth', 'v1', true],
      ['beta.eth', 'v1', false],
    ])
  })
})

describe('mergedRowMetadata', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2024-01-01T00:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('flags v2 name matching primaryLabel as primary', () => {
    const item = makeMergedV2({ sortName: 'alice.eth', sortExpiry: 0n })
    const meta = mergedRowMetadata(item, 'alice.eth')
    expect(meta.isPrimary).toBe(true)
    expect(meta.isV1).toBe(false)
  })

  it('never flags v1 items as primary even on label match', () => {
    const item = makeMergedV1({ sortName: 'bob.eth', sortExpiry: 0n })
    const meta = mergedRowMetadata(item, 'bob.eth')
    expect(meta.isPrimary).toBe(false)
    expect(meta.isV1).toBe(true)
    expect(meta.avatarUrl).toBeUndefined()
  })

  it('takes the v2 avatar from avatarOverride only', () => {
    const item = makeMergedV2()
    expect(mergedRowMetadata(item, null, 'override').avatarUrl).toBe('override')
    expect(mergedRowMetadata(item, null).avatarUrl).toBeUndefined()
  })

  it('computes expiringSoon within 30 days', () => {
    const tenDaysFromNow = Math.floor(
      new Date('2024-01-11T00:00:00Z').getTime() / 1000,
    )
    const item = makeMergedV2({
      sortName: 'a.eth',
      sortExpiry: BigInt(tenDaysFromNow),
    })
    const meta = mergedRowMetadata(item, null)
    expect(meta.expiringSoon).toBe(true)
    expect(meta.daysUntilExpiry).toBe(10)
  })

  it('labels zero expiry timestamps as non-expiring', () => {
    const item = makeMergedV1({
      sortName: 'pokemon.fgeorgescu.eth',
      sortExpiry: 0n,
    })

    const meta = mergedRowMetadata(item, null)

    expect(meta.expiryDate).toBeNull()
    expect(meta.formattedExpiryDate).toBe('Does not expire')
    expect(meta.daysUntilExpiry).toBeNull()
  })

  it('uses reminder CTA for names expiring more than 7 days out', () => {
    const tenDaysFromNow = Math.floor(
      new Date('2024-01-11T00:00:00Z').getTime() / 1000,
    )
    const item = makeMergedV2({
      sortName: 'remind.eth',
      sortExpiry: BigInt(tenDaysFromNow),
    })
    const meta = mergedRowMetadata(item, null)
    expect(meta.expiryCta).toBe('remindMe')
  })

  it('uses renew CTA for names expiring within 7 days', () => {
    const sevenDaysFromNow = Math.floor(
      new Date('2024-01-08T00:00:00Z').getTime() / 1000,
    )
    const item = makeMergedV2({
      sortName: 'renew.eth',
      sortExpiry: BigInt(sevenDaysFromNow),
    })
    const meta = mergedRowMetadata(item, null)
    expect(meta.expiryCta).toBe('renew')
  })

  it('flags grace period metadata for expired v2 names', () => {
    const expired = Math.floor(
      new Date('2023-12-20T00:00:00Z').getTime() / 1000,
    )
    const item = makeMergedV2({
      sortName: 'grace.eth',
      sortExpiry: BigInt(expired),
      name: makeName({ graceEndsAt: BigInt(expired + 28 * 86_400) }),
    })
    const meta = mergedRowMetadata(item, null)
    expect(meta.isInGrace).toBe(true)
    expect(meta.graceEndDate?.getTime()).toBe((expired + 28 * 86_400) * 1000)
    expect(meta.useDefaultAvatar).toBe(true)
    expect(meta.showProminentRenew).toBe(true)
    expect(meta.expiryCta).toBe('renew')
  })

  it('shows the grace end bigname serves, read through toDashboardName', () => {
    const expiresAt = new Date('2023-12-20T00:00:00Z')
    // Not expiry + 28 days, so a computed grace end would not match.
    const graceEndsAt = new Date('2024-01-05T00:00:00Z')
    const summary: NameSummary = {
      name: 'served.eth',
      displayName: 'served.eth',
      namehash: '0x01',
      protocol: 'v2',
      relations: ['owner'],
      isPrimary: false,
      isMigrated: false,
      isWrapped: false,
      registrationStatus: 'expired',
      expiresAt,
      servedExpiry: null,
      graceEndsAt,
      registeredAt: null,
      createdAt: null,
    }
    const [item] = toMergedItems([toDashboardName(summary)])
    if (!item) throw new Error('expected one row')
    const meta = mergedRowMetadata(item, null)
    expect(meta.isInGrace).toBe(true)
    expect(meta.graceEndDate).toEqual(graceEndsAt)
    expect(meta.formattedExpiryDate).toBe(formatDashboardDate(expiresAt))
    expect(meta.formattedGraceEndDate).toBe(formatDashboardDate(graceEndsAt))
    expect(meta.expiryCta).toBe('renew')
  })

  it('gives an expired subname no grace, since bigname serves it none', () => {
    const expired = Math.floor(
      new Date('2023-12-20T00:00:00Z').getTime() / 1000,
    )
    const item = makeMergedV2({
      sortName: 'sub.alice.eth',
      sortExpiry: BigInt(expired),
      name: makeName({ name: 'sub.alice.eth', graceEndsAt: null }),
    })
    const meta = mergedRowMetadata(item, null)
    expect(meta.isInGrace).toBe(false)
    expect(meta.graceEndDate).toBeNull()
    expect(meta.expiryCta).toBeNull()
    expect(meta.formattedGraceEndDate).toBeNull()
  })
})

describe('withShownExpiry', () => {
  const secondsAt = (iso: string) =>
    BigInt(Math.floor(new Date(iso).getTime() / 1000))
  // A subname whose own expiry is years away.
  const subname = () =>
    mergedRowMetadata(
      makeMergedV2({
        sortName: 'sub.alice.eth',
        sortExpiry: secondsAt('2030-12-02T12:00:00Z'),
        name: makeName({ name: 'sub.alice.eth' }),
      }),
      null,
    )

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2024-01-01T00:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('dates a subname by the name above that expires first, and warns as it nears', () => {
    const parentExpiry = new Date('2024-01-11T00:00:00Z')

    const meta = withShownExpiry(subname(), {
      status: 'read',
      date: parentExpiry,
    })

    expect(meta.formattedExpiryDate).toBe(formatDashboardDate(parentExpiry))
    expect(meta.daysUntilExpiry).toBe(10)
    expect(meta.expiringSoon).toBe(true)
  })

  it('keeps grace and the renew prompt on its own expiry, which renewing it moves', () => {
    const own = subname()

    const meta = withShownExpiry(own, {
      status: 'read',
      date: new Date('2024-01-03T00:00:00Z'),
    })

    expect(meta.expiryDate).toEqual(own.expiryDate)
    expect(meta.expiryCta).toBe(own.expiryCta)
    expect(meta.isInGrace).toBe(own.isInGrace)
  })

  it('shows no date while a name above is unread, rather than its own', () => {
    const meta = withShownExpiry(subname(), { status: 'unread' })

    expect(meta.formattedExpiryDate).toBe('')
    expect(meta.daysUntilExpiry).toBeNull()
    expect(meta.expiringSoon).toBe(false)
  })
})

describe('formatShownExpiry', () => {
  it.each([
    [
      'the date',
      { status: 'read', date: new Date('2027-11-26T12:00:00Z') },
      formatDashboardDate(new Date('2027-11-26T12:00:00Z')),
    ],
    ['never expiring', { status: 'read', date: null }, 'Does not expire'],
    ['nothing while unread', { status: 'unread' }, null],
  ] as const)('labels %s', (_, shown, expected) => {
    expect(formatShownExpiry(shown)).toBe(expected)
  })
})
