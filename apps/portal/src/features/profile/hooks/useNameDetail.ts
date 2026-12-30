import { readNameDetail, retryStale } from '@ens-apps/indexer/bigname'
import type { IndexerReadError } from '@ens-apps/indexer/reads'
import { TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import { errAsync, fromPromise } from 'neverthrow'
import { safeGetClient } from '@/lib/wagmi/helpers'
import { partialDataStaleTime } from '@/utils/queryClient'
import { readChainDates } from '../onchainRegistration'
import { profileIndexer } from '../profileIndexer'
import { canRecoverFromIndexer } from '../registrationDecisions'

class GetNameDetailError extends TaggedError('GetNameDetailError')<{
  cause: unknown
}> {}

type GetNameDetailParameters = { readonly name: string }

const readDetail = readNameDetail(profileIndexer)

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

/** The chain supplies dates when the indexer fails, but no indexed resolution diagnosis. */
const getNameDetail = (query: GetNameDetailParameters, signal?: AbortSignal) =>
  readIndexedNameDetail(query, signal)
    .orElse((error) =>
      canRecoverFromIndexer({ error, isAborted: signal?.aborted })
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
