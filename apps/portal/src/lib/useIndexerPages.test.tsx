import { QueryClient, useInfiniteQuery } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { fetchUntil } from '@/components/ListLoader/fetchUntil'
import { infiniteFetchMore } from '@/components/ListLoader/useListLoader'
import { useIndexerPages } from './useIndexerPages'

const setup = async () => {
  const client = new QueryClient()
  const calls: number[] = []
  const failure = new Error('backend unavailable')
  let shouldFail = false
  const mount = () =>
    renderHook(() =>
      useIndexerPages(
        useInfiniteQuery(
          {
            queryKey: ['list'],
            initialPageParam: 0,
            retry: false,
            refetchOnMount: false,
            queryFn: async ({ pageParam }) => {
              calls.push(pageParam)
              if (shouldFail && pageParam === 1)
                throw new Error('expired', { cause: { kind: 'stale' } })
              if (shouldFail) throw failure
              return { pageParam }
            },
            getNextPageParam: ({ pageParam }) =>
              pageParam < 3 ? pageParam + 1 : undefined,
          },
          client,
        ),
      ),
    )
  const { result, unmount } = mount()
  await waitFor(() => expect(result.current.hasNextPage).toBe(true))
  shouldFail = true
  await act(async () => {
    await result.current.fetchNextPage()
  })
  await waitFor(() => expect(result.current.isLoadMoreError).toBe(true))
  expect(result.current.error).toBeNull()
  expect(result.current.data?.pages).toEqual([{ pageParam: 0 }])
  return {
    result,
    mount,
    unmount,
    client,
    failure,
    calls,
    recover: () => {
      shouldFail = false
    },
  }
}

it('keeps readers of the same pages in sync when a restart succeeds on retry', async () => {
  const { result, mount, recover } = await setup()
  const preview = mount()
  expect(preview.result.current.isLoadMoreError).toBe(true)
  recover()
  await act(async () => {
    await result.current.fetchNextPage()
  })
  await waitFor(() =>
    expect(preview.result.current.isLoadMoreError).toBe(false),
  )
  expect(preview.result.current.data?.pages).toEqual([
    { pageParam: 0 },
    { pageParam: 1 },
  ])
  expect(preview.result.current.error).toBeNull()
})

it('keeps a failed restart associated with cached pages across navigation', async () => {
  const { mount, unmount, client, failure } = await setup()
  unmount()
  const { result } = mount()
  expect(result.current.data?.pages).toEqual([{ pageParam: 0 }])
  expect(result.current.error).toBeNull()
  expect(result.current.isLoadMoreError).toBe(true)
  await act(() => client.invalidateQueries())
  await waitFor(() => expect(result.current.error).toBe(failure))
  expect(result.current.isLoadMoreError).toBe(false)
})

it('retries a failed restart just once while loading all remaining pages', async () => {
  const { result, calls, recover } = await setup()
  recover()
  const fetchMore = infiniteFetchMore(result.current.fetchNextPage, () => 1)
  await act(async () => {
    await fetchUntil({ fetchMore, loaded: 1, hasMore: true, target: Infinity })
  })
  expect(calls).toEqual([0, 1, 0, 0, 1, 2, 3])
})

it('surfaces a later refresh failure even when it reuses the restart error object', async () => {
  const { result, client, failure } = await setup()
  await act(() => client.invalidateQueries())
  await waitFor(() => expect(result.current.error).toBe(failure))
  expect(result.current.isLoadMoreError).toBe(false)
})
