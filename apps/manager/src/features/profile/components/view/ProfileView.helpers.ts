import { isEvmCoinType } from '@ensdomains/address-encoder/utils'
import { match } from 'ts-pattern'
import { mainnet } from 'viem/chains'
import {
  getAddressPresentation,
  getRecordDef,
  getRecordDisplayValue,
  getRecordHref,
} from '@/features/profile/data/records'
import type {
  AddressRecordValue,
  LinkItem,
  ProfileRecords,
  TextRecordValue,
} from '@/features/profile/types'
import { MAX_PROFILE_LINKS } from '@/features/profile/utils/linkLimits'
import { safeHttpHref } from '@/features/profile/utils/safeUrl'
import { getPrimarySocialContactKeys } from '../dialogs/edit-profile/tabs/contact/records'

const ETH_COIN_TYPE = 60
const EVM_ADDRESS = /^0x[0-9a-f]{40}$/i
const DOMAIN_LIKE_URL = /^[\w.-]+\.[a-z]{2,}(?:[/#?].*)?$/i
const PROFILE_HEADER_ONLY_RECORD_KEYS: ReadonlySet<string> = new Set([
  'location',
  'timezone',
])
// Short sentence case, matching the profile metadata frame ("Oct 23, 2026").
const PROFILE_DETAIL_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

export type ProfileContactItem = {
  readonly key: string
  readonly label: string
  readonly displayPrefix?: string
  readonly displayValue: string
  readonly href?: string
  readonly icon?: NonNullable<ReturnType<typeof getRecordDef>>['icon']
}

export type SafeProfileLink = LinkItem & {
  readonly href: string
  readonly displayHost: string
}

export type ProfileAddressItem = AddressRecordValue & {
  readonly label: string
  readonly notation: string
  readonly icon?: ReturnType<typeof getAddressPresentation>['icon']
}

type IndexedProfileAddressItem = ProfileAddressItem & {
  readonly sourceIndex: number
}

const CHAIN_SPECIFIC_ADDRESS_EDGE_LENGTH = 5

export const formatProfileAddress = (value: string): string => {
  const trimmed = value.trim()
  const prefix = trimmed.startsWith('0x') ? '0x' : ''
  const body = trimmed.slice(prefix.length)

  if (body.length <= CHAIN_SPECIFIC_ADDRESS_EDGE_LENGTH * 2) return trimmed

  return `${prefix}${body.slice(0, CHAIN_SPECIFIC_ADDRESS_EDGE_LENGTH)}…${body.slice(-CHAIN_SPECIFIC_ADDRESS_EDGE_LENGTH)}`
}

/**
 * The profile page is server-rendered, and the server can't know the viewer's
 * timezone — so dates are formatted in UTC during SSR/first paint (deterministic,
 * no hydration mismatch) and re-rendered in the viewer's local timezone once
 * hydrated. Callers pass `timeZone: 'local'` after `useHydrated()` flips true.
 * Local is the app-wide convention (dashboard, registration, and renewal all use
 * it); UTC here is only the SSR default.
 *
 * One format at every width: "Oct 23, 2026".
 */
export const formatProfileDetailDate = (
  date: Date | null | undefined,
  timeZone: 'utc' | 'local' = 'utc',
) => {
  if (!date || Number.isNaN(date.getTime())) return undefined

  const [monthIndex, dayOfMonth, fullYear] =
    timeZone === 'local'
      ? [date.getMonth(), date.getDate(), date.getFullYear()]
      : [date.getUTCMonth(), date.getUTCDate(), date.getUTCFullYear()]
  const month = PROFILE_DETAIL_MONTHS[monthIndex]
  if (!month) return undefined

  return `${month} ${dayOfMonth}, ${fullYear}`
}

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

const daysInUtcMonth = (year: number, monthIndex: number) =>
  new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()

/** Adds calendar months, keeping the day inside shorter months (Jan 31 + 1 → Feb 28). */
const addUtcMonths = (date: Date, months: number) => {
  const year = date.getUTCFullYear()
  const monthIndex = date.getUTCMonth() + months
  const day = Math.min(date.getUTCDate(), daysInUtcMonth(year, monthIndex))
  return new Date(
    Date.UTC(
      year,
      monthIndex,
      day,
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  )
}

const fullMonthsBetween = (from: Date, to: Date) => {
  const months =
    (to.getUTCFullYear() - from.getUTCFullYear()) * 12 +
    (to.getUTCMonth() - from.getUTCMonth())
  return addUtcMonths(from, months) > to ? months - 1 : months
}

/**
 * Time until (or since) `date` in its largest whole unit, e.g. "in 2 years" or
 * "2 months ago". Rounds down so it never promises more time than is left.
 */
export const formatProfileTimeLeft = (
  date: Date | null | undefined,
  now: Date,
  locale = 'en',
) => {
  if (!date || Number.isNaN(date.getTime())) return undefined

  const sign = date >= now ? 1 : -1
  const [from, to] = sign > 0 ? [now, date] : [date, now]
  const months = fullMonthsBetween(from, to)
  const elapsedMs = to.getTime() - from.getTime()
  const [value, unit] = match({ months, elapsedMs })
    .returnType<readonly [number, Intl.RelativeTimeFormatUnit]>()
    .when(
      () => months >= 12,
      () => [Math.floor(months / 12), 'year'],
    )
    .when(
      () => months >= 1,
      () => [months, 'month'],
    )
    .when(
      () => elapsedMs >= DAY_MS,
      () => [Math.floor(elapsedMs / DAY_MS), 'day'],
    )
    .when(
      () => elapsedMs >= HOUR_MS,
      () => [Math.floor(elapsedMs / HOUR_MS), 'hour'],
    )
    .otherwise(() => [Math.floor(elapsedMs / 60_000), 'minute'])

  return new Intl.RelativeTimeFormat(locale, { numeric: 'always' }).format(
    sign * value,
    unit,
  )
}

const toSafeHttpHref = (value: string): string | undefined => {
  const strictHref = safeHttpHref(value)
  if (strictHref) return strictHref

  const trimmed = value.trim()
  if (!DOMAIN_LIKE_URL.test(trimmed)) return undefined

  return safeHttpHref(`https://${trimmed}`)
}

export const getSafeProfileHref = toSafeHttpHref

/** The name's site on eth.limo, which shows its own error page for a content hash it can't serve. */
export const getContentHashHref = ({
  name,
  chainId,
}: {
  readonly name: string
  readonly chainId: number
}): string | undefined => {
  // eth.limo serves mainnet .eth names; any other name would point at a different site.
  if (chainId !== mainnet.id || !name.endsWith('.eth')) return undefined
  const href = safeHttpHref(`https://${name}.limo`)
  if (!href) return undefined
  const { hostname, pathname, search, hash } = new URL(href)
  return hostname.endsWith('.eth.limo') && pathname === '/' && !search && !hash
    ? href
    : undefined
}

export const getDisplayHost = (href: string): string => {
  try {
    return new URL(href).hostname.replace(/^www\./, '')
  } catch {
    return href
  }
}

export const getSafeProfileLinks = (
  records: ProfileRecords,
): SafeProfileLink[] =>
  records.links.slice(0, MAX_PROFILE_LINKS).flatMap((link) => {
    const href = toSafeHttpHref(link.url)
    return href ? [{ ...link, href, displayHost: getDisplayHost(href) }] : []
  })

const getRecordByKey = (
  records: readonly TextRecordValue[],
  key: string,
): TextRecordValue | undefined =>
  records.find((record) => record.key === key && record.value.trim() !== '')

const toContactItem = (
  record: TextRecordValue,
): ProfileContactItem | undefined => {
  if (PROFILE_HEADER_ONLY_RECORD_KEYS.has(record.key)) return undefined

  const recordDef = getRecordDef(record.key)
  const displayValue = getRecordDisplayValue(recordDef, record.value)

  if (!displayValue.trim()) return undefined

  const href = getRecordHref(recordDef, displayValue)

  return {
    key: record.key,
    label: recordDef?.name ?? record.key,
    displayPrefix: recordDef?.displayPrefix,
    displayValue,
    href,
    icon: recordDef?.icon,
  }
}

export const getContactItems = (
  records: ProfileRecords,
): ProfileContactItem[] =>
  records.contact.flatMap((record) => {
    const item = toContactItem(record)
    return item ? [item] : []
  })

export const getFeaturedSocialItems = (
  records: ProfileRecords,
): ProfileContactItem[] =>
  getPrimarySocialContactKeys(records.base).flatMap((key) => {
    const record = getRecordByKey(records.social, key)
    if (!record) return []

    const item = toContactItem(record)
    return item ? [item] : []
  })

export const getSecondarySocialRecords = (
  records: ProfileRecords,
): TextRecordValue[] => {
  const primaryContactKeys = new Set<string>(
    getPrimarySocialContactKeys(records.base),
  )

  return records.social.filter(
    (record) =>
      record.value.trim() !== '' && !primaryContactKeys.has(record.key),
  )
}

// A row still missing its key or value while being edited is not a record yet.
export const getOtherRecords = (records: ProfileRecords): TextRecordValue[] =>
  records.unknown.filter(
    ({ key, value }) => key.trim() !== '' && value.trim() !== '',
  )

const toAddressItem = (
  address: AddressRecordValue,
  sourceIndex: number,
): IndexedProfileAddressItem | undefined => {
  const value = address.value.trim()
  if (!value) return undefined

  return {
    ...address,
    ...getAddressPresentation(address.coinType),
    value,
    sourceIndex,
  }
}

const omitSourceIndex = ({
  sourceIndex: _sourceIndex,
  ...address
}: IndexedProfileAddressItem): ProfileAddressItem => address

const getAddressItems = (
  records: ProfileRecords,
): IndexedProfileAddressItem[] =>
  records.addresses.flatMap((address, index) => {
    const item = toAddressItem(address, index)
    return item ? [item] : []
  })

const getMainAddressCandidate = (
  records: ProfileRecords,
): IndexedProfileAddressItem | undefined => {
  const addresses = getAddressItems(records)
  return (
    addresses.find((address) => address.coinType === ETH_COIN_TYPE) ??
    addresses[0]
  )
}

export const getMainReceivingAddress = (
  records: ProfileRecords,
): ProfileAddressItem | undefined => {
  const address = getMainAddressCandidate(records)
  return address ? omitSourceIndex(address) : undefined
}

const sharesReceivingAddress = (
  address: ProfileAddressItem,
  mainAddress: ProfileAddressItem,
): boolean => {
  const isEvmAddress = (item: ProfileAddressItem): boolean =>
    (item.coinType === ETH_COIN_TYPE || isEvmCoinType(item.coinType)) &&
    EVM_ADDRESS.test(item.value)

  if (isEvmAddress(address) && isEvmAddress(mainAddress)) {
    return address.value.toLowerCase() === mainAddress.value.toLowerCase()
  }

  // Other coin types have independent address formats, including case-sensitive
  // Base58. Keep their icons and copy values attached to their own records.
  return (
    address.coinType === mainAddress.coinType &&
    address.value === mainAddress.value
  )
}

/**
 * Show the main record's icon and compatible EVM records sharing its address.
 */
export const getReceivingAddressChains = (
  records: ProfileRecords,
): ProfileAddressItem[] => {
  const mainAddress = getMainAddressCandidate(records)
  if (!mainAddress) return []

  return getAddressItems(records)
    .filter((address) => sharesReceivingAddress(address, mainAddress))
    .map(omitSourceIndex)
}

/**
 * Keep records outside the main address's compatible group on their own cards.
 */
export const getChainSpecificAddresses = (
  records: ProfileRecords,
): ProfileAddressItem[] => {
  const mainAddress = getMainAddressCandidate(records)

  return getAddressItems(records)
    .filter(
      (address) =>
        !mainAddress || !sharesReceivingAddress(address, mainAddress),
    )
    .map(omitSourceIndex)
}

/** The parent a subname shows under its details; a second-level name's TLD isn't one. */
export const getProfileParentName = (name: string): string | null => {
  const labels = name.split('.')
  return labels.length > 2 ? labels.slice(1).join('.') : null
}
