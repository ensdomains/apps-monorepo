import type { QueryKey } from '@tanstack/react-query'
import { getSubnamesQueryKey } from '@/features/profile/hooks/useSubnames'
import { getParentName, is2LD } from '@/utils/ens/tldHelpers'
import type { TransferSubject } from '../types'

/** The subnames lists that show this name's owner; null when none does. */
export const getTransferredSubnamesKey = (
  name: string,
  subjectKind: TransferSubject['kind'],
): QueryKey | null => {
  // A 2LD's parent is `eth`, which has no listing here.
  const parentName = is2LD(name) ? null : getParentName(name)
  if (!parentName) return null
  // A shared ENSv2 registry lists the name under every parent linked to it.
  if (subjectKind === 'v2') return [getSubnamesQueryKey.key]
  return getSubnamesQueryKey({ name: parentName, protocolVersion: 'ENSv1' })
}
