import { hasDeployedCode } from '@ens-apps/transaction-manager'
import { match } from 'ts-pattern'
import type { Address, Hex } from 'viem'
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

/** A query's outcome; a pending or failed read says nothing either way. */
type QueryRead<T> =
  | { readonly status: 'pending' }
  | { readonly status: 'error' }
  | ({ readonly status: 'success' } & T)

type QueryState<D> = {
  readonly isSuccess: boolean
  readonly isError: boolean
  readonly data: D | undefined
}

const toQueryRead = <D, T>(
  query: QueryState<D>,
  onSuccess: (data: D | undefined) => T,
): QueryRead<T> =>
  match(query)
    .with({ isSuccess: true }, ({ data }) => ({
      status: 'success' as const,
      ...onSuccess(data),
    }))
    .with({ isError: true }, () => ({ status: 'error' as const }))
    .otherwise(() => ({ status: 'pending' as const }))

/** The bytecode read of the resolver a new name will get. */
export type InheritedResolverCodeRead = QueryRead<{
  readonly isDeployed: boolean
}>

export const toInheritedResolverCodeRead = (
  query: QueryState<Hex | null>,
): InheritedResolverCodeRead =>
  toQueryRead(query, (code) => ({ isDeployed: hasDeployedCode(code) }))

/** The indexer read of that resolver's roles; null overview when it is unknown there. */
export type InheritedResolverRolesRead = QueryRead<{
  readonly overview: ResolverOverview | null
}>

export const toInheritedResolverRolesRead = (
  query: QueryState<ResolverOverview | null>,
): InheritedResolverRolesRead =>
  toQueryRead(query, (overview) => ({ overview: overview ?? null }))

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

export type InheritedResolverSummary =
  | { readonly kind: 'loading'; readonly resolver: Address }
  | { readonly kind: 'unavailable'; readonly resolver: Address }
  | { readonly kind: 'new'; readonly resolver: Address }
  | {
      readonly kind: 'existing'
      readonly resolver: Address
      /** Other accounts first, since they are the ones the user may not expect. */
      readonly holders: readonly ResolverPermissionHolder[]
      /** Who besides the wallet can edit the new name, as far as the list shows. */
      readonly exposure: 'others' | 'unconfirmed' | 'only-you' | 'nobody'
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
  wallet: Address,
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
  const you = wallet.toLowerCase()
  return Array.from(byAccount, ([account, grants]) => ({
    account,
    isYou: account === you,
    grants,
  })).toSorted((a, b) => Number(a.isYou) - Number(b.isYou))
}

type Exposure = Extract<
  InheritedResolverSummary,
  { kind: 'existing' }
>['exposure']

const exposureOf = (
  holders: readonly ResolverPermissionHolder[],
  isComplete: boolean,
): Exposure => {
  if (holders.some(({ isYou }) => !isYou)) return 'others'
  // A partial list cannot prove that nobody else holds a role.
  if (!isComplete) return 'unconfirmed'
  return holders.length === 0 ? 'nobody' : 'only-you'
}

/**
 * What a new name inherits from the resolver it will get: who holds which
 * permissions on it, or why that is not known yet.
 */
export const summarizeInheritedResolver = ({
  resolver,
  wallet,
  code,
  roles,
}: {
  readonly resolver: Address
  readonly wallet: Address
  readonly code: InheritedResolverCodeRead
  readonly roles: InheritedResolverRolesRead
}): InheritedResolverSummary => {
  if (code.status === 'pending') return { kind: 'loading', resolver }
  if (code.status === 'error') return { kind: 'unavailable', resolver }
  if (!code.isDeployed) return { kind: 'new', resolver }
  if (roles.status === 'pending') return { kind: 'loading', resolver }
  // A deployed resolver the indexer has not seen still has holders we cannot list.
  if (
    roles.status === 'error' ||
    !roles.overview ||
    roles.overview.rolesStatus === 'unsupported'
  )
    return { kind: 'unavailable', resolver }

  const holders = toHolders(roles.overview, wallet)
  const isComplete = roles.overview.rolesStatus === 'full'
  const exposure = exposureOf(holders, isComplete)
  return { kind: 'existing', resolver, holders, exposure, isComplete }
}
