import { match } from 'ts-pattern'
import { maxUint64 } from 'viem'
import { mainnet } from 'viem/chains'
import {
  holdsRolesOn,
  type ResourceRoles,
} from '@/features/registry/hooks/useResourceRoles'
import {
  type ExtensionSpan,
  getExtensionTargetDate,
} from '@/features/renew/utils/extensionDurationPicker'
import { SECONDS_PER_DAY } from '@/lib/constants/duration'
import type { ResourceId } from '@/lib/resource/resourceId'
import { unixSecondsToPlainDateUtc } from '@/utils/temporal'

/** A new ENSv2 subname's expiry: none of its own, or a span from today. */
export type SubnameExpiry =
  | { readonly type: 'none' }
  | { readonly type: 'span'; readonly span: ExtensionSpan }

export const DEFAULT_SUBNAME_EXPIRY: SubnameExpiry = { type: 'none' }

/** Calendar days from `from` to the span's day, at least one; not renewal's contract years, so the picked day is kept. */
const getSpanDays = (from: Temporal.PlainDate, span: ExtensionSpan): number =>
  Math.max(
    from.until(getExtensionTargetDate(from, span), { largestUnit: 'day' }).days,
    1,
  )

/** The registry `expiry` to register with, counted from the picker's `today`; `max(uint64)` never expires. */
export const getSubnameExpirySeconds = (
  expiry: SubnameExpiry,
  today: Temporal.PlainDate,
): bigint =>
  match(expiry)
    .with({ type: 'none' }, () => maxUint64)
    .with({ type: 'span' }, ({ span }) => {
      // Midday UTC is the picked day in the lists (UTC) and in nearly every viewer's zone.
      const { epochMilliseconds } = today
        .add({ days: getSpanDays(today, span) })
        .toZonedDateTime({ timeZone: 'UTC', plainTime: { hour: 12 } })
      return BigInt(epochMilliseconds / 1000)
    })
    .exhaustive()

/** Whether a subname's expiry can be moved later: `renew` never shortens one, so a subname with none of its own, or one already lapsed, can't. */
export const canExtendExpiry = (
  expiryDate: Date | null | undefined,
  nowMs: number,
): expiryDate is Date => !!expiryDate && expiryDate.getTime() > nowMs

/** The registry expiry a picked span moves `expiryDate` to, counted in calendar days from its UTC day, the day the dialog shows. */
export const getExtendedExpirySeconds = (
  expiryDate: Date,
  span: ExtensionSpan,
): bigint => {
  const expirySeconds = Math.floor(expiryDate.getTime() / 1000)
  const days = getSpanDays(unixSecondsToPlainDateUtc(expirySeconds), span)
  return BigInt(expirySeconds) + BigInt(days * SECONDS_PER_DAY)
}

/** The first name above a subname to expire, and when. */
type ExpiresWith = { readonly name: string; readonly date: Date }

/** The name above that a new registry `expires` passes on its UTC day, the day the lists show; the subname still stops resolving with it. */
export const getPassedExpiresWith = (
  expires: bigint,
  expiresWith: ExpiresWith | null | undefined,
): ExpiresWith | undefined => {
  if (!expiresWith) return undefined
  const newDay = unixSecondsToPlainDateUtc(Number(expires))
  const parentDay = unixSecondsToPlainDateUtc(
    Math.floor(expiresWith.date.getTime() / 1000),
  )
  return Temporal.PlainDate.compare(newDay, parentDay) > 0
    ? expiresWith
    : undefined
}

/** Where the registry's `renew` looks for ROLE_RENEW: also on the subname itself, or on the registry root only. */
export type RenewRoleScope = 'resource' | 'root'

/** Mainnet's PermissionedRegistry also honours a grant on the subname; contracts-v2 #505 (Sepolia) checks the root only. */
export const renewRoleScopeFor = (chainId: number): RenewRoleScope =>
  chainId === mainnet.id ? 'resource' : 'root'

/** Whether the account can move a subname's expiry later: it has an id and an unlapsed expiry of its own, and the account holds ROLE_RENEW on the registry or, where `renew` honours it, on the subname. */
export const canChangeSubnameExpiration = ({
  resourceId,
  expiryDate,
  nowMs,
  hasRootRenewRole,
  perRowRenewRoles,
  renewRoleScope,
}: {
  readonly resourceId: ResourceId | null
  readonly expiryDate: Date | null | undefined
  readonly nowMs: number
  readonly hasRootRenewRole: boolean | undefined
  readonly perRowRenewRoles: ResourceRoles | undefined
  readonly renewRoleScope: RenewRoleScope
}): boolean =>
  resourceId !== null &&
  canExtendExpiry(expiryDate, nowMs) &&
  (hasRootRenewRole === true ||
    (renewRoleScope === 'resource' &&
      holdsRolesOn(perRowRenewRoles, resourceId)))

/** Why a subname's expiration can't be changed: with none of its own it lasts as long as `expiresWithName`, so that's what to extend. */
export const getChangeExpirationBlockedReason = ({
  expiryDate,
  canRenew,
  expiresWithName,
}: {
  readonly expiryDate: Date | null | undefined
  readonly canRenew: boolean
  readonly expiresWithName: string | undefined
}): string | undefined =>
  canRenew && expiryDate === null && expiresWithName
    ? `This subname has no expiration date of its own. It stays active as long as ${expiresWithName} does. To keep it longer, extend ${expiresWithName}.`
    : undefined

/** What a subname's own expiry offers an account: a change, why it can't change, or nothing. */
type ExpiryChange =
  | { readonly type: 'change'; readonly expiryDate: Date }
  | { readonly type: 'blocked'; readonly reason: string }
  | { readonly type: 'none' }

/** The change a renewer gets for one subname; `expiryDate` is undefined until its own expiry is read. */
export const getExpiryChange = ({
  expiryDate,
  nowMs,
  canRenew,
  expiresWithName,
}: {
  readonly expiryDate: Date | null | undefined
  readonly nowMs: number
  readonly canRenew: boolean
  readonly expiresWithName: string | undefined
}): ExpiryChange => {
  if (canRenew && canExtendExpiry(expiryDate, nowMs))
    return { type: 'change', expiryDate }
  const reason = getChangeExpirationBlockedReason({
    expiryDate,
    canRenew,
    expiresWithName,
  })
  return reason ? { type: 'blocked', reason } : { type: 'none' }
}
