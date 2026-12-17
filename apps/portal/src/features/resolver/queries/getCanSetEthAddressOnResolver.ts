import { encodeSetEthAddressCall } from '@ens-apps/transaction-manager'
import { fromSync, ResultFn, TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import { fromPromise, ok } from 'neverthrow'
import type { Address } from 'viem'
import { call } from 'viem/actions'
import { normalize } from 'viem/ens'
import { safeGetClient } from '@/lib/wagmi/helpers'
import { isContractRevert } from '@/utils/errors/isContractRevert'

class CanSetEthAddressOnResolverError extends TaggedError(
  'CanSetEthAddressOnResolverError',
)<{
  readonly cause: unknown
}> {}

type GetCanSetEthAddressOnResolverParams = {
  readonly resolverAddress: Address
  readonly name: string
  readonly account: Address
}

/**
 * The ENSIP-15 form of the name, which every hash and `setAddress` call is
 * taken over. A name that cannot be normalized is refused, never checked.
 */
export const normalizeProbeName = (name: string) =>
  fromSync(
    () => normalize(name),
    (cause) => new CanSetEthAddressOnResolverError({ cause }),
  )

/**
 * Whether `account` can make the exact `setAddress` call registration ends
 * with, by dry-running it. Any other record setter passing is not enough: the
 * name is paid for before this call runs. A revert is `false`; any other
 * failure leaves it unknown.
 */
export const getCanSetEthAddressOnResolver = ResultFn(async function* ({
  resolverAddress,
  name: rawName,
  account,
}: GetCanSetEthAddressOnResolverParams) {
  const name = yield* normalizeProbeName(rawName)
  const client = yield* safeGetClient()
  const { to, data } = encodeSetEthAddressCall({
    name,
    owner: account,
    resolverAddress,
  })
  const accepted = yield* fromPromise(
    // A gateway lookup is not followed, so it reads as a revert.
    call({ ...client, ccipRead: false }, { account, to, data }).then(
      () => true,
      (error: unknown) => {
        if (isContractRevert(error)) return false
        throw error
      },
    ),
    (cause) => new CanSetEthAddressOnResolverError({ cause }),
  )
  return ok(accepted)
})

export const getCanSetEthAddressOnResolverQueryKey = createQueryKey<
  'can-set-eth-address-on-resolver',
  GetCanSetEthAddressOnResolverParams
>('can-set-eth-address-on-resolver')

export const getCanSetEthAddressOnResolverQueryOptions = (
  params: GetCanSetEthAddressOnResolverParams,
) =>
  resultQueryOptions({
    // Keyed by the normalized name, so `Alice.eth` and `alice.eth` share one check.
    queryKey: getCanSetEthAddressOnResolverQueryKey({
      ...params,
      name: normalizeProbeName(params.name).unwrapOr(params.name),
    }),
    queryFn: ({ queryKey: [, queryParams] }) =>
      getCanSetEthAddressOnResolver(queryParams),
  })
