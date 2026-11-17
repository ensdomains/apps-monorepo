import { errAsync, okAsync } from 'neverthrow'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./indexer.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./indexer.js')>()),
  fetchExpiringNamesPage: vi.fn(),
}))

import {
  type ExpiringName,
  type ExpiringNamesPage,
  type ExpiringNamesQuery,
  fetchExpiringNamesPage,
  IndexerRequestError,
  PAGE_SIZE,
} from './indexer.js'
import {
  fetchSweep,
  MAX_PAGES_PER_READ,
  mergeWindows,
  type StageWindow,
} from './page.js'
import { STAGES } from './stages.js'

const ENV = {} as CloudflareBindings
const INDEXED_AT = 1_700_000_000

const stage = (id: (typeof STAGES)[number]['id']) => {
  const value = STAGES.find((candidate) => candidate.id === id)
  if (!value) throw new Error(`Missing stage: ${id}`)
  return value
}

const window = (
  id: (typeof STAGES)[number]['id'],
  cursor: number,
  upperBound: number,
): StageWindow => ({ stage: stage(id), cursor, upperBound })

const held = (name: string, expiryDate: number): ExpiringName => ({
  name,
  expiryDate,
  registrationStatus: 'active',
  hasV2Grace: true,
})

/** A registration whose renewal grace has ended. */
const expiredRelease = (name: string, expiryDate: number): ExpiringName => ({
  name,
  expiryDate,
  registrationStatus: 'released',
  hasV2Grace: true,
  releaseKind: 'expired',
})

const page = (
  names: readonly ExpiringName[],
  nextCursor: string | null = null,
  indexedAtSec = INDEXED_AT,
): ExpiringNamesPage => ({ names, nextCursor, indexedAtSec })

/** Answers ordered pages within the requested bounds, with a cursor per walk. */
const serveIndex = (names: readonly ExpiringName[]) =>
  vi
    .mocked(fetchExpiringNamesPage)
    .mockImplementation((query: ExpiringNamesQuery) => {
      const rows = names
        .filter(({ expiryDate }) =>
          query.windows.some(
            ({ from, to }) => expiryDate >= from && expiryDate <= to,
          ),
        )
        .toSorted(
          (left, right) =>
            left.expiryDate - right.expiryDate ||
            left.name.localeCompare(right.name),
        )
      const start = Number(query.pageCursor ?? 0)
      const end = start + PAGE_SIZE
      return okAsync(
        page(rows.slice(start, end), end < rows.length ? String(end) : null),
      )
    })

const fullPageAt = (expiryDate: number, prefix: string) =>
  Array.from({ length: PAGE_SIZE }, (_, index) =>
    held(`${prefix}-${index}.eth`, expiryDate),
  )

const namesOf = (
  result: Awaited<ReturnType<typeof fetchSweep>>,
  id: (typeof STAGES)[number]['id'],
) =>
  result
    ._unsafeUnwrap()
    .pages.get(id)
    ?.domains.map(({ name }) => name)

describe('mergeWindows', () => {
  it('joins windows that overlap or touch and keeps the rest apart', () => {
    expect(
      mergeWindows([
        window('expiry-7d', 200, 300),
        window('expiry-1d', 100, 200),
        window('expiry-30d', 900, 1000),
      ]),
    ).toEqual([
      { from: 100, to: 300 },
      { from: 900, to: 1000 },
    ])
  })
})

describe('fetchSweep', () => {
  beforeEach(() => {
    vi.mocked(fetchExpiringNamesPage).mockReset()
    vi.mocked(fetchExpiringNamesPage).mockReturnValue(okAsync(page([])))
  })

  it('reads every open stage window in one multi-window walk and splits the rows by stage', async () => {
    serveIndex([
      held('one-day.eth', 150),
      held('thirty-day.eth', 950),
      held('between.eth', 500),
    ])

    const result = await fetchSweep({
      env: ENV,
      windows: [window('expiry-1d', 100, 200), window('expiry-30d', 900, 1000)],
    })

    expect(fetchExpiringNamesPage).toHaveBeenCalledTimes(1)
    expect(fetchExpiringNamesPage).toHaveBeenCalledWith(
      expect.objectContaining({
        windows: [
          { from: 101, to: 200 },
          { from: 901, to: 1000 },
        ],
      }),
    )
    expect(namesOf(result, 'expiry-1d')).toEqual(['one-day.eth'])
    expect(namesOf(result, 'expiry-30d')).toEqual(['thirty-day.eth'])
  })

  it('places a name exactly at the window end inside it, so no boundary is skipped', async () => {
    serveIndex([held('edge.eth', 200), held('next.eth', 201)])

    const result = await fetchSweep({
      env: ENV,
      windows: [window('expiry-30d', 100, 200)],
    })

    expect(namesOf(result, 'expiry-30d')).toEqual(['edge.eth'])
    expect(result._unsafeUnwrap().pages.get('expiry-30d')?.cursorEnd).toBe(200)
  })

  it.each([
    { id: 'expiry-7d', kept: ['held.eth', 'relisted.eth'] },
    { id: 'grace-1d', kept: ['in-grace.eth'] },
    { id: 'premium-start', kept: ['expired.eth'] },
  ] as const)(
    'notifies the rows each phase allows: $id',
    async ({ id, kept }) => {
      serveIndex([
        held('held.eth', 10_000_050),
        { ...held('relisted.eth', 10_000_055), releaseKind: 'unregistered' },
        expiredRelease('expired.eth', 10_000_060),
        { ...held('in-grace.eth', 10_000_065), registrationStatus: 'expired' },
        {
          name: 'unregistered.eth',
          expiryDate: 10_000_070,
          registrationStatus: 'released',
          hasV2Grace: true,
          releaseKind: 'unregistered',
        },
        {
          name: 'never.eth',
          expiryDate: 10_000_080,
          registrationStatus: 'unregistered',
          hasV2Grace: true,
        },
        {
          name: 'unreserved-v1.eth',
          expiryDate: 10_000_090,
          registrationStatus: 'active',
          hasV2Grace: false,
        },
      ])

      const result = await fetchSweep({
        env: ENV,
        windows: [window(id, 10_000_000, 10_000_100)],
      })

      expect(namesOf(result, id)).toEqual(kept)
    },
  )

  it('moves an empty window to its end', async () => {
    const result = await fetchSweep({
      env: ENV,
      windows: [window('expiry-7d', 100, 200)],
    })

    expect(result._unsafeUnwrap().pages.get('expiry-7d')).toEqual({
      domains: [],
      cursorEnd: 200,
      hasMore: false,
    })
  })

  it('stops the window it ran out of pages in, and completes an unreached window', async () => {
    for (let read = 0; read < MAX_PAGES_PER_READ; read++) {
      vi.mocked(fetchExpiringNamesPage).mockReturnValueOnce(
        okAsync(page(fullPageAt(110 + read, `p${read}`), `c${read + 1}`)),
      )
    }

    const result = await fetchSweep({
      env: ENV,
      windows: [window('expiry-1d', 100, 200), window('expiry-30d', 900, 1000)],
    })

    const lastSecond = 110 + MAX_PAGES_PER_READ - 1
    const first = result._unsafeUnwrap().pages.get('expiry-1d')
    expect(first?.cursorEnd).toBe(lastSecond - 1)
    expect(first?.hasMore).toBe(true)
    expect(first?.domains).toHaveLength(PAGE_SIZE * (MAX_PAGES_PER_READ - 1))
    expect(result._unsafeUnwrap().pages.get('expiry-30d')).toEqual({
      domains: [],
      cursorEnd: 1000,
      hasMore: false,
    })
  })

  it('moves past one second that fills the page budget and reports the overflow', async () => {
    for (let read = 0; read < MAX_PAGES_PER_READ; read++) {
      vi.mocked(fetchExpiringNamesPage).mockReturnValueOnce(
        okAsync(page(fullPageAt(101, `p${read}`), `c${read + 1}`)),
      )
    }

    const result = await fetchSweep({
      env: ENV,
      windows: [window('expiry-30d', 100, 200)],
    })

    const read = result._unsafeUnwrap().pages.get('expiry-30d')
    expect(read?.cursorEnd).toBe(101)
    expect(read?.overflow).toEqual({
      expiryTimestamp: 101,
      processedCount: PAGE_SIZE * MAX_PAGES_PER_READ,
    })
  })

  it('completes a later window when earlier rows used the budget at its first second', async () => {
    for (let read = 0; read < MAX_PAGES_PER_READ - 1; read++) {
      vi.mocked(fetchExpiringNamesPage).mockReturnValueOnce(
        okAsync(page(fullPageAt(110 + read, `p${read}`), `c${read + 1}`)),
      )
    }
    vi.mocked(fetchExpiringNamesPage).mockReturnValueOnce(
      okAsync(page(fullPageAt(901, 'late'), 'more')),
    )

    const result = await fetchSweep({
      env: ENV,
      windows: [window('expiry-1d', 100, 200), window('expiry-30d', 900, 1000)],
    })

    expect(result._unsafeUnwrap().pages.get('expiry-1d')?.cursorEnd).toBe(200)
    expect(result._unsafeUnwrap().pages.get('expiry-30d')).toEqual({
      domains: [],
      cursorEnd: 1000,
      hasMore: false,
    })
  })

  it('reads a below-limit first second whole after earlier rows consume shared pages', async () => {
    const earlier = Array.from({ length: 1000 }, (_, index) =>
      held(`early-${index}.eth`, 150),
    )
    const crowd = Array.from({ length: 1500 }, (_, index) =>
      held(`crowd-${index}.eth`, 901),
    )
    serveIndex([...earlier, ...crowd])

    const result = (
      await fetchSweep({
        env: ENV,
        windows: [
          window('expiry-1d', 100, 200),
          window('expiry-30d', 900, 1000),
        ],
      })
    )._unsafeUnwrap()

    expect(result.pages.get('expiry-1d')?.domains).toHaveLength(1000)
    expect(result.pages.get('expiry-30d')).toEqual({
      domains: expect.arrayContaining(crowd),
      cursorEnd: 1000,
      hasMore: false,
    })
    expect(result.pages.get('expiry-30d')?.domains).toHaveLength(1500)
    expect(fetchExpiringNamesPage).toHaveBeenCalledTimes(18)
  })

  it.each([2000, 2001])(
    'preserves the complete/overflow distinction for %i names in a dedicated second',
    async (count) => {
      const earlier = Array.from({ length: 2001 }, (_, index) =>
        held(`early-${index}.eth`, 101),
      )
      const crowd = Array.from({ length: count }, (_, index) =>
        held(`crowd-${index}.eth`, 901),
      )
      serveIndex([...earlier, ...crowd, held('outside.eth', 1001)])

      const result = (
        await fetchSweep({
          env: ENV,
          windows: [
            window('expiry-1d', 100, 200),
            window('expiry-30d', 900, 1000),
            window('expiry-7d', 900, 950),
          ],
        })
      )._unsafeUnwrap()

      for (const id of ['expiry-30d', 'expiry-7d'] as const) {
        const read = result.pages.get(id)
        expect(read?.domains).toHaveLength(2000)
        expect(read?.cursorEnd).toBe(
          count === 2000 ? (id === 'expiry-30d' ? 1000 : 950) : 901,
        )
        expect(read?.hasMore).toBe(count > 2000)
        expect(read?.overflow).toEqual(
          count === 2000
            ? undefined
            : { expiryTimestamp: 901, processedCount: 2000 },
        )
      }
      expect(fetchExpiringNamesPage).toHaveBeenCalledTimes(30)
      expect(vi.mocked(fetchExpiringNamesPage).mock.calls[10]?.[0]).toEqual({
        env: ENV,
        label: 'the expiry sweep',
        windows: [{ from: 901, to: 1000 }],
      })
      expect(vi.mocked(fetchExpiringNamesPage).mock.calls[20]?.[0]).toEqual({
        env: ENV,
        label: 'the expiry sweep',
        windows: [{ from: 901, to: 950 }],
      })
    },
  )

  it('reports the oldest index position across pages', async () => {
    vi.mocked(fetchExpiringNamesPage)
      .mockReturnValueOnce(okAsync(page([held('a.eth', 150)], 'c1')))
      .mockReturnValueOnce(okAsync(page([], null, INDEXED_AT - 30)))

    const result = await fetchSweep({
      env: ENV,
      windows: [window('expiry-1d', 100, 200)],
    })

    expect(result._unsafeUnwrap().indexedAtSec).toBe(INDEXED_AT - 30)
  })

  it('fails the sweep when a read fails', async () => {
    const failure = new IndexerRequestError({
      message: 'rejected',
      cause: new Error('rejected'),
      attempt: 1,
    })
    vi.mocked(fetchExpiringNamesPage).mockReturnValueOnce(errAsync(failure))

    const result = await fetchSweep({
      env: ENV,
      windows: [window('expiry-30d', 100, 200)],
    })

    expect(result._unsafeUnwrapErr()).toBe(failure)
  })
})
