import { okAsync, ResultAsync } from 'neverthrow'
import type { Page } from '../reads/common.types'
import { IndexerReadError } from '../reads/errors'
import {
  type CursorRow,
  decodeMergeCursor,
  EMPTY_PAGE,
  encodeMergeCursor,
  type MergeCursor,
  mergePages,
  type SourcePage,
} from '../shared/merge'
import { type PagingStop, readAllPages } from '../shared/paging'
import type { Connection } from './zigens.types'

const DEFAULT_PAGE_SIZE = 50
// zigens rejects a page of full domain rows past its query-complexity budget.
export const MAX_PAGE_SIZE = 100
export const toPageSize = (pageSize: number | undefined) =>
  Math.min(pageSize ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE)

export const fromConnection = <Node, Item>(
  connection: Connection<Node>,
  toItem: (node: Node) => Item | null,
): SourcePage<Item> => ({
  rows: connection.edges.flatMap(({ cursor, node }): CursorRow<Item>[] => {
    const item = toItem(node)
    return item === null ? [] : [{ item, after: cursor }]
  }),
  hasMore: connection.pageInfo.hasNextPage,
  endCursor: connection.pageInfo.endCursor,
  totalCount: connection.totalCount,
})

/** A `first`/`skip` page; its cursors are row offsets. */
export const fromSkipPage = <Row, Item>(
  rows: readonly Row[],
  skip: number,
  pageSize: number,
  toItem: (row: Row) => Item | null,
): SourcePage<Item> => ({
  rows: rows.flatMap((row, index): CursorRow<Item>[] => {
    const item = toItem(row)
    return item === null ? [] : [{ item, after: String(skip + index + 1) }]
  }),
  hasMore: rows.length === pageSize,
  endCursor: rows.length > 0 ? String(skip + rows.length) : null,
  totalCount: null,
})

export const toSkip = (cursor: string | undefined) => {
  const skip = Number(cursor ?? 0)
  return Number.isSafeInteger(skip) && skip >= 0 ? skip : 0
}

// A source finished on an earlier page: its count is no longer known, so the merged total is too.
const EXHAUSTED_PAGE: SourcePage<never> = { ...EMPTY_PAGE, totalCount: null }

/** Reads from both sources where `cursor` left them, then merges the two pages; without `readSecond` the second source is empty. */
export const readMerged = <Item>({
  cursor,
  pageSize,
  readFirst,
  readSecond,
  compare,
  keyOf,
}: Readonly<{
  cursor: string | undefined
  pageSize: number
  readFirst: (
    cursor: string | undefined,
  ) => ResultAsync<SourcePage<Item>, IndexerReadError>
  readSecond?: (
    cursor: string | undefined,
  ) => ResultAsync<SourcePage<Item>, IndexerReadError>
  compare: (a: Item, b: Item) => number
  keyOf: (item: Item) => string
}>): ResultAsync<Page<Item>, IndexerReadError> =>
  decodeMergeCursor(cursor)
    .asyncAndThen((state: MergeCursor) =>
      ResultAsync.combine([
        state.first === null
          ? okAsync<SourcePage<Item>, IndexerReadError>(EXHAUSTED_PAGE)
          : readFirst(state.first),
        readSecond === undefined
          ? okAsync<SourcePage<Item>, IndexerReadError>(EMPTY_PAGE)
          : state.second === null
            ? okAsync<SourcePage<Item>, IndexerReadError>(EXHAUSTED_PAGE)
            : readSecond(state.second),
      ]).map(([first, second]) =>
        mergePages({ first, second, cursor: state, compare, keyOf, pageSize }),
      ),
    )
    .map((merged) => ({
      items: merged.items,
      nextCursor: merged.nextCursor && encodeMergeCursor(merged.nextCursor),
      totalCount: merged.totalCount,
    }))

export const toStopError = (reason: PagingStop) =>
  new IndexerReadError({
    kind: 'unavailable',
    message: `Paging stopped: ${reason}`,
    cause: reason,
  })

// zigens never answers stale.
export const isNeverStale = () => false

/** Every page of a zigens connection. */
export const readAllEdges = <Node>(
  readPage: (
    after: string | undefined,
    signal?: AbortSignal,
  ) => ResultAsync<Connection<Node>, IndexerReadError>,
  signal: AbortSignal | undefined,
) =>
  readAllPages({
    readPage: (cursor, pageSignal) =>
      readPage(cursor, pageSignal).map((connection) => ({
        rows: connection.edges.map(({ node }) => node),
        nextCursor: connection.pageInfo.hasNextPage
          ? connection.pageInfo.endCursor
          : null,
      })),
    isStaleError: isNeverStale,
    toStopError,
    signal,
  })

/** Every page of a zigens v1 list, which pages by `skip`. */
export const readAllSkipped = <Row>(
  readPage: (
    skip: number,
    first: number,
    signal?: AbortSignal,
  ) => ResultAsync<readonly Row[], IndexerReadError>,
  signal: AbortSignal | undefined,
) =>
  readAllPages({
    readPage: (cursor, pageSignal) => {
      const skip = toSkip(cursor)
      return readPage(skip, MAX_PAGE_SIZE, pageSignal).map((rows) => ({
        rows,
        nextCursor:
          rows.length === MAX_PAGE_SIZE ? String(skip + rows.length) : null,
      }))
    },
    isStaleError: isNeverStale,
    toStopError,
    signal,
  })
