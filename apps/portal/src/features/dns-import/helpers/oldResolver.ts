import type { NameHistoryRow } from '@ens-apps/indexer/bigname'
import { type Address, isAddressEqual } from 'viem'

/** What the DNS owner wants to do with a v1 resolver that is not ENS's own. */
export type OldResolverChoice = 'keep' | 'replace'

/**
 * Who owned the name in v1 when its present resolver was set, from its history,
 * newest event first. Null when the history does not show it.
 */
export const getResolverSetter = (
  rows: readonly NameHistoryRow[],
  resolver: Address,
): Address | null => {
  const setAt = rows.findIndex(
    (row) =>
      row.type === 'resolver' &&
      !!row.data?.resolver &&
      isAddressEqual(row.data.resolver.address, resolver),
  )
  if (setAt === -1) return null
  const [owner] = rows
    .slice(setAt + 1)
    .flatMap((row) =>
      row.type === 'authority' && row.data?.owner ? [row.data.owner] : [],
    )
  return owner ?? null
}

const keptKey = (name: string, resolver: Address) =>
  `dns-kept-resolver:${name}:${resolver.toLowerCase()}`

// Storage can be blocked. The question then shows again on the next visit.
export const isResolverKept = (name: string, resolver: Address): boolean => {
  try {
    return localStorage.getItem(keptKey(name, resolver)) !== null
  } catch {
    return false
  }
}

export const keepResolver = (name: string, resolver: Address): void => {
  try {
    localStorage.setItem(keptKey(name, resolver), '1')
  } catch {}
}
