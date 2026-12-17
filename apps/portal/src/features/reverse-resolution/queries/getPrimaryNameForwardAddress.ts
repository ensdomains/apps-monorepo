import { ResultFn, TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import {
  type GetAddressRecordErrorType,
  getAddressRecord,
} from '@ensdomains/ensjs/public'
import { fromPromise, ok } from 'neverthrow'
import { isAddress } from 'viem'
import { safeGetClient } from '@/lib/wagmi/helpers'

class EthAddressReadError extends TaggedError('EthAddressReadError')<{
  cause: GetAddressRecordErrorType
}> {}

export const primaryNameForwardAddressKey = createQueryKey<
  'get-primary-name-forward-address',
  { readonly name: string }
>('get-primary-name-forward-address')

/** The name's coin-60 record through the UniversalResolver; `null` when unset. */
export const getPrimaryNameForwardAddressQueryOptions = (params: {
  readonly name: string
}) =>
  resultQueryOptions({
    queryKey: primaryNameForwardAddressKey(params),
    queryFn: ResultFn(async function* () {
      const client = yield* safeGetClient()
      const record = yield* fromPromise(
        getAddressRecord(client, { name: params.name, coin: 60 }),
        (e) =>
          new EthAddressReadError({ cause: e as GetAddressRecordErrorType }),
      )
      const value = record?.value
      return ok(value && isAddress(value) ? value : null)
    }),
  })
