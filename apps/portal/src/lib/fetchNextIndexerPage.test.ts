import { InfiniteQueryObserver, QueryClient } from '@tanstack/react-query'
import { expect, it } from 'vitest'
import { fetchNextIndexerPage } from './fetchNextIndexerPage'

const setup = async (mode: 'fresh' | 'stale' | 'exhausted' | 'unavailable') => {
  const calls: string[] = []
  let generation = 0
  const observer = new InfiniteQueryObserver(new QueryClient(), {
    queryKey: ['pages'],
    initialPageParam: 'start',
    retry: false,
    queryFn: async ({ pageParam }) => {
      calls.push(pageParam)
      if (pageParam === 'start') {
        generation++
        return { value: `first-${generation}`, next: `middle-${generation}` }
      }
      if (pageParam.startsWith('middle')) {
        return {
          value: pageParam,
          next:
            generation === 2 && mode === 'exhausted'
              ? null
              : `end-${generation}`,
        }
      }
      if (pageParam === 'end-1' || mode === 'stale')
        throw new Error('continuation failed', {
          cause: { kind: mode === 'unavailable' ? 'unavailable' : 'stale' },
        })
      return { value: pageParam, next: null }
    },
    getNextPageParam: (page) => page.next,
  })
  await observer.refetch()
  await observer.fetchNextPage()
  const result = await fetchNextIndexerPage(observer.fetchNextPage)
  return { calls, result }
}

it('replaces all cached pages before following the new cursor', async () => {
  const { calls, result } = await setup('fresh')
  expect(calls).toEqual([
    'start',
    'middle-1',
    'end-1',
    'start',
    'middle-2',
    'end-2',
  ])
  expect(result.data?.pages.map((page) => page.value)).toEqual([
    'first-2',
    'middle-2',
    'end-2',
  ])
})

it('stops when the refreshed list ends earlier', async () => {
  const { calls, result } = await setup('exhausted')
  expect(calls).toEqual(['start', 'middle-1', 'end-1', 'start', 'middle-2'])
  expect(result.hasNextPage).toBe(false)
})

it('does not loop on a second stale cursor', async () => {
  const { calls, result } = await setup('stale')
  expect(calls).toEqual([
    'start',
    'middle-1',
    'end-1',
    'start',
    'middle-2',
    'end-2',
  ])
  expect(result.isFetchNextPageError).toBe(true)
})

it('leaves transient errors on the current page for retry', async () => {
  const { calls, result } = await setup('unavailable')
  expect(calls).toEqual(['start', 'middle-1', 'end-1'])
  expect(result.isFetchNextPageError).toBe(true)
})
