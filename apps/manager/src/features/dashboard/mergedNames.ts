import { getServedExpiryStatus } from '@/features/grace/utils/gracePeriod'
import {
  type ShownExpiry,
  shownExpiryDate,
} from '@/features/profile/service/profileShownExpiry'
import type { RenewalProtocol } from '@/features/renew/utils/renewalProtocol'
import type { DashboardName } from './dashboardNames'
import {
  formatDashboardDate,
  getDaysUntil,
  isExpiringSoon,
  NON_EXPIRING_DATE_LABEL,
  toDateFromSeconds,
} from './utils'

export type {
  DashboardName,
  DashboardNameRole,
  NameVersion,
  SortDir,
  SortField,
} from './dashboardNames'

export type MergedItem = {
  readonly kind: RenewalProtocol
  readonly key: string
  readonly sortName: string
  readonly sortExpiry: bigint
  readonly sortCreated: bigint | null
  readonly name: DashboardName
  readonly isMigrationEligible: boolean
  /** Whoever holds it can upgrade it, whether or not that is the viewer. */
  readonly isMigrationUpgradeable: boolean
}

export type ExpiryCta = 'renew' | 'remindMe'

const RENEW_CTA_THRESHOLD_DAYS = 7

const getMergedExpiryDate = (expirySeconds: bigint): Date | null =>
  expirySeconds === 0n ? null : toDateFromSeconds(Number(expirySeconds))

const formatMergedExpiryDate = (
  expiryDate: Date | null,
  expirySeconds: bigint,
): string =>
  expirySeconds === 0n
    ? NON_EXPIRING_DATE_LABEL
    : formatDashboardDate(expiryDate)

const toMergedItem = (
  name: DashboardName,
  eligibleKeys: ReadonlySet<string>,
  upgradeableKeys: ReadonlySet<string>,
): MergedItem => ({
  kind: name.protocol,
  key: name.key,
  sortName: name.name,
  sortExpiry: name.expiryDate,
  sortCreated: name.createdAt,
  name,
  isMigrationEligible:
    name.protocol === 'v1' && eligibleKeys.has(name.key.toLowerCase()),
  isMigrationUpgradeable:
    name.protocol === 'v1' && upgradeableKeys.has(name.key.toLowerCase()),
})

/** Rows for names already in bigname's order. */
export const toMergedItems = (
  names: readonly DashboardName[],
  eligibleKeys: ReadonlySet<string> = new Set(),
  upgradeableKeys: ReadonlySet<string> = new Set(),
): MergedItem[] =>
  names.map((name) => toMergedItem(name, eligibleKeys, upgradeableKeys))

export type MergedRowMetadata = {
  readonly label: string
  readonly expiryDate: Date | null
  readonly graceEndDate: Date | null
  readonly daysUntilExpiry: number | null
  readonly daysSinceExpiry: number | null
  readonly expiringSoon: boolean
  readonly formattedExpiryDate: string
  readonly formattedGraceEndDate: string | null
  readonly isV1: boolean
  readonly isPrimary: boolean
  readonly isInGrace: boolean
  readonly showProminentRenew: boolean
  readonly expiryCta: ExpiryCta | null
  readonly useDefaultAvatar: boolean
  readonly avatarUrl: string | undefined
  readonly isMigrationEligible: boolean
  readonly isMigrationUpgradeable: boolean
}

export const mergedRowMetadata = (
  item: MergedItem,
  primaryLabel?: string | null,
  avatarOverride?: string,
  now: Date = new Date(),
): MergedRowMetadata => {
  const label = item.sortName
  const expiryDate = getMergedExpiryDate(item.sortExpiry)
  const isV1 = item.kind === 'v1'
  const protocol = item.kind
  const { graceEndsAt } = item.name
  const { isInGrace, graceEndDate, daysSinceExpiry } = getServedExpiryStatus(
    expiryDate,
    graceEndsAt === null ? null : toDateFromSeconds(Number(graceEndsAt)),
    now,
  )
  const { isMigrationEligible, isMigrationUpgradeable } = item
  const daysUntilExpiry = getDaysUntil(expiryDate)
  const expiringSoon = isExpiringSoon(expiryDate, 30, daysUntilExpiry)
  const expiryCta =
    protocol === 'v2' && isInGrace
      ? 'renew'
      : protocol === 'v2' && expiringSoon && daysUntilExpiry !== null
        ? daysUntilExpiry <= RENEW_CTA_THRESHOLD_DAYS
          ? 'renew'
          : 'remindMe'
        : null
  const isPrimary =
    !isV1 &&
    !!primaryLabel &&
    label.toLowerCase() === primaryLabel.toLowerCase()
  const avatarUrl = isV1 || isInGrace ? undefined : avatarOverride

  return {
    label,
    expiryDate,
    graceEndDate,
    daysUntilExpiry,
    daysSinceExpiry,
    expiringSoon,
    formattedExpiryDate: formatMergedExpiryDate(expiryDate, item.sortExpiry),
    formattedGraceEndDate: graceEndDate
      ? formatDashboardDate(graceEndDate)
      : null,
    isV1,
    isPrimary,
    isInGrace,
    showProminentRenew: expiryCta === 'renew',
    expiryCta,
    useDefaultAvatar: isInGrace,
    avatarUrl,
    isMigrationEligible,
    isMigrationUpgradeable,
  }
}

/** A shown expiry as a row labels it; null while a name above is unread. */
export const formatShownExpiry = (shown: ShownExpiry): string | null => {
  if (shown.status === 'unread') return null
  return shown.date ? formatDashboardDate(shown.date) : NON_EXPIRING_DATE_LABEL
}

/** A row's date and how soon it falls, from when it stops resolving; grace and the renew prompt stay on its own expiry, which renewing it moves. */
export const withShownExpiry = (
  metadata: MergedRowMetadata,
  shown: ShownExpiry,
): MergedRowMetadata => {
  const date = shownExpiryDate(shown)
  const daysUntilExpiry = getDaysUntil(date)
  return {
    ...metadata,
    formattedExpiryDate: formatShownExpiry(shown) ?? '',
    daysUntilExpiry,
    expiringSoon: isExpiringSoon(date, 30, daysUntilExpiry),
  }
}
