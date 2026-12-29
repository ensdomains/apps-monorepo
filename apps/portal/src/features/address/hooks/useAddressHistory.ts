import {
  type HistoryEvent,
  type IndexerReadError,
  readAllItems,
  readAllNames,
  retryStaleRead,
} from '@ens-apps/indexer/reads'
import { TaggedError } from '@ens-apps/utils/neverthrow'
import {
  resultInfiniteQueryOptions,
  resultQueryOptions,
} from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import { okAsync } from 'neverthrow'
import type { Address } from 'viem'
import { dropUnassignedRecords } from '@/features/history/assignedResolvers'
import { indexer } from '@/lib/indexer'
import {
  flattenHistoryData,
  historyEventLogId,
} from '@/utils/history/historyEventsToTableEvents'
import { mergeRegistrationTwins } from '@/utils/history/registrationTwins'
import {
  type AddressHistoryEvent,
  type AddressNameHistory,
  groupAddressHistoryByName,
} from '@/utils/history/transformAddressHistory'
import {
  belongsToHeldRoot,
  heldRegistrarNames,
  selectAcquiredNames,
} from '../nameAttribution'

class GetAddressHistoryError extends TaggedError('GetAddressHistoryError')<{
  cause: IndexerReadError
}> {}

type GetAddressHistoryParameters = {
  readonly address: Address
  /** Rows per page of the recent-history teaser. */
  readonly pageSize: number
}

const toError = (cause: IndexerReadError) =>
  new GetAddressHistoryError({ cause })

const readHistoryPage = (
  address: Address,
  pageSize: number,
  cursor: string | undefined,
  signal: AbortSignal | undefined,
  teaserRoots?: ReadonlySet<string>,
) =>
  indexer
    .getAddressHistory(
      {
        address: address.toLowerCase() as Address,
        order: 'desc',
        pageSize,
        ...(cursor && { cursor }),
      },
      { signal },
    )
    .andThen((page) =>
      dropUnassignedRecords(
        teaserRoots
          ? page.items.filter(
              (row) =>
                row.type !== 'record' ||
                !row.name ||
                belongsToHeldRoot(row.name, teaserRoots),
            )
          : page.items,
        signal,
      ).map((items) => ({
        ...page,
        items,
      })),
    )

/**
 * The names the address holds the token of, from a `relation=owner` names read:
 * `owner` is the token holder (BaseRegistrar, NameWrapper or ENSv2 token; the
 * registry owner only for a tokenless subname, which `attributeName` never
 * treats as a root). A `manager` relation alone is the registry controller,
 * which any parent owner can assign, so it does not count.
 */
const readHeldNames = (address: Address, signal: AbortSignal | undefined) =>
  readAllNames(
    indexer.getNamesForAddress,
    { address, relations: ['owner'] },
    { signal },
  )
    .map((names) => new Set(names.map(({ name }) => name)))
    .mapErr(toError)

const toEvent = (row: HistoryEvent): AddressHistoryEvent[] => {
  const timestamp = row.timestamp && Math.floor(row.timestamp.getTime() / 1000)
  // A state-derived row has no transaction for the table to group under.
  if (!row.transactionHash || row.blockNumber === null || !timestamp) return []
  return [
    {
      id: historyEventLogId(row),
      transactionHash: row.transactionHash,
      blockNumber: row.blockNumber,
      name: row.name ?? '',
      type: row.kind ?? row.type,
      timestamp,
      data: flattenHistoryData(row.data),
    },
  ]
}

/**
 * An address's history rows grouped by name, ENSv1 and ENSv2 alike.
 *
 * Grouped rather than flat because whether a name's history is the address's
 * own is decided per name (see `nameAttribution.ts`), and that needs each
 * name's provenance: `registrarHolder` is the address when it holds the name's
 * token, read from the names list since history rows carry no relations.
 */
export const toAddressNameHistory = (
  address: Address,
  rows: readonly HistoryEvent[],
  heldNames: ReadonlySet<string>,
): AddressNameHistory[] => {
  const byName = new Map<string, AddressHistoryEvent[]>()
  // One row per registration, so its charge is stated once.
  for (const row of mergeRegistrationTwins(rows)) {
    const events = toEvent(row)
    if (events.length === 0) continue
    const key = row.name ?? ''
    byName.set(key, [...(byName.get(key) ?? []), ...events])
  }
  return [...byName].map(([name, events]) => ({
    // A record write the indexer could not attribute to a name has none.
    name: name || null,
    registrarHolder: name && heldNames.has(name) ? address : null,
    events,
  }))
}

const getAddressHistoryQueryKey = createQueryKey<
  'get-address-history',
  GetAddressHistoryParameters
>('get-address-history')

// Bound automatic lookahead on the overview; full history pages on demand.
const MAX_TEASER_PAGES = 3

/** The newest `pageSize` rows of an address's history, for the overview teaser. */
export const getAddressHistoryQueryOptions = (
  params: GetAddressHistoryParameters,
) =>
  resultQueryOptions({
    queryKey: getAddressHistoryQueryKey(params),
    queryFn: ({ queryKey: [, { address, pageSize }], signal }) =>
      readHeldNames(address, signal).andThen((heldNames) => {
        const roots = heldRegistrarNames([], address, heldNames)
        if (roots.size === 0)
          return okAsync({
            history: [] as readonly AddressNameHistory[],
            heldNames,
          })
        let pagesRead = 0
        return readAllItems(
          (cursor, requestSignal) =>
            readHistoryPage(
              address,
              cursor ? ADDRESS_HISTORY_PAGE_SIZE : pageSize,
              cursor,
              requestSignal,
              roots,
            ).map(({ items, nextCursor }) => {
              // A stale cursor can restart the scan from page one.
              pagesRead = cursor === undefined ? 1 : pagesRead + 1
              const history = toAddressNameHistory(address, items, heldNames)
              const acquired = selectAcquiredNames(
                groupAddressHistoryByName(history),
                address,
                undefined,
                heldNames,
              )
              return {
                items: acquired.length ? history : [],
                nextCursor: pagesRead < MAX_TEASER_PAGES ? nextCursor : null,
                totalCount: null,
              }
            }),
          // Keep the first visible batch, following cursors only while nothing can render.
          { limit: 0, signal },
        )
          .mapErr(toError)
          .map((history) => ({ history, heldNames }))
      }),
  })

const txOf = (row: HistoryEvent): string | null =>
  row.transactionHash?.toLowerCase() ?? null

/**
 * How many of `rows` (newest first) to show for a window of `window`, so no
 * transaction is split: a cut inside one takes the rest of it, and the last
 * loaded one, which may continue on the next page while `hasMore`, waits for
 * it. A registration's twin rows sit in one transaction, so they stay together.
 */
export const countWholeTransactions = (
  rows: readonly HistoryEvent[],
  window: number,
  hasMore: boolean,
): number => {
  let end = Math.min(window, rows.length)
  const last = end > 0 ? txOf(rows[end - 1]) : null
  if (last !== null)
    while (end < rows.length && txOf(rows[end]) === last) end += 1
  if (end < rows.length || !hasMore || last === null) return end
  let start = end
  while (start > 0 && txOf(rows[start - 1]) === last) start -= 1
  // One transaction larger than the whole read is shown as it is.
  return start > 0 ? start : end
}

export const ADDRESS_HISTORY_PAGE_SIZE = 100

export type AddressHistoryPage = {
  readonly rows: readonly HistoryEvent[]
  readonly nextCursor: string | null
}

const getAddressHistoryPagesQueryKey = createQueryKey<
  'get-address-history-pages',
  { readonly address: Address }
>('get-address-history-pages')

/** One indexer stream over every name the address owns, manages or holds a role on, a page at a time. */
export const getAddressHistoryPagesQueryOptions = (params: {
  readonly address: Address
}) =>
  resultInfiniteQueryOptions({
    queryKey: getAddressHistoryPagesQueryKey(params),
    queryFn: ({ queryKey: [, { address }], pageParam, signal }) =>
      retryStaleRead(
        (requestSignal) =>
          readHistoryPage(
            address,
            ADDRESS_HISTORY_PAGE_SIZE,
            pageParam,
            requestSignal,
          ),
        { signal },
      )
        .map(
          ({ items, nextCursor }): AddressHistoryPage => ({
            rows: items,
            nextCursor,
          }),
        )
        .mapErr(toError),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: AddressHistoryPage) =>
      last.nextCursor ?? undefined,
  })

const getAddressHeldNamesQueryKey = createQueryKey<
  'get-address-held-names',
  { readonly address: Address }
>('get-address-held-names')

export const getAddressHeldNamesQueryOptions = (params: {
  readonly address: Address
}) =>
  resultQueryOptions({
    queryKey: getAddressHeldNamesQueryKey(params),
    queryFn: ({ queryKey: [, { address }], signal }) =>
      readHeldNames(address, signal),
  })
