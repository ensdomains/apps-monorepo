import { encodeAsToContentType } from '@ensdomains/ensjs/utils'
import type { QueryClient } from '@tanstack/react-query'
import { type Address, isAddressEqual } from 'viem'
import { getNameHasOwnResolverQueryOptions } from '@/features/records/hooks/useNameHasOwnResolver'
import { getHasRolesQueryOptions } from '@/features/registry/hooks/useHasRoles'
import { getIsPermissionedResolverQueryOptions } from '@/features/resolver/hooks/useIsPermissionedResolver'
import { getResolverSetterGrantsQueryOptions } from '@/features/resolver/hooks/useResolverSetterGrants'
import { getWrapperDataQueryOptions } from '@/features/resolver/hooks/useWrapperData'
import { getCanModifyNameOnResolverQueryOptions } from '@/features/resolver/queries/getCanModifyNameOnResolver'
import { getCanWriteRecordsOnResolverQueryOptions } from '@/features/resolver/queries/getCanWriteRecordsOnResolver'
import { getResolverHasCodeQueryOptions } from '@/features/resolver/queries/getResolverHasCode'
import {
  computeResolverResource,
  type ResolverPermissionKey,
  type ResolverSetterScope,
  resolverSetterScopeRole,
} from '@/lib/roles/resolverRoles'
import type { ProtocolVersion } from '@/utils/types'

type Holder = { readonly resolverAddress: Address; readonly account: Address }

export const recordPermissionSource = (
  isPermissioned: boolean,
  isV2: boolean,
  isOwner: boolean,
) => {
  if (isPermissioned) return 'roles'
  if (isV2) return 'resolver'
  return isOwner ? 'ownership' : 'none'
}

export const isRecoveryFused = (
  child:
    | {
        readonly CANNOT_SET_RESOLVER: boolean
        readonly CANNOT_UNWRAP: boolean
      }
    | undefined,
) => child?.CANNOT_SET_RESOLVER === true && child.CANNOT_UNWRAP

export const editableGrants = (grants: readonly ResolverSetterScope[]) =>
  grants.filter(
    (grant) =>
      grant.kind !== 'abi' ||
      grant.contentType === BigInt(encodeAsToContentType('json')),
  )

export const recordRoleQueries = (
  holder: Holder,
  roles: readonly ResolverPermissionKey[],
  resource: bigint,
  scopes: readonly ResolverSetterScope[],
) =>
  [
    ...roles.map((role) => ({ role, resource })),
    ...scopes.map((grant) => ({
      role: resolverSetterScopeRole(grant),
      resource: computeResolverResource(grant),
    })),
  ].map((check) =>
    getHasRolesQueryOptions({
      ...holder,
      resource: check.resource,
      roles: [check.role],
    }),
  )

type PermissionCheck = {
  readonly name: string
  readonly account: Address
  readonly owner: Address | null | undefined
  readonly protocolVersion: ProtocolVersion
  readonly resolverAddress: Address | null | undefined
  readonly roles: readonly ResolverPermissionKey[]
  readonly resource: bigint
  readonly scope?: ResolverSetterScope
}

const refreshAuthority = async (
  client: QueryClient,
  check: PermissionCheck,
  holder: Holder,
) => {
  const { name, roles, resource, scope, protocolVersion, owner } = check
  const { resolverAddress, account } = holder
  const permissioned = await client.fetchQuery({
    ...getIsPermissionedResolverQueryOptions({ resolverAddress }),
    staleTime: 0,
  })
  const source = recordPermissionSource(
    permissioned,
    protocolVersion === 'ENSv2',
    owner != null && isAddressEqual(owner, account),
  )
  if (source === 'roles') {
    const scopes = scope
      ? []
      : editableGrants(
          await client.fetchQuery({
            ...getResolverSetterGrantsQueryOptions(holder),
            staleTime: 0,
          }),
        )
    await Promise.all(
      recordRoleQueries(holder, roles, resource, scopes).map((query) =>
        client.fetchQuery({ ...query, staleTime: 0 }),
      ),
    )
    return
  }
  if (source === 'resolver') {
    await client.fetchQuery({
      ...getCanModifyNameOnResolverQueryOptions({ ...holder, name }),
      staleTime: 0,
    })
    return
  }
  if (source === 'ownership') {
    const wrapper = await client.fetchQuery({
      ...getWrapperDataQueryOptions({ name }),
      staleTime: 0,
    })
    if (isRecoveryFused(wrapper?.fuses?.child))
      await client.fetchQuery({
        ...getCanWriteRecordsOnResolverQueryOptions({ ...holder, name }),
        staleTime: 0,
      })
  }
}

// Use the freshly resolved address, not the observers mounted before the pointer changed.
export const refreshRecordPermissions = async (
  client: QueryClient,
  check: PermissionCheck,
) => {
  const { name, protocolVersion, resolverAddress, account } = check
  await Promise.all([
    client.fetchQuery({
      ...getNameHasOwnResolverQueryOptions({ name, protocolVersion }),
      staleTime: 0,
    }),
    resolverAddress &&
      client.fetchQuery({
        ...getResolverHasCodeQueryOptions({ resolverAddress }),
        staleTime: 0,
      }),
    resolverAddress &&
      refreshAuthority(client, check, { resolverAddress, account }),
  ])
}
