import type {
  InfiniteQueryObserverResult,
  QueryObserverResult,
} from '@tanstack/react-query'
import { isMatching } from 'ts-pattern'

const isStale = isMatching({ cause: { kind: 'stale' } })

// The page read already retried transient stale responses. Rebuild the
// loaded pages once from page one, without appending a second copy of them.
export const fetchNextIndexerPage = async <Data, Error>(
  fetchNextPage: () => Promise<InfiniteQueryObserverResult<Data, Error>>,
  options?: {
    readonly retryRestart?: InfiniteQueryObserverResult<Data, Error>
    readonly onRestartError: (failure: QueryObserverResult<Data, Error>) => void
  },
) => {
  // If rebuilding page one failed, retry that read before using any cursor.
  const next = options?.retryRestart ?? (await fetchNextPage())
  if (
    !options?.retryRestart &&
    (!next.isFetchNextPageError || !isStale(next.error))
  )
    return next
  const refreshed = await next.refetch()
  if (refreshed.isError) {
    options?.onRestartError(refreshed)
    return next
  }
  // TanStack reads the new cursor from cache and stops if it is exhausted.
  return fetchNextPage()
}
