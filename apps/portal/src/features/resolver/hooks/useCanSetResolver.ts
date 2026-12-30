/**
 * Whether the connected wallet can set the resolver on a name, and where that
 * write would go.
 *
 * The two protocol versions keep the resolver pointer in different places and
 * authorise it differently, and only V2 has roles at all:
 * - ENSv2 — the pointer lives on the parent's PermissionedRegistry, keyed by
 *   canonical label id, and `ROLE_SET_RESOLVER` authorises it.
 * - ENSv1 — the pointer lives on the name's legacy registry slot, and whoever
 *   holds that slot authorises it (see {@link canSetV1Resolver}).
 *
 * Asking for the role either way hid the button from every V1 owner: `hasRoles`
 * is a PermissionedRegistry read, and a V1 name reports the legacy registry as
 * its `registryAddress`, which has no such function — so the call reverted, the
 * query errored, and a falsy answer read as "not permitted".
 */

import { type QueryClient, useQuery } from '@tanstack/react-query'
import { type Address, zeroAddress } from 'viem'
import { useConnection } from 'wagmi'
import { getEnsOwnerQueryOptions } from '@/features/profile/hooks/useEnsOwner'
import { getHasRolesQueryOptions } from '@/features/registry/hooks/useHasRoles'
import { getNameRegistriesQueryOptions } from '@/features/registry/hooks/useNameRegistryDiscovery'
import { getNameResourceIdQueryOptions } from '@/features/registry/hooks/useNameResourceId'
import type { ResolverWriteTarget } from '@/features/resolver/helpers/changeResolver'
import type { V1TransferSubject } from '@/features/transfer/types'
import { getV1NameStateQueryOptions } from '@/features/transfer/v1/getV1NameState'
import {
  getV1WrapperAccessQueryOptions,
  type V1WrapperAccess,
} from '@/features/transfer/v1/getV1WrapperAccess'
import { canSetV1Resolver } from '@/features/transfer/v1/rules'
import { type ResourceId, resourceIdForName } from '@/lib/resource/resourceId'

type UseCanSetResolverReturn = {
  readonly refetchPermission: (client: QueryClient) => Promise<void>
  readonly canSet: boolean
  readonly isLoading: boolean
  /**
   * Null while unknown, when no registry holds the name, or when a V2 name's
   * id cannot be established.
   */
  readonly target: ResolverWriteTarget | null
  /**
   * Settled, and this V2 name has no id we can establish. Not a permission
   * problem — there is no resource to ask a role question about.
   */
  readonly isUnsupported: boolean
}

type Derivation = {
  readonly isV2: boolean
  readonly registryAddress: Address | undefined
  readonly resourceId: ResourceId | null
  readonly v1Subject: V1TransferSubject | null
}

// A V2 target needs the name's id as well as its registry: the write is
// addressed by id, and a name that cannot yield one has no target rather than
// a guessed-at one (WEB-1458). V1 addresses by namehash and needs neither.
const deriveTarget = ({
  isV2,
  registryAddress,
  resourceId,
  v1Subject,
}: Derivation): ResolverWriteTarget | null => {
  if (isV2) {
    return registryAddress && resourceId
      ? { protocol: 'ENSv2', registryAddress, resourceId }
      : null
  }
  if (!v1Subject) return null
  return { protocol: 'ENSv1', isWrapped: v1Subject.kind === 'v1-wrapped' }
}

const deriveCanSet = ({
  account,
  isV2,
  hasRole,
  v1Subject,
  wrapperAccess,
}: Pick<Derivation, 'isV2' | 'v1Subject'> & {
  readonly account: Address | undefined
  readonly hasRole: boolean | undefined
  readonly wrapperAccess: V1WrapperAccess | undefined
}): boolean => {
  if (!account) return false
  if (isV2) return hasRole === true
  return (
    !!v1Subject &&
    canSetV1Resolver({ subject: v1Subject, account, wrapperAccess })
  )
}

const resolverRoleQuery = (
  registryAddress: Address,
  resource: ResourceId | null,
  account: Address,
) =>
  getHasRolesQueryOptions({
    registryAddress,
    resource,
    roles: ['ROLE_SET_RESOLVER'],
    account,
  })

export function useCanSetResolver({
  name,
}: {
  readonly name: string
}): UseCanSetResolverReturn {
  const { address: account } = useConnection()

  const ownerQuery = useQuery({
    ...getEnsOwnerQueryOptions({ name }),
    enabled: !!name,
  })
  const protocolVersion = ownerQuery.data?.protocolVersion
  const isV1 = protocolVersion === 'ENSv1'
  const isV2 = protocolVersion === 'ENSv2'

  const registryQuery = useQuery({
    ...getNameRegistriesQueryOptions({ name }),
    enabled: !!name && isV2,
  })
  // Index 1 is the registry holding the leaf label, which is where the pointer
  // lives. Read only for V2 — see the note above on the legacy registry.
  const registryAddress = isV2
    ? (registryQuery.data?.[1] ?? undefined)
    : undefined

  // The name's id rather than its label: a label rendered `[<64 hex>]` does
  // not say which name it is, so the gate and the write are both addressed
  // with the id (WEB-1458). An ordinary first label is hashed here; only the
  // ambiguous form costs a read.
  const idFromName = resourceIdForName(name).unwrapOr(null)
  const readIdQuery = useQuery({
    ...getNameResourceIdQueryOptions({ name, registryAddress }),
    enabled: isV2 && idFromName === null && !!registryAddress,
  })
  const resourceId = idFromName ?? readIdQuery.data ?? null
  // Only the read can be outstanding, and only once it has a registry to ask.
  const isResourceIdLoading =
    idFromName === null && (!registryAddress || readIdQuery.isPending)
  const isUnsupported =
    idFromName === null &&
    !!registryAddress &&
    !readIdQuery.isPending &&
    !readIdQuery.data

  const roleQuery = useQuery({
    ...resolverRoleQuery(
      registryAddress ?? zeroAddress,
      resourceId,
      account ?? zeroAddress,
    ),
    // Asked only once the id is known: a null resource answers a flat `false`,
    // which the route would otherwise report as a permission problem.
    enabled: !!account && !!registryAddress && !!resourceId,
  })

  const v1Query = useQuery({
    ...getV1NameStateQueryOptions({ name }),
    enabled: !!name && isV1,
  })
  // Gated on `isV1` rather than on the query alone: a disabled query stops
  // fetching but keeps its cache, so a name once read as V1 would go on
  // answering from that stale subject after it resolves as V2.
  const v1Subject = isV1 ? (v1Query.data?.subject ?? null) : null

  const wrapperAccessQuery = useQuery({
    ...getV1WrapperAccessQueryOptions({
      name,
      account: account ?? zeroAddress,
    }),
    enabled: isV1 && !!account,
  })

  const v2Loading =
    registryQuery.isLoading ||
    isResourceIdLoading ||
    (!!registryAddress && !!resourceId && roleQuery.isLoading)

  const refetchPermission = async (client: QueryClient) => {
    if (isV1) {
      // A failed operator read falls back to the holder check, as on render.
      await Promise.all([
        v1Query.refetch({ throwOnError: true }),
        account === undefined ? undefined : wrapperAccessQuery.refetch(),
      ])
      return
    }
    if (isV2 === false || account === undefined) return
    const discovery = await registryQuery.refetch({ throwOnError: true })
    const registry = discovery.data?.[1]
    if (registry == null) return
    const id =
      idFromName ??
      (await client.fetchQuery({
        ...getNameResourceIdQueryOptions({ name, registryAddress: registry }),
        staleTime: 0,
      }))
    if (id == null) return
    await client.fetchQuery({
      ...resolverRoleQuery(registry, id, account),
      staleTime: 0,
    })
  }

  return {
    refetchPermission,
    canSet: deriveCanSet({
      account,
      isV2,
      hasRole: roleQuery.data,
      v1Subject,
      wrapperAccess: wrapperAccessQuery.data,
    }),
    isLoading:
      ownerQuery.isLoading ||
      (isV2 && v2Loading) ||
      (isV1 && (v1Query.isLoading || wrapperAccessQuery.isLoading)),
    target: deriveTarget({ isV2, registryAddress, resourceId, v1Subject }),
    isUnsupported: isV2 && isUnsupported,
  }
}
