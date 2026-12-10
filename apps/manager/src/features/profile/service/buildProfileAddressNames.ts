import type { NameSummary } from '@ens-apps/indexer/reads'
import { type NameRole, toNameRoles } from '@/features/dashboard/nameRoles'
import {
  hasEncodedLabelhash,
  isNormalizedName,
} from '@/features/register-v2/utils/name-parser'

export type ProfileAddressNameProtocol = 'v1' | 'v2'
export type ProfileAddressNameRoleCategory = 'owned' | 'managed'

export type ProfileAddressName = {
  readonly key: string
  readonly label: string
  readonly protocol: ProfileAddressNameProtocol
  readonly expiryDate: number | null
  readonly createdAt: number | null
  readonly nameRoles: readonly NameRole[]
  readonly roleCategory: ProfileAddressNameRoleCategory
}

const MS_PER_SECOND = 1000

export const isDisplayableProfileName = (name: string): boolean =>
  !name.includes('.addr.reverse') &&
  isNormalizedName(name) &&
  !hasEncodedLabelhash(name)

const toSeconds = (date: Date | null): number | null =>
  date ? Math.floor(date.getTime() / MS_PER_SECOND) : null

/** A row as the profile lists it, or null for one it hides. */
export const toProfileAddressName = (
  name: NameSummary,
): ProfileAddressName | null => {
  if (!isDisplayableProfileName(name.name) || name.protocol === null)
    return null
  const nameRoles = toNameRoles(name.relations, name.protocol)
  if (nameRoles.length === 0) return null
  return {
    key: name.namehash,
    label: name.name,
    protocol: name.protocol,
    expiryDate: toSeconds(name.expiresAt),
    createdAt: toSeconds(name.createdAt),
    nameRoles,
    roleCategory: nameRoles.includes('owner') ? 'owned' : 'managed',
  }
}
