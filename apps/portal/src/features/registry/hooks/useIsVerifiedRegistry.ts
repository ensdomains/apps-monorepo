import { ResultFn, TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import { fromPromise, ok } from 'neverthrow'
import type { Address } from 'viem'
import { isVerifiedUserRegistry } from '@/features/registry/utils/verifiedRegistry'
import { safeGetClient } from '@/lib/wagmi/helpers'

class GetIsVerifiedRegistryError extends TaggedError(
  'GetIsVerifiedRegistryError',
)<{
  cause: unknown
}> {}

type GetIsVerifiedRegistryParameters = {
  readonly address: Address
}

const getIsVerifiedRegistry = ResultFn(async function* ({
  address,
}: GetIsVerifiedRegistryParameters) {
  const client = yield* safeGetClient()
  const isVerified = yield* fromPromise(
    isVerifiedUserRegistry({ client, address }),
    (cause) => new GetIsVerifiedRegistryError({ cause }),
  )
  return ok(isVerified)
})

const getIsVerifiedRegistryQueryKey = createQueryKey<
  'is-verified-registry',
  GetIsVerifiedRegistryParameters
>('is-verified-registry')

export const getIsVerifiedRegistryQueryOptions = (
  params: GetIsVerifiedRegistryParameters,
) =>
  resultQueryOptions({
    queryKey: getIsVerifiedRegistryQueryKey(params),
    queryFn: ({ queryKey: [, queryParams] }) =>
      getIsVerifiedRegistry(queryParams),
    // An upgrade changes the implementation the factory reports, so each mount reads afresh.
    staleTime: 0,
    // A refetch hides the answer until it settles, so focusing the tab would flicker the label.
    refetchOnWindowFocus: false,
  })
