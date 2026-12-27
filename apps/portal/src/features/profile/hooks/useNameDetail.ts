import { readNameDetail, retryStale } from '@ens-apps/indexer/bigname'
import type { IndexerReadError } from '@ens-apps/indexer/reads'
import { TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import { errAsync, fromPromise } from 'neverthrow'
import { bigname } from '@/lib/bigname'
import { safeGetClient } from '@/lib/wagmi/helpers'
import { partialDataStaleTime } from '@/utils/queryClient'
import { readChainDates } from '../onchainRegistration'
import { canRecoverStale } from '../registrationDecisions'

class GetNameDetailError extends TaggedError('GetNameDetailError')<{
  cause: unknown
}> {}

type GetNameDetailParameters = { readonly name: string }

const readDetail = readNameDetail(bigname)

/** One name detail read, sent again while bigname answers stale. */
export const readIndexedNameDetail = (
  query: GetNameDetailParameters,
  signal?: AbortSignal,
) =>
  retryStale(
    (requestSignal) => readDetail(query, { signal: requestSignal }),
    (error: IndexerReadError) => error.kind === 'stale',
    { signal },
  )

/** A stale snapshot can supply dates from the chain, but no indexed resolution diagnosis. */
const getNameDetail = (query: GetNameDetailParameters, signal?: AbortSignal) =>
  readIndexedNameDetail(query, signal)
    .orElse((error) =>
      canRecoverStale({ error, isAborted: signal?.aborted })
        ? safeGetClient().asyncAndThen((client) =>
            fromPromise(
              readChainDates(client, query.name, signal),
              (cause) => cause,
            ),
          )
        : errAsync(error),
    )
    .mapErr((cause) => new GetNameDetailError({ cause }))

export const nameDetailQueryKey = createQueryKey<
  'name-detail',
  GetNameDetailParameters
>('name-detail')

/** One read per name, shared by the expiry row and the records tab. */
export const getNameDetailQueryOptions = (params: GetNameDetailParameters) =>
  resultQueryOptions({
    queryKey: nameDetailQueryKey(params),
    staleTime: partialDataStaleTime,
    queryFn: ({ queryKey: [, params], signal }) =>
      getNameDetail(params, signal),
  })
