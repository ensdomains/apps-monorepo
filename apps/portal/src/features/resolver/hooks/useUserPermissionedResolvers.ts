import {
  type BignameError,
  MAX_PAGE_SIZE,
  type PermissionRow,
  readAllCollectionPages,
} from '@ens-apps/indexer/bigname'
import { logger } from '@ens-apps/utils/logger'
import { ResultFn, TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import { eacRolesChangedEventSnippet } from '@ensdomains/ensjs-abi/v2/enhancedAccessControl'
import { skipToken } from '@tanstack/react-query'
import { err, fromPromise, ok } from 'neverthrow'
import type { Address, Client } from 'viem'
import { type GetLogsErrorType, getLogs } from 'viem/actions'
import { getAction } from 'viem/utils'
import {
  isVerifiedPermissionedResolver,
  selectContractsHoldingRoles,
  selectIndexedRootResolvers,
  type UnknownGrantResourceError,
} from '@/features/resolver/utils/permissionedResolver'
import { bigname } from '@/lib/bigname'
import {
  encodeResolverRoleBitmap,
  ROOT_RESOURCE,
  resolverAdminRoleOf,
  resolverPermissions,
} from '@/lib/roles/resolverRoles'
import { ROLES_FROM_BLOCK } from '@/lib/roles/rolesFromBlock'
import { safeGetClient } from '@/lib/wagmi/helpers'

/** Every `_ADMIN` role, which both the Explorer's and the Manager's deploys grant the wallet. */
const RESOLVER_ADMIN_ROLES_BITMAP = encodeResolverRoleBitmap(
  resolverPermissions.map(({ key }) => resolverAdminRoleOf(key)),
)

/** Rows the indexed read takes before handing over to the node. */
const INDEXED_PERMISSIONS_MAX_ROWS = 1000
/** How long the indexed read may take across every page before the node answers. */
const INDEXED_PERMISSIONS_TIMEOUT_MS = 8_000

class IndexedRootGrantsError extends TaggedError('IndexedRootGrantsError')<{
  reason: 'failed' | 'truncated' | 'unknown-resource'
  cause: BignameError | UnknownGrantResourceError | undefined
}> {}

class GetUserRoleLogsError extends TaggedError('GetUserRoleLogsError')<{
  cause: GetLogsErrorType
}> {}

class VerifyPermissionedResolversError extends TaggedError(
  'VerifyPermissionedResolversError',
)<{
  cause: unknown
}> {}

interface GetUserPermissionedResolversParams {
  readonly account: Address
}

/** The resolvers bigname says the account holds every admin role on, or why the node has to answer instead. */
const readIndexedCandidates = (account: Address, chainId: number) =>
  readAllCollectionPages<PermissionRow>(
    (cursor, signal) =>
      bigname.permissions(
        {
          address: account,
          page_size: MAX_PAGE_SIZE,
          ...(cursor && { cursor }),
        },
        { signal },
      ),
    {
      limit: INDEXED_PERMISSIONS_MAX_ROWS,
      signal: AbortSignal.timeout(INDEXED_PERMISSIONS_TIMEOUT_MS),
    },
  )
    .mapErr((cause) => new IndexedRootGrantsError({ reason: 'failed', cause }))
    .andThen((rows) =>
      rows.length > INDEXED_PERMISSIONS_MAX_ROWS
        ? err(
            new IndexedRootGrantsError({
              reason: 'truncated',
              cause: undefined,
            }),
          )
        : selectIndexedRootResolvers(
            rows,
            chainId,
            RESOLVER_ADMIN_ROLES_BITMAP,
          ).mapErr(
            (cause) =>
              new IndexedRootGrantsError({ reason: 'unknown-resource', cause }),
          ),
    )

/** The same answer from the account's root role changes on every contract, read straight from the node. */
const readNodeCandidates = (client: Client, account: Address) =>
  fromPromise(
    getAction(
      client,
      getLogs,
      'getLogs',
    )({
      event: eacRolesChangedEventSnippet[0],
      args: { resource: ROOT_RESOURCE, account },
      // No resolver of the current implementation predates the v2 registries.
      fromBlock: ROLES_FROM_BLOCK,
      strict: true,
    }),
    (e) => new GetUserRoleLogsError({ cause: e as GetLogsErrorType }),
  ).map((logs) =>
    selectContractsHoldingRoles(logs, RESOLVER_ADMIN_ROLES_BITMAP),
  )

// Read from bigname first; the node's address-less log scan is the fallback. Either way, any contract can claim a grant, so each candidate must pass the factory's verification.
export const getUserPermissionedResolvers = ResultFn(async function* ({
  account,
}: GetUserPermissionedResolversParams) {
  const client = yield* safeGetClient()

  const candidates = yield* readIndexedCandidates(
    account,
    client.chain.id,
  ).orElse((error) => {
    logger.warn('Permissioned resolver read fell back to the node', {
      reason: error.reason,
      cause: error.cause,
    })
    return readNodeCandidates(client, account)
  })

  const verified = yield* fromPromise(
    Promise.all(
      candidates.map((address) =>
        isVerifiedPermissionedResolver({ client, address }),
      ),
    ),
    (e) => new VerifyPermissionedResolversError({ cause: e }),
  )

  return ok(candidates.filter((_, index) => verified[index]))
})

export const userPermissionedResolversQueryKey = createQueryKey<
  'user-permissioned-resolvers',
  { readonly account: Address | undefined }
>('user-permissioned-resolvers')

export const getUserPermissionedResolversQueryOptions = ({
  account,
}: {
  readonly account: Address | undefined
}) =>
  resultQueryOptions({
    queryKey: userPermissionedResolversQueryKey({ account }),
    queryFn: account
      ? () => getUserPermissionedResolvers({ account })
      : skipToken,
  })
