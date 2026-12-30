import { ResultFn, TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import {
  type GetIsEmancipatedErrorType,
  getIsEmancipated,
} from '@ensdomains/ensjs/public/v2'
import { fromPromise, ok } from 'neverthrow'
import type { Address } from 'viem'
import { safeGetClient } from '@/lib/wagmi/helpers'

export class GetIsRegistryEmancipatedError extends TaggedError(
  'GetIsRegistryEmancipatedError',
)<{
  cause: GetIsEmancipatedErrorType
}> {}

/**
 * Whether no account holds a root role on the registry that can still reach
 * its names. `safeTransferFrom` reverts with
 * `TransferUnsafeUntilRegistryIsEmancipated` otherwise, which is the normal
 * state of a subregistry whose parent owner kept its root roles.
 */
export const getIsRegistryEmancipated = ResultFn(async function* ({
  registryAddress,
}: {
  /** The registry the name's token lives in (its parent's subregistry). */
  readonly registryAddress: Address
}) {
  const client = yield* safeGetClient()

  const isEmancipated = yield* fromPromise(
    getIsEmancipated(client, { registryAddress }),
    (e) =>
      new GetIsRegistryEmancipatedError({
        cause: e as GetIsEmancipatedErrorType,
        message: 'Couldn’t check that the transfer would succeed. Try again.',
      }),
  )

  return ok(isEmancipated)
})

export const getIsRegistryEmancipatedQueryKey = createQueryKey<
  'is-registry-emancipated',
  { readonly registryAddress: Address }
>('is-registry-emancipated')

export const getIsRegistryEmancipatedQueryOptions = (params: {
  readonly registryAddress: Address
}) =>
  resultQueryOptions({
    queryKey: getIsRegistryEmancipatedQueryKey(params),
    queryFn: ({ queryKey: [, queryParams] }) =>
      getIsRegistryEmancipated(queryParams),
    // Roles can change from another tab or wallet, so each mount reads afresh.
    staleTime: 0,
  })
