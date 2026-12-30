import {
  type BignameError,
  isStale,
  retryStale,
  secondsToTimestamp,
} from '@ens-apps/indexer/bigname'
import { TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import { errAsync, fromPromise } from 'neverthrow'
import type { Address, Hash } from 'viem'
import { safeGetClient } from '@/lib/wagmi/helpers'
import { normalizeOrLower } from '@/utils/ens/normalizeOrLower'
import { missingDataStaleTime } from '@/utils/queryClient'
import {
  latestRegistration,
  type RegistrationDetail,
  readNativeRegistration,
} from '../onchainRegistration'
import { profileIndexer } from '../profileIndexer'
import { canRecoverFromIndexer } from '../registrationDecisions'
import { getNameDetailQueryOptions } from './useNameDetail'

type GetRegistrationDataParameters = { readonly name: string }

const toSeconds = (date: Date | null | undefined): number | null =>
  date ? Math.floor(date.getTime() / 1000) : null

// An expiry bigname cannot serve as a date, such as a name that never
// expires, comes back as null.
const toRegistrationData = (detail: RegistrationDetail | null) => ({
  createdAt: toSeconds(detail?.createdAt),
  registeredAt: toSeconds(detail?.registeredAt),
  registrationRegistry: detail?.registrationRegistry,
  expiry: toSeconds(detail?.expiresAt),
  graceEnd: toSeconds(detail?.graceEndsAt),
})

/** A name's expiry and registration dates, in either era, from its detail. */
export const getRegistrationDataQueryOptions = (
  params: GetRegistrationDataParameters,
) => ({
  ...getNameDetailQueryOptions(params),
  select: toRegistrationData,
})

class NativeRegistrationError extends TaggedError('NativeRegistrationError')<{
  readonly cause: unknown
}> {}

type NativeRegistrationParameters = {
  readonly name: string
  readonly registryAddress: Address
  readonly tokenId: string | undefined
  readonly expiry?: number | null
}

const nativeRegistrationKey = createQueryKey<
  'native-registration',
  NativeRegistrationParameters
>('native-registration')

export const getNativeRegistrationQueryOptions = ({
  name,
  registryAddress,
  tokenId,
  expiry,
}: NativeRegistrationParameters) =>
  resultQueryOptions({
    queryKey: nativeRegistrationKey({
      name,
      registryAddress,
      tokenId,
      ...(tokenId === undefined && { expiry }),
    }),
    staleTime: missingDataStaleTime,
    queryFn: ({ signal }) =>
      safeGetClient().asyncAndThen((client) =>
        fromPromise(
          readNativeRegistration(
            client,
            name,
            registryAddress,
            signal,
            tokenId,
          ),
          (cause) => new NativeRegistrationError({ cause }),
        ),
      ),
  })

class GetRegistrationTxError extends TaggedError('GetRegistrationTxError')<{
  cause: BignameError
}> {}

type GetRegistrationTxParameters = {
  readonly name: string
  readonly registeredAt: number
}

const getRegistrationTxQueryKey = createQueryKey<
  'get-registration-tx',
  GetRegistrationTxParameters
>('get-registration-tx')

const readRegistrationTx = (
  { name, registeredAt }: GetRegistrationTxParameters,
  signal: AbortSignal,
) =>
  retryStale(
    (requestSignal) =>
      profileIndexer.nameHistory(
        normalizeOrLower(name),
        {
          namespace: 'ens',
          type: ['registration'],
          order: 'asc',
          from_timestamp: secondsToTimestamp(registeredAt),
          page_size: 1,
        },
        { signal: requestSignal },
      ),
    isStale,
    { signal },
  )
    .map(({ data }): Hash | null => data[0]?.transaction_hash ?? null)
    .orElse((error) =>
      canRecoverFromIndexer({ error, isAborted: signal.aborted })
        ? safeGetClient()
            .asyncAndThen((client) =>
              fromPromise(
                latestRegistration(client, normalizeOrLower(name), signal, {
                  from: registeredAt,
                  to: registeredAt,
                }),
                () => error,
              ),
            )
            .map((event) => event?.log.transactionHash ?? null)
            .mapErr(() => error)
        : errAsync(error),
    )
    .mapErr((cause) => new GetRegistrationTxError({ cause }))

/**
 * The transaction `registered_at` dates: the name's first `registration` row
 * from then on. Anchored on the name, not `registration_id`, which for a
 * migrated name is the migration grant.
 */
export const getRegistrationTxQueryOptions = (
  params: GetRegistrationTxParameters,
) =>
  resultQueryOptions({
    queryKey: getRegistrationTxQueryKey(params),
    staleTime: missingDataStaleTime,
    queryFn: ({ signal }) => readRegistrationTx(params, signal),
  })
