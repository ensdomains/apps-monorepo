import type { ProfileProtocol } from '@/features/profile/service/profileOwner'
import {
  getProfileExpiryAncestors,
  getProfileShownExpiry,
  type ShownExpiry,
} from '@/features/profile/service/profileShownExpiry'
import { useAncestorExpiries } from './useAncestorExpiries'

/** When a name stops resolving: its own expiry, or the first name above it to expire; unread until those are read, and loading while they are first read. */
export const useProfileShownExpiry = ({
  name,
  protocol,
  expiryDate,
  isExpiryRead,
}: {
  readonly name: string
  readonly protocol: ProfileProtocol | undefined
  readonly expiryDate: Date | null
  /** Whether the name's own expiry has been read; an undated ENSv1 subname needs it to know which names to read. */
  readonly isExpiryRead: boolean
}): { readonly shownExpiry: ShownExpiry; readonly isLoading: boolean } => {
  const ancestors = isExpiryRead
    ? getProfileExpiryAncestors({ name, protocol, expiryDate })
    : []
  const { expiryOf, isLoading } = useAncestorExpiries(ancestors)
  return {
    shownExpiry: isExpiryRead
      ? getProfileShownExpiry(expiryDate, ancestors, expiryOf)
      : { status: 'unread' },
    isLoading,
  }
}
