import { hasDeployedCode } from '@ens-apps/transaction-manager'
import { match } from 'ts-pattern'
import type { Address, Hex } from 'viem'
import {
  type ResolverHoldersExposure,
  type ResolverPermissionHolder,
  summarizeResolverHolders,
} from '@/features/resolver/helpers/resolverPermissionHolders'
import type { ResolverOverview } from '@/features/resolver/hooks/useResolverOverview'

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
      readonly exposure: ResolverHoldersExposure
      readonly isComplete: boolean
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
      .with({ status: 'success' }, ({ overview }) =>
        match(summarizeResolverHolders(overview, wallet))
          .returnType<InheritedResolverSummary>()
          .with({ kind: 'unavailable' }, () => unavailable)
          .with({ kind: 'listed' }, ({ holders, exposure, isComplete }) => ({
            kind: 'existing',
            resolver,
            holders,
            exposure,
            isComplete,
          }))
          .exhaustive(),
      )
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
