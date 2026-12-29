import type { InfiniteQueryObserverResult } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { fetchNextIndexerPage } from './fetchNextIndexerPage'

// TanStack reports a cursor restart as a refetch. Keep its failure with the
// shared pages so the overview and full feed agree, even across remounts.
// The weak key lets the marker expire with the cached pages.
const restarts = new WeakMap<
  object,
  { readonly error: unknown; readonly errorUpdateCount: number }
>()
const listeners = new Set<() => void>()
const subscribe = (notify: () => void) => {
  listeners.add(notify)
  return () => {
    listeners.delete(notify)
  }
}
const noRestart = () => false

export const useIndexerPages = <Data extends object, Error>(
  query: InfiniteQueryObserverResult<Data, Error>,
) => {
  const isRestartError = useSyncExternalStore(
    subscribe,
    () => {
      if (!query.isRefetchError) return false
      const restart = restarts.get(query.data)
      return (
        restart?.error === query.error &&
        restart?.errorUpdateCount === query.errorUpdateCount
      )
    },
    noRestart,
  )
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
        onRestartError: ({ data, error, errorUpdateCount }) => {
          if (!data) return
          restarts.set(data, { error, errorUpdateCount })
          for (const notify of listeners) notify()
        },
      })
    },
  }
}
