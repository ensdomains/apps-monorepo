import type { RegistryRole } from '@ens-apps/indexer/bigname'
import type {
  DecodeRoleCountsReturnType,
  Role,
  registryRoles,
} from '@ensdomains/ensjs/utils/v2'
import type { Address } from 'viem'
import type { RootRoleHolder } from '@/features/roles/hooks/useRegistryRootRoleHolders'
import { registryRootPermissions } from '@/lib/roles/permissions'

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

export type EmancipationBlocker = {
  readonly account: Address
  /** The role switches still on, e.g. `Unregister: Admin, User`. */
  readonly switches: readonly string[]
}

export type RegistryEmancipation =
  | { readonly status: 'unknown' }
  | { readonly status: 'unreadable' }
  | { readonly status: 'emancipated' }
  | {
      readonly status: 'not-emancipated'
      readonly blockers: readonly EmancipationBlocker[]
      /** Blocking roles nobody can turn off, as on-chain nobody holds their Admin. */
      readonly stuckRoles: readonly string[]
    }

const isBlockingRole = (role: RegistryRole): role is Role =>
  EMANCIPATION_BLOCKING_ROLES.some((blocking) => blocking === role)

const toSwitches = (roles: readonly Role[]): readonly string[] =>
  registryRootPermissions.flatMap(({ key, adminKey, title }) => {
    const boxes = [
      roles.includes(adminKey) ? 'Admin' : null,
      key && roles.includes(key) ? 'User' : null,
    ].filter((box) => box !== null)
    return boxes.length > 0 ? [`${title}: ${boxes.join(', ')}`] : []
  })

type RootRoleCounts = Readonly<DecodeRoleCountsReturnType<typeof registryRoles>>

const toStuckRoles = (counts: RootRoleCounts | undefined): readonly string[] =>
  counts === undefined
    ? []
    : registryRootPermissions.flatMap(({ key, adminKey, title }) =>
        key && isBlockingRole(key) && counts[key] > 0 && counts[adminKey] === 0
          ? [title]
          : [],
      )

/** Whether a registry is emancipated, and which accounts' roles stop it if not. */
export const getRegistryEmancipation = ({
  isPendingUpgrade,
  isEmancipated,
  isEmancipationUnreadable = false,
  holders,
  rootRoleCounts,
}: {
  /** Undefined while unknown. */
  readonly isPendingUpgrade: boolean | undefined
  /** On-chain `isEmancipated()`; undefined while unknown. */
  readonly isEmancipated: boolean | undefined
  /** Whether the `isEmancipated()` read failed with no earlier answer. */
  readonly isEmancipationUnreadable?: boolean
  /** Root role holders from the indexer, which can lag the chain. */
  readonly holders: readonly RootRoleHolder[] | undefined
  /** On-chain holder count per root role; undefined while unknown, which flags nothing as stuck. */
  readonly rootRoleCounts?: RootRoleCounts
}): RegistryEmancipation => {
  // A registry pending an upgrade is never called emancipated (WEB-2084).
  if (isPendingUpgrade !== false) return { status: 'unknown' }
  if (isEmancipated === undefined)
    return { status: isEmancipationUnreadable ? 'unreadable' : 'unknown' }
  if (isEmancipated) return { status: 'emancipated' }
  return {
    status: 'not-emancipated',
    blockers: (holders ?? [])
      .map(({ account, roles }) => ({
        account,
        // A role the chain counts no holder of is indexing lag, so it has no switch left.
        switches: toSwitches(
          roles
            .filter(isBlockingRole)
            .filter((role) => rootRoleCounts?.[role] !== 0),
        ),
      }))
      .filter(({ switches }) => switches.length > 0),
    stuckRoles: toStuckRoles(rootRoleCounts),
  }
}
