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
  readonly status: 'pending' | 'error' | 'success'
  readonly data: D | undefined
}

const toQueryRead = <D, T>(
  query: QueryState<D>,
  onSuccess: (data: D | undefined) => T,
): QueryRead<T> =>
  query.status === 'success'
    ? { status: 'success', ...onSuccess(query.data) }
    : { status: query.status }

/** The bytecode read of the resolver a new name will get. */
export type InheritedResolverCodeRead = QueryRead<{
  readonly isDeployed: boolean
}>

export const toInheritedResolverCodeRead = (
  query: QueryState<Hex | null>,
): InheritedResolverCodeRead =>
  toQueryRead(query, (code) => ({ isDeployed: hasDeployedCode(code) }))

/** The indexer read of that resolver's roles; null overview when it is unknown there. */
type InheritedResolverRolesRead = QueryRead<{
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
  /** Undefined for a visitor with no wallet: nobody is marked as "you". */
  readonly wallet: Address | undefined
  readonly code: InheritedResolverCodeRead
  readonly roles: InheritedResolverRolesRead
}): InheritedResolverSummary => {
  const loading = { kind: 'loading', resolver } as const
  const unavailable = { kind: 'unavailable', resolver } as const

  const fromRoles = (): InheritedResolverSummary =>
    match(roles)
      .returnType<InheritedResolverSummary>()
      .with({ status: 'pending' }, () => loading)
      .with({ status: 'error' }, () => unavailable)
      .with({ status: 'success' }, ({ overview }) => {
        // A deployed resolver the indexer has not seen still has holders we cannot list.
        if (!overview || overview.rolesStatus === 'unsupported')
          return unavailable
        const holders = toHolders(overview, wallet)
        const isComplete = overview.rolesStatus === 'full'
        const exposure = exposureOf(holders, isComplete)
        return { kind: 'existing', resolver, holders, exposure, isComplete }
      })
      .exhaustive()

  return match(code)
    .returnType<InheritedResolverSummary>()
    .with({ status: 'pending' }, () => loading)
    .with({ status: 'error' }, () => unavailable)
    .with({ status: 'success', isDeployed: false }, () => ({
      kind: 'new',
      resolver,
    }))
    .with({ status: 'success', isDeployed: true }, fromRoles)
    .exhaustive()
}
