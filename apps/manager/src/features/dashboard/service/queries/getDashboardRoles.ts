import { readNamesForAddress } from '@ens-apps/indexer/bigname'
import {
  type IndexerReadError,
  type ReadNamesForAddress,
  readAllNames,
} from '@ens-apps/indexer/reads'
import { TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { qk } from '@ens-apps/utils/tanstack-query/queryKey'
import { skipToken } from '@tanstack/react-query'
import { ResultAsync } from 'neverthrow'
import type { Address } from 'viem'
import { bigname } from '@/lib/bigname'
import { toHeldRolesByName } from '../../heldRoles'

class GetDashboardRolesError extends TaggedError('GetDashboardRolesError')<{
  cause: IndexerReadError
}> {}

// Role summaries cost bigname far more than the names alone, as on Explorer.
const ROLE_PAGE_SIZE = 50

/** Read apart from the names list, so a slow or failed read only leaves out the counts. */
export const getDashboardRoles = (
  readNames: ReadNamesForAddress,
  addresses: readonly Address[],
  signal?: AbortSignal,
) =>
  ResultAsync.combine(
    addresses.map((address) =>
      readAllNames(
        readNames,
        { address, protocol: 'v2', includeRoles: true },
        { pageSize: ROLE_PAGE_SIZE, signal },
      ),
    ),
  )
    .map((lists) => toHeldRolesByName(lists.flat()))
    .mapErr((cause) => new GetDashboardRolesError({ cause }))

export const getDashboardRolesQueryOptions = (addresses: readonly Address[]) =>
  resultQueryOptions({
    queryKey: qk('dashboard', 'roles', {
      addresses: addresses.map((address) => address.toLowerCase()),
    }),
    queryFn:
      addresses.length > 0
        ? ({ signal }) =>
            getDashboardRoles(readNamesForAddress(bigname), addresses, signal)
        : skipToken,
    meta: {
      dependsOn: ['indexer'],
    },
  })
