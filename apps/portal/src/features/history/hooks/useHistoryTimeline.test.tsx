import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { TimelineEvent } from '../timelineEvent'
import type { TimelinePage } from '../timelineEventPage'
import { timelinePageParams } from '../timelineEventPage'
import {
  TIMELINE_WINDOW_SIZE,
  useTimelinePagesModel,
} from './useHistoryTimeline'

/** One event per transaction, so an action is an event and the counts line up. */
const events = (count: number, from = 0): readonly TimelineEvent[] =>
  Array.from({ length: count }, (_, index) => {
    const n = from + index
    return {
      id: `e-${String(n)}`,
      type: 'record',
      name: 'alice.eth',
      registrationId: null,
      transactionHash: `0x${String(n).padStart(40, '0')}` as const,
      blockNumber: 1000 - n,
      logIndex: 0,
      timestamp: 1000 - n,
      data: { key: 'text:url', value: String(n) },
    }
  })

/** `next` is the cursor of the page after this one; omitted ends the feed. */
const page = (
  events: readonly TimelineEvent[],
  next?: string,
): TimelinePage => ({
  events,
  endCursor: next ?? null,
  hasNextPage: next !== undefined,
  totalCount: undefined,
})

/**
 * Pages are addressed by index, so a cursor is just the next page's position.
 * `subject` rides in the query key, standing in for the address a registry feed
 * is keyed on.
 */
const renderFeed = (pages: readonly TimelinePage[]) => {
  const queryFn = vi.fn(
    ({ pageParam }: { pageParam: string | undefined }) =>
      pages[Number(pageParam ?? 0)] ?? page([]),
  )
  // One client for the whole render, not one per render pass.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  return {
    ...renderHook(
      ({ subject }: { subject: string }) =>
        useTimelinePagesModel({
          queryKey: ['timeline-window-test', subject],
          queryFn,
          ...timelinePageParams,
        }),
      {
        initialProps: { subject: 'a' },
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    ),
    queryFn,
    client,
  }
}

describe('useTimelinePagesModel', () => {
  it('reports a failed refresh of an empty page without blocking the feed', async () => {
    const { result, queryFn, client } = renderFeed([page([])])
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const error = new Error('offline')
    queryFn.mockImplementationOnce(() => {
      throw error
    })
    await act(() => client.refetchQueries())
    await waitFor(() => expect(result.current.refreshError).toBe(error))
    expect(result.current.error).toBeNull()
  })
  it('keeps the recovered actions visible after a failed refresh', async () => {
    const { result, queryFn, client, rerender } = renderFeed([
      { ...page(events(1)), isPartial: true },
    ])
    await waitFor(() => expect(result.current.actions).toHaveLength(1))
    queryFn.mockImplementationOnce(() => {
      throw new Error('503')
    })
    await act(() => client.refetchQueries())
    expect(client.getQueryState(['timeline-window-test', 'a'])?.status).toBe(
      'error',
    )
    rerender({ subject: 'a' })
    expect(result.current.error).toBeNull()
    expect(result.current.actions).toHaveLength(1)
  })
  it('does not count the last partial page as a complete history', async () => {
    const { result } = renderFeed([{ ...page(events(1)), isPartial: true }])

    await waitFor(() => expect(result.current.actions).toHaveLength(1))
    expect(result.current.isPartial).toBe(true)
    expect(result.current.totalCount).toBeUndefined()
  })

  it('windows a fully-loaded feed that is still too long to render', async () => {
    // The case the network cannot page: everything is in hand and the list is
    // still too long to render.
    const { result } = renderFeed([page(events(TIMELINE_WINDOW_SIZE * 2))])

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.actions).toHaveLength(TIMELINE_WINDOW_SIZE)
    expect(result.current.hasMore).toBe(true)

    act(() => result.current.loadMore())
    expect(result.current.actions).toHaveLength(TIMELINE_WINDOW_SIZE * 2)
    expect(result.current.hasMore).toBe(false)
  })

  it('reveals loaded rows before asking the network for more', async () => {
    // Three windows' worth in the first page, so the first two clicks are free.
    const loaded = TIMELINE_WINDOW_SIZE * 3
    const { result, queryFn } = renderFeed([
      page(events(loaded), '1'),
      page(events(10, loaded)),
    ])

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(queryFn).toHaveBeenCalledOnce()
    expect(result.current.actions).toHaveLength(TIMELINE_WINDOW_SIZE)

    // Loaded rows are still hidden, so this click costs no request.
    act(() => result.current.loadMore())
    expect(result.current.actions).toHaveLength(TIMELINE_WINDOW_SIZE * 2)
    expect(queryFn).toHaveBeenCalledOnce()

    // The window has now run past everything loaded — one short of the page,
    // whose boundary transaction is trimmed rather than split across the two —
    // so the next page is worth fetching.
    act(() => result.current.loadMore())
    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(result.current.actions).toHaveLength(TIMELINE_WINDOW_SIZE * 3),
    )
  })

  it('shows more actions on each click when one action fills the window', async () => {
    const bulk = events(TIMELINE_WINDOW_SIZE * 2).map((event, index) => ({
      ...event,
      transactionHash: `0x${'0'.repeat(39)}f` as const,
      blockNumber: 2000,
      logIndex: index,
      timestamp: 2000,
    }))
    const { result } = renderFeed([
      page([...bulk, ...events(TIMELINE_WINDOW_SIZE * 2, bulk.length)]),
    ])

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.actions).toHaveLength(1)

    act(() => result.current.loadMore())
    expect(result.current.actions).toHaveLength(1 + TIMELINE_WINDOW_SIZE)
  })

  it('closes a widened window when the feed changes subject', async () => {
    // These surfaces are reused across subjects — one registry page navigating
    // to another — so a window widened on the last one must not carry over.
    const { result, rerender } = renderFeed([
      page(events(TIMELINE_WINDOW_SIZE * 2)),
    ])

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    act(() => result.current.loadMore())
    expect(result.current.actions).toHaveLength(TIMELINE_WINDOW_SIZE * 2)

    rerender({ subject: 'b' })
    await waitFor(() =>
      expect(result.current.actions).toHaveLength(TIMELINE_WINDOW_SIZE),
    )
  })
})
