import {
  type ExpiryRow,
  getProfileExpiryAncestors,
  getRowShownExpiry,
  type ShownExpiry,
} from '@/features/profile/service/profileShownExpiry'
import { useAncestorExpiries } from './useAncestorExpiries'

/** For each listed name, when it stops resolving, or null for one with no names above it; each name above is read once. */
export const useRowShownExpiries = (
  rows: readonly ExpiryRow[],
): readonly (ShownExpiry | null)[] => {
  const ancestors = [...new Set(rows.flatMap(getProfileExpiryAncestors))]
  const { expiryOf } = useAncestorExpiries(ancestors)
  return rows.map((row) => getRowShownExpiry(row, expiryOf))
}
