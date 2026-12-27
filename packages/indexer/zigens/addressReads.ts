import {
  err,
  errAsync,
  ok,
  okAsync,
  type Result,
  ResultAsync,
} from 'neverthrow'
import type { IndexerClient } from '../reads/client.types'
import type { Page } from '../reads/common.types'
import { IndexerReadError } from '../reads/errors'
import { compareNamePositions } from '../reads/nameOrder'
import type {
  NameSummary,
  NamesForAddressQuery,
} from '../reads/namesForAddress.types'
import { EMPTY_PAGE, type SourcePage } from '../shared/merge'
import { readAllPages } from '../shared/paging'
import {
  isEth2ld,
  toUnixSeconds,
  V1_GRACE_SECONDS,
  V2_GRACE_SECONDS,
} from '../shared/values'
import type { DomainReaders, ReadContext } from './domains'
import {
  isChildOf,
  isLapsedInWindow,
  type Sorted,
  toOffsetPage,
  toOrder,
  toRelations,
  toSortedComparator,
  toV1SortKey,
  toV1Variables,
  toV2SortKey,
  toV2Terms,
  toV2Variables,
  ZIGENS_NAME_LIMIT,
} from './filters'
import { isStillHeld, toV2NameSummary, withReservation } from './names'
import {
  fromConnection,
  fromSkipPage,
  isNeverStale,
  MAX_PAGE_SIZE,
  readAllEdges,
  readAllSkipped,
  toPageSize,
  toSkip,
  toStopError,
} from './paging'
import * as V2 from './queries'
import { groupRoles, labelPowers } from './registry'
import { toV1NameSummary, toV1Relations } from './v1/names'
import * as V1 from './v1/queries'
import type { V1Domain } from './v1/types'
import type { Connection, RoleAssignment, V2Domain } from './zigens.types'

const namesOf = (domains: readonly Readonly<{ name: string | null }>[]) =>
  domains.flatMap(({ name }) => (name ? [name] : []))

type Candidate = Sorted<NameSummary>

const collectCandidates = (
  read: (
    cursor?: string,
  ) => ResultAsync<SourcePage<Candidate>, IndexerReadError>,
  signal?: AbortSignal,
) =>
  readAllPages({
    readPage: (cursor) =>
      read(cursor).map((page) => ({
        rows: page.rows.map(({ item }) => item),
        nextCursor: page.hasMore ? page.endCursor : null,
      })),
    isStaleError: isNeverStale,
    toStopError,
    signal,
  })

const position = ({ item }: Candidate) => ({
  name: item.name,
  key: item.namehash,
  servedExpiry: item.servedExpiry,
  createdAt: item.createdAt && toUnixSeconds(item.createdAt),
})

// Exact totals and dashboard cutoffs need the filtered union in served order, not source order.
const orderedPage = (
  sources: readonly (readonly Candidate[])[],
  query: NamesForAddressQuery,
): Result<Page<Candidate>, IndexerReadError> => {
  const { sort, order } = toOrder(query)
  const compare = compareNamePositions(
    sort === 'registered' ? 'created' : sort,
    order,
  )
  const distinct = new Map<string, Candidate>()
  for (const row of sources.flat()) {
    const key =
      query.distinctBy === 'registration'
        ? `${row.item.protocol}:${row.item.namehash}`
        : row.item.namehash
    if (!distinct.has(key)) distinct.set(key, row)
  }
  const rows = [...distinct.values()].sort(
    sort === 'registered'
      ? toSortedComparator(query)
      : (a, b) => compare(position(a), position(b)),
  )
  const cursorOf = ({ item }: Candidate) =>
    `ordered:${sort}:${order}:${item.protocol}:${item.namehash}`
  const start =
    query.cursor === undefined
      ? 0
      : rows.findIndex((row) => cursorOf(row) === query.cursor) + 1
  if (query.cursor !== undefined && start === 0) {
    return err(
      new IndexerReadError({
        kind: 'rejected',
        message: 'Unknown ordered names cursor',
        cause: query.cursor,
      }),
    )
  }
  const items = rows.slice(start, start + toPageSize(query.pageSize))
  const last = items.at(-1)
  return ok({
    items,
    totalCount: rows.length,
    nextCursor:
      last && start + items.length < rows.length ? cursorOf(last) : null,
  })
}

export const addressReads = (
  { zigens, zigensV1, nameWrapper, now, bigname }: ReadContext,
  { readReservations }: DomainReaders,
): Pick<
  IndexerClient,
  'getNamesForAddress' | 'getGraceNames' | 'getLapsedNames'
> => {
  /** Names `account` holds an ENSv2 label role on, with its powers there. */
  const readRolePowers = (account: string, signal?: AbortSignal) =>
    readAllEdges(
      (after, pageSignal) =>
        zigens<{ roleConnection: Connection<RoleAssignment> }>(
          V2.ROLE_CONNECTION,
          { first: MAX_PAGE_SIZE, after, account: account.toLowerCase() },
          pageSignal,
        ).map(({ roleConnection }) => roleConnection),
      signal,
    ).map(groupRoles)

  const readV2NamePage = (
    query: NamesForAddressQuery,
    roles: ReadonlyMap<string, readonly RoleAssignment[]>,
    after: string | undefined,
    signal?: AbortSignal,
  ): ResultAsync<SourcePage<Sorted<NameSummary>>, IndexerReadError> => {
    const pageSize = toPageSize(query.pageSize)
    const roleNames = [...roles.keys()]
    const terms = toV2Terms(query, roleNames)
    if (query.protocol === 'v1' || terms.length === 0) {
      return okAsync(EMPTY_PAGE)
    }
    const toRow = (domain: V2Domain) => {
      if (query.parent && !isChildOf(domain.name ?? '', query.parent)) {
        return null
      }
      const name = domain.name ?? ''
      const powers = labelPowers(domain, roles.get(name) ?? [])
      const item = toV2NameSummary(domain, {
        address: query.address,
        now: now(),
        powersByName: new Map(powers.length ? [[name, powers]] : []),
        includeCounts: query.includeCounts,
        includeRoles: query.includeRoles,
      })
      return query.resolvesTo ||
        (isStillHeld(item) &&
          item.relations.some((relation) =>
            toRelations(query).includes(relation),
          ))
        ? { item, key: toV2SortKey(domain, query) }
        : null
    }
    const readConnection = (
      anyOf: typeof terms,
      cursor: string | undefined,
      first: number,
      pageSignal?: AbortSignal,
    ) =>
      zigens<{ domainConnection: Connection<V2Domain> }>(
        V2.domainConnectionQuery(query.includeCounts),
        toV2Variables(query, anyOf, cursor, first),
        pageSignal,
      ).map(({ domainConnection }) => domainConnection)
    if (roleNames.length <= ZIGENS_NAME_LIMIT) {
      return readConnection(terms, after, pageSize, signal).map((connection) =>
        fromConnection(connection, toRow),
      )
    }
    // Too many role names for one filter: combine the terms before ordering the union.
    return ResultAsync.combine(
      terms.map((term) =>
        readAllEdges(
          (cursor, pageSignal) =>
            readConnection([term], cursor, MAX_PAGE_SIZE, pageSignal),
          signal,
        ),
      ),
    ).map((lists) => {
      const rows = lists.flatMap((list) =>
        list.flatMap((domain) => toRow(domain) ?? []),
      )
      return toOffsetPage(rows, after, rows.length)
    })
  }

  const readV1NamePage = (
    query: NamesForAddressQuery,
    cursor: string | undefined,
    signal?: AbortSignal,
  ) => {
    const pageSize = toPageSize(query.pageSize)
    const skip = toSkip(cursor)
    const variables = toV1Variables(query, skip, pageSize, {
      now: now(),
      nameWrapper,
    })
    if (query.protocol === 'v2' || variables === null) {
      return okAsync<SourcePage<Sorted<NameSummary>>, IndexerReadError>(
        EMPTY_PAGE,
      )
    }
    const relations = toRelations(query)
    const matches = (domain: V1Domain) =>
      (query.parent === undefined ||
        isChildOf(domain.name ?? '', query.parent)) &&
      (query.resolvesTo ||
        toV1Relations(domain, query.address, nameWrapper).some((relation) =>
          relations.includes(relation),
        ))
    return zigensV1<{ domains: readonly V1Domain[] }>(
      V1.domainsQuery(query.includeCounts),
      variables,
      signal,
    ).andThen(({ domains }) =>
      readReservations(namesOf(domains), signal).map((reservations) =>
        fromSkipPage(domains, skip, pageSize, (domain) => {
          if (matches(domain) === false) return null
          const item = withReservation(
            toV1NameSummary(domain, {
              address: query.address,
              now: now(),
              nameWrapper,
              includeCounts: query.includeCounts,
              includeRoles: query.includeRoles,
            }),
            reservations.get(domain.name ?? ''),
            now(),
          )
          return query.resolvesTo || isStillHeld(item)
            ? { item, key: toV1SortKey(domain, query) }
            : null
        }),
      ),
    )
  }

  return {
    getNamesForAddress: (query, options) => {
      const signal = options?.signal
      const needsRoles =
        !query.resolvesTo &&
        query.protocol !== 'v1' &&
        (toRelations(query).includes('role_holder') || !!query.includeRoles)
      const rolePowers = needsRoles
        ? readRolePowers(query.address, signal)
        : okAsync<
            ReadonlyMap<string, readonly RoleAssignment[]>,
            IndexerReadError
          >(new Map())
      if (
        query.resolvesTo &&
        query.coinType !== undefined &&
        query.coinType !== 60
      ) {
        if (query.coinType === 'evm' && bigname) {
          return bigname.getNamesForAddress(query, options)
        }
        return errAsync(
          new IndexerReadError({
            kind: query.coinType === 'evm' ? 'unsupported' : 'rejected',
            message: 'Only ETH address records can be matched',
            cause: query.coinType,
          }),
        )
      }
      return rolePowers.andThen((roles) => {
        const batch = { ...query, pageSize: MAX_PAGE_SIZE }
        const pages = ResultAsync.combine([
          collectCandidates(
            (after) => readV2NamePage(batch, roles, after, signal),
            signal,
          ),
          collectCandidates(
            (cursor) => readV1NamePage(batch, cursor, signal),
            signal,
          ),
        ]).andThen((sources) => orderedPage(sources, query))
        return pages.map((page) => ({
          ...page,
          totalCount: query.includeTotal ? page.totalCount : null,
          items: query.resolvesTo
            ? page.items.map(({ item: summary }) => ({
                ...summary,
                resolvedCoinTypes: [60],
              }))
            : page.items.map(({ item }) => item),
        }))
      })
    },

    getGraceNames: ({ address, now: at }, options) => {
      const nowSeconds = toUnixSeconds(at)
      return readAllEdges(
        (after, signal) =>
          zigens<{ domainConnection: Connection<V2Domain> }>(
            V2.DOMAIN_CONNECTION,
            {
              where: {
                owner: address.toLowerCase(),
                name_ends_with: '.eth',
                // zigens takes unix seconds as a GraphQL Int.
                expiry_lte: Number(nowSeconds),
                expiry_gt: Number(nowSeconds - V2_GRACE_SECONDS),
                includeUnreachable: true,
              },
              first: MAX_PAGE_SIZE,
              after,
              orderBy: 'expiryDate',
              orderDirection: 'asc',
            },
            signal,
          ).map(({ domainConnection }) => domainConnection),
        options?.signal,
      ).map((domains) =>
        domains
          .filter((domain) => isEth2ld(domain.name ?? ''))
          .map((domain) =>
            toV2NameSummary(domain, {
              address,
              now: at,
              powersByName: new Map(),
            }),
          )
          .filter((summary) => summary.registrationStatus === 'expired')
          .map((summary) => ({ ...summary, relations: [] })),
      )
    },

    getLapsedNames: ({ address, now: at, since }, options) => {
      const signal = options?.signal
      const account = address.toLowerCase()
      const v2 = readAllEdges(
        (after, pageSignal) =>
          zigens<{ domainConnection: Connection<V2Domain> }>(
            V2.DOMAIN_CONNECTION,
            {
              where: {
                owner: account,
                name_ends_with: '.eth',
                // zigens takes unix seconds as a GraphQL Int.
                expiry_lte: Number(toUnixSeconds(at)),
                expiry_gt: Number(toUnixSeconds(since)),
                includeUnreachable: true,
              },
              first: MAX_PAGE_SIZE,
              after,
              orderBy: 'expiryDate',
              orderDirection: 'asc',
            },
            pageSignal,
          ).map(({ domainConnection }) => domainConnection),
        signal,
      ).map((domains) =>
        domains.map((domain) =>
          toV2NameSummary(domain, {
            address,
            now: at,
            powersByName: new Map(),
          }),
        ),
      )
      // A `.eth` 2LD's subgraph expiry is its lease plus the grace.
      const v1 = readAllSkipped(
        (skip, first, pageSignal) =>
          zigensV1<{ domains: readonly V1Domain[] }>(
            V1.DOMAINS,
            {
              where: {
                name_ends_with: '.eth',
                or: [{ registrant: account }, { wrappedOwner: account }],
                expiryDate_gt: Number(toUnixSeconds(since) + V1_GRACE_SECONDS),
                expiryDate_lte: Number(toUnixSeconds(at) + V1_GRACE_SECONDS),
                includeUnreachable: true,
              },
              first,
              skip,
              orderBy: 'expiryDate',
              orderDirection: 'asc',
            },
            pageSignal,
          ).map(({ domains }) => domains),
        signal,
      ).andThen((domains) =>
        readReservations(namesOf(domains), signal).map((reservations) =>
          domains.map((domain) =>
            withReservation(
              toV1NameSummary(domain, { address, now: at, nameWrapper }),
              reservations.get(domain.name ?? ''),
              at,
            ),
          ),
        ),
      )
      return ResultAsync.combine([v2, v1]).map((sources) =>
        sources
          .flat()
          .filter((summary) => isLapsedInWindow(summary, since, at))
          .map((summary) => ({ ...summary, relations: [] })),
      )
    },
  }
}
