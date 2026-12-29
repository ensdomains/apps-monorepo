import type { InfiniteQueryObserverResult } from '@tanstack/react-query'
import { isMatching } from 'ts-pattern'

const isStale = isMatching({ cause: { kind: 'stale' } })

// The page read already retried transient stale responses. Rebuild the
// loaded pages once from page one, without appending a second copy of them.
export const fetchNextIndexerPage = async <Data, Error>(
  fetchNextPage: () => Promise<InfiniteQueryObserverResult<Data, Error>>,
) => {
  const next = await fetchNextPage()
  if (!next.isFetchNextPageError || !isStale(next.error)) return next
  const refreshed = await next.refetch()
  if (refreshed.isError) return next
  // TanStack reads the new cursor from cache and stops if it is exhausted.
  return fetchNextPage()
}
