import type { Role } from '@ensdomains/ensjs/utils/v2'
import type { RootRoleHolder } from '@/features/roles/hooks/useRegistryRootRoleHolders'

/** Root roles that keep a registry from being emancipated (`UNEMANCIPATED_ROLE_BITMAP`). */
export const EMANCIPATION_BLOCKING_ROLES: readonly Role[] = [
  'ROLE_SET_SUBREGISTRY',
  'ROLE_SET_SUBREGISTRY_ADMIN',
  'ROLE_SET_RESOLVER',
  'ROLE_SET_RESOLVER_ADMIN',
  'ROLE_UNREGISTER',
  'ROLE_UNREGISTER_ADMIN',
  'ROLE_CAN_TRANSFER_ADMIN',
]

/** Whether holding `role` at the registry root keeps it from being emancipated. */
export const isEmancipationBlockingRole = (role: string): boolean =>
  EMANCIPATION_BLOCKING_ROLES.some((blocking) => blocking === role)

/** Whether the indexed root holders show any blocking role, so the roles table has one to mark. */
export const hasListedBlocker = (
  holders: readonly RootRoleHolder[] | undefined,
): boolean =>
  (holders ?? []).some(({ roles }) => roles.some(isEmancipationBlockingRole))

export type RegistryEmancipation =
  | 'unknown'
  | 'unreadable'
  | 'emancipated'
  | 'not-emancipated'

/** Whether a registry is emancipated, from the chain's answers. */
export const getRegistryEmancipation = ({
  isPendingUpgrade,
  isEmancipated,
  isEmancipationUnreadable = false,
}: {
  /** Undefined while unknown. */
  readonly isPendingUpgrade: boolean | undefined
  /** On-chain `isEmancipated()`; undefined while unknown. */
  readonly isEmancipated: boolean | undefined
  /** Whether the `isEmancipated()` read failed with no earlier answer. */
  readonly isEmancipationUnreadable?: boolean
}): RegistryEmancipation => {
  // A registry pending an upgrade is never called emancipated (WEB-2084).
  if (isPendingUpgrade !== false) return 'unknown'
  if (isEmancipated === undefined)
    return isEmancipationUnreadable ? 'unreadable' : 'unknown'
  return isEmancipated ? 'emancipated' : 'not-emancipated'
}
