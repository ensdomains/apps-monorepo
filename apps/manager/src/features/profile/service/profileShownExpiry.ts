import type { ProfileProtocol } from './profileOwner'

// Mirrors Explorer's ethAncestorsOf and getResolvingExpiry (apps/portal/src/utils/names/addressNames.ts) so both apps show one date.

/** Whether `name` is below a `.eth` 2LD. */
export const isEthSubname = (name: string): boolean => {
  const labels = name.split('.')
  return labels.length > 2 && labels.at(-1) === 'eth'
}

/** The names above a `.eth` subname it stops resolving with, nearest first: all of them for ENSv2, the 2LD for an undated ENSv1 one. */
export const getProfileExpiryAncestors = ({
  name,
  protocol,
  expiryDate,
}: {
  readonly name: string
  readonly protocol: ProfileProtocol | undefined
  readonly expiryDate: Date | null
}): readonly string[] => {
  if (!isEthSubname(name)) return []
  const labels = name.split('.')
  // An ENSv1 subname keeps resolving past its parent's lease.
  if (protocol === 'v1') return expiryDate ? [] : [labels.slice(-2).join('.')]
  return labels
    .slice(1, -1)
    .map((_, index) => labels.slice(index + 1).join('.'))
}

/** When a name stops resolving, once the names above it are read; a null `date` never expires. */
export type ShownExpiry =
  | { readonly status: 'unread' }
  | { readonly status: 'read'; readonly date: Date | null }

/** The date to show, or null while unread or for a name that never expires. */
export const shownExpiryDate = (shown: ShownExpiry): Date | null =>
  shown.status === 'read' ? shown.date : null

/** The earliest of a name's own expiry and those of `ancestors`, looked up in `expiryOf`; unread while one of them is missing from it. */
export const getProfileShownExpiry = (
  expiryDate: Date | null,
  ancestors: readonly string[],
  expiryOf: ReadonlyMap<string, Date | null>,
): ShownExpiry => {
  if (!ancestors.every((name) => expiryOf.has(name)))
    return { status: 'unread' }
  const dates = [
    expiryDate,
    ...ancestors.map((name) => expiryOf.get(name) ?? null),
  ]
  return {
    status: 'read',
    date: dates.reduce<Date | null>(
      (first, date) => (!date || (first && first <= date) ? first : date),
      null,
    ),
  }
}

/** A listed name, as far as when it stops resolving goes. */
export type ExpiryRow = {
  readonly name: string
  readonly protocol: ProfileProtocol | undefined
  readonly expiryDate: Date | null
}

/** When a listed name stops resolving, or null for one with no names above it, which keeps its own expiry. */
export const getRowShownExpiry = (
  row: ExpiryRow,
  expiryOf: ReadonlyMap<string, Date | null>,
): ShownExpiry | null => {
  const ancestors = getProfileExpiryAncestors(row)
  return ancestors.length > 0
    ? getProfileShownExpiry(row.expiryDate, ancestors, expiryOf)
    : null
}
