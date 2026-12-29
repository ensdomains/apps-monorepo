import type {
  InfiniteQueryObserverResult,
  QueryObserverResult,
} from '@tanstack/react-query'
import { useState } from 'react'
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

// A stale-cursor restart is a refetch in TanStack. Only that specific failure
// belongs to Load more; later polls and invalidations must surface normally.
export const useIndexerPages = <Data, Error>(
  query: InfiniteQueryObserverResult<Data, Error>,
) => {
  const [restart, setRestart] = useState<Pick<
    QueryObserverResult<Data, Error>,
    'error' | 'errorUpdateCount'
  > | null>(null)
  const isRestartError =
    query.isRefetchError &&
    restart?.error === query.error &&
    restart?.errorUpdateCount === query.errorUpdateCount
  const isLoadMoreError = query.isFetchNextPageError || isRestartError
  // Load all reuses the same callback for each page. Only the first call
  // needs to retry a previous restart.
  let retryRestart = isRestartError ? query : undefined
  return {
    data: query.data,
    isLoading: query.isLoading,
    hasNextPage: query.hasNextPage,
    isFetching: query.isFetching,
    error: isLoadMoreError ? null : query.error,
    isLoadMoreError,
    fetchNextPage: () => {
      const retry = retryRestart
      retryRestart = undefined
      return fetchNextIndexerPage(query.fetchNextPage, {
        retryRestart: retry,
        onRestartError: ({ error, errorUpdateCount }) =>
          setRestart({ error, errorUpdateCount }),
      })
    },
  }
}
