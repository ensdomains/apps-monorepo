import { match } from 'ts-pattern'
import type { Address } from 'viem'
import type { ResolverOverview } from '@/features/resolver/hooks/useResolverOverview'
import { formatRoleLabel } from '@/lib/roles/formatRoleLabel'
import { isAdminRole } from '@/lib/roles/permissions'
import {
  buildResourceLabels,
  groupRolesByAccount,
  type ResolverRole,
  resolverAdminRoleOf,
  resolverPermissions,
} from '@/lib/roles/resolverRoles'

type ResolverPermissionGrant = {
  /** The granted resource; two scopes can share a label, never an id. */
  readonly id: string
  /** "All names" for a resolver-wide grant, else the narrower scope. */
  readonly scope: string
  readonly permissions: readonly string[]
}

export type ResolverPermissionHolder = {
  readonly account: string
  readonly isYou: boolean
  readonly grants: readonly ResolverPermissionGrant[]
}

/** Who besides the wallet holds a role, as far as the list shows. */
export type ResolverHoldersExposure =
  | 'others'
  | 'unconfirmed'
  | 'only-you'
  | 'nobody'

export type ResolverHoldersSummary =
  | { readonly kind: 'unavailable' }
  | {
      readonly kind: 'listed'
      /** Other accounts first, since they are the ones the user may not expect. */
      readonly holders: readonly ResolverPermissionHolder[]
      readonly exposure: ResolverHoldersExposure
      readonly isComplete: boolean
    }

/** The resolver roles page's title for the permission, marked when it is the admin role. */
const permissionTitle = (role: ResolverRole): string => {
  const title =
    resolverPermissions.find(
      ({ key }) => resolverAdminRoleOf(key) === resolverAdminRoleOf(role),
    )?.title ?? formatRoleLabel(role)
  return isAdminRole(role) ? `${title} (admin)` : title
}

const toHolders = (
  overview: ResolverOverview,
  wallet: Address | undefined,
): ResolverPermissionHolder[] => {
  const byAccount = new Map<string, ResolverPermissionGrant[]>()
  const labels = buildResourceLabels(overview.namedResources)
  for (const group of groupRolesByAccount(overview.roles, labels)) {
    const permissions = [...new Set(group.decodedRoles.map(permissionTitle))]
    if (permissions.length === 0) continue
    const grants = byAccount.get(group.account) ?? []
    byAccount.set(group.account, [
      ...grants,
      { id: group.resource, scope: group.resourceLabel, permissions },
    ])
  }
  const you = wallet?.toLowerCase()
  return Array.from(byAccount, ([account, grants]) => ({
    account,
    isYou: account === you,
    grants,
  })).toSorted((a, b) => Number(a.isYou) - Number(b.isYou))
}

const exposureOf = (
  holders: readonly ResolverPermissionHolder[],
  isComplete: boolean,
): ResolverHoldersExposure =>
  match({
    hasOthers: holders.some(({ isYou }) => !isYou),
    isComplete,
    isEmpty: holders.length === 0,
  })
    .returnType<ResolverHoldersExposure>()
    .with({ hasOthers: true }, () => 'others')
    // A partial list cannot prove that nobody else holds a role.
    .with({ isComplete: false }, () => 'unconfirmed')
    .with({ isEmpty: true }, () => 'nobody')
    .otherwise(() => 'only-you')

/**
 * Who holds which permissions on a resolver. Unavailable when the indexer does
 * not know the resolver or cannot list its roles: its holders exist, unlisted.
 */
export const summarizeResolverHolders = (
  overview: ResolverOverview | null,
  /** Undefined for a visitor with no wallet: nobody is marked as "you". */
  wallet: Address | undefined,
): ResolverHoldersSummary => {
  if (!overview || overview.rolesStatus === 'unsupported')
    return { kind: 'unavailable' }
  const holders = toHolders(overview, wallet)
  const isComplete = overview.rolesStatus === 'full'
  return {
    kind: 'listed',
    holders,
    exposure: exposureOf(holders, isComplete),
    isComplete,
  }
}
