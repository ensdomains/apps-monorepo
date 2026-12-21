import { errAsync, okAsync, ResultAsync } from 'neverthrow'
import { namehash } from 'viem'
import type { IndexerClient } from '../reads/client.types'
import type { Page } from '../reads/common.types'
import { IndexerReadError } from '../reads/errors'
import type { HistoryEvent, NameHistoryQuery } from '../reads/history.types'
import type { Subname, SubnamesQuery } from '../reads/names.types'
import type {
  NameSummary,
  NamesForAddressQuery,
} from '../reads/namesForAddress.types'
import type { ResolverOverview } from '../reads/registry.types'
import { createGraphqlTransport, type GraphqlRequest } from '../shared/graphql'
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
import {
  isEth2ld,
  secondsToDate,
  toAccount,
  toUnixSeconds,
  V1_GRACE_SECONDS,
  V2_GRACE_SECONDS,
} from '../shared/values'
import {
  isChildOf,
  isLapsedInWindow,
  type Sorted,
  toBatches,
  toOffsetPage,
  toRelations,
  toSortedComparator,
  toV1SortKey,
  toV1Variables,
  toV2SortKey,
  toV2Terms,
  toV2Variables,
  ZIGENS_NAME_LIMIT,
} from './filters'
import { type EventContext, toHistoryEvent, toZigensTypes } from './history'
import {
  addressRoleFilter,
  type HistoryFilter,
  isWithinHistoryFilter,
  type RegistrationAnchor,
  toEventsWhere,
  toEventWhere,
  toHistoryStart,
} from './historyFilters'
import {
  isRegisteredV2,
  isStillHeld,
  pickNameDetail,
  toV2NameSummary,
  toV2Subname,
  withReservation,
} from './names'
import * as V2 from './queries'
import { type ResolverRecords, toRecordKeys } from './records'
import {
  isIndexedResolver,
  toPowersByName,
  toRegistry,
  toRegistryLabel,
  toResolverLink,
  toResolverRoleGrant,
  toRootRoleGrant,
  toV2BoundName,
} from './registry'
import {
  toV1BoundName,
  toV1NameSummary,
  toV1Relations,
  toV1Subname,
} from './v1/names'
import * as V1 from './v1/queries'
import type { V1Domain } from './v1/types'
import type {
  Connection,
  RegistryRow,
  ResolverActivity,
  ResolverBinding,
  RoleAssignment,
  V2Domain,
  ZigensEvent,
} from './zigens.types'

export type ZigensIndexerOptions = Readonly<{
  /** zigens GraphQL, read for ENSv2. */
  zigensGraphql: string
  /** zigens GraphQL, read for ENSv1. */
  zigensV1Graphql: string
  chainId: number
  /** The chain's NameWrapper, which tells a wrapped ENSv1 name from a stale wrapper token. */
  nameWrapper: string
  fetch?: typeof fetch
  timeoutMs?: number
  /** The clock registration status is decided against. */
  now?: () => Date
}>

const DEFAULT_PAGE_SIZE = 50
// zigens rejects a page of full domain rows past its query-complexity budget.
const MAX_PAGE_SIZE = 100
const toPageSize = (pageSize: number | undefined) =>
  Math.min(pageSize ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE)

const fromConnection = <Node, Item>(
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
const fromSkipPage = <Row, Item>(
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

const toSkip = (cursor: string | undefined) => {
  const skip = Number(cursor ?? 0)
  return Number.isSafeInteger(skip) && skip >= 0 ? skip : 0
}

// A source finished on an earlier page: its count is no longer known, so the merged total is too.
const EXHAUSTED_PAGE: SourcePage<never> = { ...EMPTY_PAGE, totalCount: null }

/** Reads from both sources where `cursor` left them, then merges the two pages; without `readSecond` the second source is empty. */
const readMerged = <Item>({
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

const toStopError = (reason: PagingStop) =>
  new IndexerReadError({
    kind: 'unavailable',
    message: `Paging stopped: ${reason}`,
    cause: reason,
  })

// zigens never answers stale.
const isNeverStale = () => false

/** Every page of a zigens connection. */
const readAllEdges = <Node>(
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
const readAllSkipped = <Row>(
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

const namesOf = (domains: readonly Readonly<{ name: string | null }>[]) =>
  domains.flatMap(({ name }) => (name ? [name] : []))

const EMPTY_SUBNAMES: Page<Subname> = {
  items: [],
  nextCursor: null,
  totalCount: 0,
}

const isUnexpired = (subname: Subname, at: Date) =>
  subname.expiresAt === null || subname.expiresAt > at

const byBlock =
  (order: 'asc' | 'desc' | undefined) => (a: HistoryEvent, b: HistoryEvent) =>
    (order === 'asc' ? 1 : -1) * ((a.blockNumber ?? 0) - (b.blockNumber ?? 0))

// Adds subject terms to a filter, keeping a null that matches nothing.
const withWhere = (
  where: Readonly<Record<string, unknown>> | null,
  subject: Readonly<Record<string, unknown>>,
) => where && { ...subject, ...where }

const largeParentRegistrations = (domain: V1Domain | V2Domain) => {
  if ('subregistry' in domain) {
    return domain.subregistry
      ? {
          contractAddress: domain.subregistry.address,
          type_in: toZigensTypes(['registration']),
        }
      : null
  }
  // The ENSv1 registrar emits NameRegistered only for second-level .eth names.
  return domain.name === 'eth' ? { type: 'NameRegistered' } : null
}

const EMPTY_HISTORY: Page<HistoryEvent> = {
  items: [],
  nextCursor: null,
  totalCount: 0,
}

/** `IndexerClient` over both zigens deployments; a merged read fails if either source fails. */
export const createZigensIndexer = ({
  zigensGraphql,
  zigensV1Graphql,
  chainId,
  nameWrapper,
  fetch,
  timeoutMs,
  now = () => new Date(),
}: ZigensIndexerOptions): IndexerClient => {
  const zigens: GraphqlRequest = createGraphqlTransport({
    url: zigensGraphql,
    fetch,
    timeoutMs,
  })
  const zigensV1: GraphqlRequest = createGraphqlTransport({
    url: zigensV1Graphql,
    fetch,
    timeoutMs,
  })
  const eventContext = { chainId }

  // Full domain selections cost up to 28 units per row against a 10,000-unit budget.
  const readDomains = <Domain>(
    request: GraphqlRequest,
    document: string,
    names: readonly string[],
    signal?: AbortSignal,
  ) =>
    ResultAsync.combine(
      toBatches(names, 300).map((batch) =>
        request<{ domains: readonly Domain[] }>(
          document,
          { names: batch, first: batch.length },
          signal,
        ).map(({ domains }) => domains),
      ),
    ).map((batches) => batches.flat())

  const readV2Domains = (names: readonly string[], signal?: AbortSignal) =>
    readDomains<V2Domain>(zigens, V2.DOMAINS_BY_NAMES, names, signal).map(
      (domains) => domains.filter((domain) => domain.protocol === 'v2'),
    )

  const readV1Domains = (names: readonly string[], signal?: AbortSignal) =>
    readDomains<V1Domain>(zigensV1, V1.DOMAINS_BY_NAMES, names, signal)

  /** ENSv2 rows of these names, reservations of ENSv1 names included, by name. */
  const readReservations = (names: readonly string[], signal?: AbortSignal) =>
    readV2Domains(names, signal).map(
      (domains) =>
        new Map(domains.map((domain) => [domain.name ?? '', domain])),
    )

  const readNames = (names: readonly string[], signal?: AbortSignal) =>
    ResultAsync.combine([
      readV2Domains(names, signal),
      readV1Domains(names, signal),
    ]).map(([v2, v1]) =>
      names.map((name) =>
        pickNameDetail(
          v2.find((domain) => domain.name === name),
          v1.find((domain) => domain.name === name),
          { now: now(), nameWrapper },
        ),
      ),
    )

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
    ).map(toPowersByName)

  const readV2NamePage = (
    query: NamesForAddressQuery,
    powersByName: ReadonlyMap<string, readonly string[]>,
    after: string | undefined,
    signal?: AbortSignal,
  ): ResultAsync<SourcePage<Sorted<NameSummary>>, IndexerReadError> => {
    const pageSize = toPageSize(query.pageSize)
    const roleNames = [...powersByName.keys()]
    const terms = toV2Terms(query, roleNames)
    if (query.protocol === 'v1' || terms.length === 0) {
      return okAsync(EMPTY_PAGE)
    }
    const toRow = (domain: V2Domain) => {
      if (query.parent && !isChildOf(domain.name ?? '', query.parent)) {
        return null
      }
      const item = toV2NameSummary(domain, {
        address: query.address,
        now: now(),
        powersByName,
        includeCounts: query.includeCounts,
        includeRoles: query.includeRoles,
      })
      return query.resolvesTo || isStillHeld(item)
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
        V2.DOMAIN_CONNECTION,
        toV2Variables(query, anyOf, cursor, first),
        pageSignal,
      ).map(({ domainConnection }) => domainConnection)
    if (roleNames.length <= ZIGENS_NAME_LIMIT) {
      return readConnection(terms, after, pageSize, signal).map((connection) =>
        fromConnection(connection, toRow),
      )
    }
    // Too many role names for one filter: read each term in full, then page the union.
    return ResultAsync.combine(
      terms.map((term) =>
        readAllEdges(
          (cursor, pageSignal) =>
            readConnection([term], cursor, MAX_PAGE_SIZE, pageSignal),
          signal,
        ),
      ),
    ).map((lists) =>
      toOffsetPage(
        [...new Map(lists.flat().map((domain) => [domain.id, domain])).values()]
          .flatMap((domain) => toRow(domain) ?? [])
          .sort(toSortedComparator(query)),
        after,
        pageSize,
      ),
    )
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
      V1.DOMAINS,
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

  const readRoleRegistries = (
    request: GraphqlRequest,
    connection: Connection<ZigensEvent>,
    signal?: AbortSignal,
  ) => {
    const emitters = new Set(
      connection.edges
        .filter(({ node }) => node.type === 'EACRolesChanged')
        .map(({ node }) => node.contractAddress.toLowerCase()),
    )
    return ResultAsync.combine(
      toBatches([...emitters], 20).map((batch) => {
        const { query, variables } = V2.roleEmitters(batch)
        return request<Record<string, { address: string } | null>>(
          query,
          variables,
          signal,
        ).map((rows) =>
          Object.values(rows).flatMap((row) =>
            row ? [row.address.toLowerCase()] : [],
          ),
        )
      }),
    ).map((batches) => new Set(batches.flat()))
  }

  const readEvents = (
    protocol: 'v1' | 'v2',
    where: Readonly<Record<string, unknown>> | null,
    order: 'asc' | 'desc' | undefined,
    after: string | undefined,
    pageSize: number,
    context: Omit<EventContext, 'roleContract'>,
    signal?: AbortSignal,
  ): ResultAsync<SourcePage<HistoryEvent>, IndexerReadError> => {
    if (where === null) return okAsync(EMPTY_PAGE)
    const request = protocol === 'v1' ? zigensV1 : zigens
    const roles = protocol === 'v2' ? addressRoleFilter(where) : null
    return request<{ eventConnection: Connection<ZigensEvent> }>(
      V2.EVENT_CONNECTION,
      {
        where: { ...(roles?.where ?? where), protocol },
        first: roles ? MAX_PAGE_SIZE : pageSize,
        after,
        orderDirection: order ?? 'desc',
      },
      signal,
    )
      .map(
        ({ eventConnection }) =>
          roles?.select(eventConnection) ?? eventConnection,
      )
      .andThen((eventConnection) =>
        readRoleRegistries(request, eventConnection, signal).map((registries) =>
          fromConnection(eventConnection, (event) =>
            toHistoryEvent(event, {
              ...context,
              protocol,
              roleContract: registries.has(event.contractAddress.toLowerCase())
                ? 'registry'
                : 'resolver',
            }),
          ),
        ),
      )
  }

  const readHistoryChildren = (
    protocol: 'v1' | 'v2',
    id: string,
    signal?: AbortSignal,
  ) => {
    const request = protocol === 'v1' ? zigensV1 : zigens
    type Child = Pick<V2Domain, 'id' | 'name'>
    return request<{ domain: { subdomains: readonly Child[] } | null }>(
      V2.HISTORY_CHILDREN,
      { id, first: MAX_PAGE_SIZE },
      signal,
    ).map(({ domain }) => domain?.subdomains ?? [])
  }

  const readNameEvents = (
    query: NameHistoryQuery,
    protocol: 'v1' | 'v2',
    domain: V1Domain | V2Domain | undefined,
    after: string | undefined,
    signal?: AbortSignal,
  ) => {
    const base = toEventWhere(query)
    if (domain === undefined || base === null)
      return okAsync<SourcePage<HistoryEvent>, IndexerReadError>(EMPTY_PAGE)
    const parent = { namehash: domain.id }
    const read = (
      subject: Readonly<Record<string, unknown>>,
      context: Omit<EventContext, 'roleContract'>,
    ) =>
      readEvents(
        protocol,
        { ...base, ...subject },
        query.order,
        after,
        toPageSize(query.pageSize),
        context,
        signal,
      )
    const registrations = toZigensTypes(['registration'])
    if (
      query.includeChildRegistrations !== true ||
      domain.subdomainCount === 0 ||
      base.type_in?.every((type) => registrations.includes(type) === false)
    ) {
      return read(parent, eventContext)
    }
    // Large parents need a single emitter filter rather than an unbounded list of hashes.
    if (domain.subdomainCount > MAX_PAGE_SIZE) {
      const childScope = largeParentRegistrations(domain)
      return childScope === null
        ? read(parent, eventContext)
        : read(
            { or: [parent, childScope] },
            {
              ...eventContext,
              children: { parent: query.name, parentHash: domain.id },
            },
          ).map((page) =>
            protocol === 'v2' ? { ...page, totalCount: null } : page,
          )
    }
    // Keep parent and child rows on one server cursor per protocol.
    return readHistoryChildren(protocol, domain.id, signal).andThen(
      (children) =>
        read(
          {
            or: [
              parent,
              ...children.map(({ id }) => ({
                namehash: id,
                type_in: registrations,
              })),
            ],
          },
          {
            ...eventContext,
            children: {
              parent: query.name,
              parentHash: domain.id,
              names: new Map(children.map(({ id, name }) => [id, name])),
            },
          },
        ),
    )
  }

  const readV2Subnames = (
    subregistry: string,
    { includeExpired, includeCounts, pageSize, cursor }: SubnamesQuery,
    signal?: AbortSignal,
  ) =>
    zigens<{ registry: { labelConnection: Connection<V2Domain> } | null }>(
      V2.REGISTRY_LABELS,
      {
        address: subregistry,
        where: includeExpired ? { includeUnreachable: true } : {},
        first: toPageSize(pageSize),
        after: cursor,
        orderBy: 'name',
        orderDirection: 'asc',
      },
      signal,
    ).map(({ registry }): Page<Subname> => {
      const connection = registry?.labelConnection
      const at = now()
      return {
        // zigens cannot filter for "no expiry or not yet expired", so expired rows go here.
        items: (connection?.edges ?? [])
          .map(({ node }) => toV2Subname(node, { now: at, includeCounts }))
          .filter((subname) => includeExpired || isUnexpired(subname, at)),
        nextCursor: connection?.pageInfo.hasNextPage
          ? connection.pageInfo.endCursor
          : null,
        totalCount: connection?.totalCount ?? null,
      }
    })

  const readV1Subnames = (
    parent: V1Domain,
    { includeExpired, includeCounts, pageSize, cursor }: SubnamesQuery,
    signal?: AbortSignal,
  ) => {
    const size = toPageSize(pageSize)
    const skip = toSkip(cursor)
    const at = now()
    return zigensV1<{ domain: { subdomains: readonly V1Domain[] } | null }>(
      V1.SUBDOMAINS,
      { id: parent.id, first: size, skip },
      signal,
    ).map(({ domain }): Page<Subname> => {
      const children = domain?.subdomains ?? []
      return {
        items: children
          .map((child) =>
            toV1Subname(child, { now: at, nameWrapper, includeCounts }),
          )
          .filter((child) => includeExpired || isUnexpired(child, at)),
        nextCursor: children.length === size ? String(skip + size) : null,
        totalCount: includeExpired ? parent.subdomainCount : null,
      }
    })
  }

  const filterHistory = (
    page: Page<HistoryEvent>,
    filter: HistoryFilter,
  ): Page<HistoryEvent> => ({
    ...page,
    items: page.items.filter(isWithinHistoryFilter(filter)),
  })

  return {
    getNameDetail: ({ name }, options) =>
      readNames([name], options?.signal).map(([detail]) => detail ?? null),

    getNames: ({ names }, options) => readNames(names, options?.signal),

    getNamesForAddress: (query, options) => {
      const signal = options?.signal
      const needsRoles =
        !query.resolvesTo &&
        query.protocol !== 'v1' &&
        (toRelations(query).includes('role_holder') || !!query.includeRoles)
      const rolePowers = needsRoles
        ? readRolePowers(query.address, signal)
        : okAsync<ReadonlyMap<string, readonly string[]>, IndexerReadError>(
            new Map(),
          )
      if (
        query.resolvesTo &&
        query.coinType !== undefined &&
        query.coinType !== 60
      ) {
        return errAsync(
          new IndexerReadError({
            kind: query.coinType === 'evm' ? 'unsupported' : 'rejected',
            message: 'Only ETH address records can be matched',
            cause: query.coinType,
          }),
        )
      }
      return rolePowers.andThen((powersByName) =>
        readMerged({
          cursor: query.cursor,
          pageSize: toPageSize(query.pageSize),
          readFirst: (after) =>
            readV2NamePage(query, powersByName, after, signal),
          readSecond: (cursor) => readV1NamePage(query, cursor, signal),
          compare: toSortedComparator(query),
          keyOf: ({ item }) => item.namehash,
        }).map((page) => ({
          ...page,
          items: query.resolvesTo
            ? page.items.map(({ item: summary }) => ({
                ...summary,
                resolvedCoinTypes: [60],
              }))
            : page.items.map(({ item }) => item),
        })),
      )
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

    getSubnames: (query, options) =>
      ResultAsync.combine([
        readV2Domains([query.name], options?.signal),
        readV1Domains([query.name], options?.signal),
      ]).andThen(([[v2], [v1]]) => {
        if (v2 && isRegisteredV2(v2)) {
          return v2.subregistry
            ? readV2Subnames(v2.subregistry.address, query, options?.signal)
            : okAsync(EMPTY_SUBNAMES)
        }
        return v1
          ? readV1Subnames(v1, query, options?.signal)
          : okAsync(EMPTY_SUBNAMES)
      }),

    getRecordKeys: ({ name, resolver }, options) => {
      const signal = options?.signal
      if (resolver) {
        const variables = {
          address: resolver.toLowerCase(),
          node: namehash(name),
        }
        return ResultAsync.combine([
          zigens<{ resolvers: readonly ResolverRecords[] }>(
            V2.RESOLVER_AT,
            { ...variables, protocol: 'v2' },
            signal,
          ),
          zigensV1<{ resolvers: readonly ResolverRecords[] }>(
            V2.RESOLVER_AT,
            { ...variables, protocol: 'v1' },
            signal,
          ),
        ]).map(
          ([
            {
              resolvers: [v2],
            },
            {
              resolvers: [v1],
            },
          ]) => {
            const records = v2 ?? v1
            return records ? toRecordKeys(records) : null
          },
        )
      }
      return ResultAsync.combine([
        zigens<{
          domains: readonly Readonly<{
            protocol: string
            owner: { id: string }
            resolver: ResolverRecords | null
          }>[]
        }>(V2.RESOLVER_OF_NAME, { names: [name] }, signal),
        zigensV1<{
          domains: readonly Readonly<{ resolver: ResolverRecords | null }>[]
        }>(V2.RESOLVER_OF_NAME, { names: [name] }, signal),
      ]).map(
        ([
          { domains: v2Rows },
          {
            domains: [v1],
          },
        ]) => {
          const v2 = v2Rows.find(isRegisteredV2)
          if (v2) return toRecordKeys(v2.resolver)
          return v1 ? toRecordKeys(v1.resolver) : null
        },
      )
    },

    getNameHistory: (query, options) => {
      const signal = options?.signal
      const pageSize = toPageSize(query.pageSize)
      return ResultAsync.combine([
        readV2Domains([query.name], signal),
        readV1Domains([query.name], signal),
      ]).andThen(([[v2], [v1]]) => {
        if (!v2 && !v1) {
          return okAsync<Page<HistoryEvent> | null, IndexerReadError>(null)
        }
        const protocol =
          v1 && (v2 === undefined || isRegisteredV2(v2) === false) ? 'v1' : 'v2'
        const from = toHistoryStart(
          query,
          secondsToDate(
            protocol === 'v2'
              ? v2?.registrationDate
              : (v1?.registration?.registrationDate ?? v1?.registrationDate),
          ),
        )
        const filter = { ...query, from }
        const currentOnly = query.scope === 'registration'
        return readMerged({
          cursor: query.cursor,
          pageSize,
          readFirst: (after) =>
            readNameEvents(
              filter,
              'v2',
              currentOnly && protocol === 'v1' ? undefined : v2,
              after,
              signal,
            ),
          readSecond: (after) =>
            readNameEvents(
              filter,
              'v1',
              currentOnly && protocol === 'v2' ? undefined : v1,
              after,
              signal,
            ),
          compare: byBlock(query.order),
          keyOf: (event) => event.id,
        }).map((page) => filterHistory(page, filter))
      })
    },

    getAddressHistory: (query, options) => {
      const pageSize = toPageSize(query.pageSize)
      const where = withWhere(toEventWhere(query), {
        involved: query.address.toLowerCase(),
      })
      return readMerged({
        cursor: query.cursor,
        pageSize,
        readFirst: (after) =>
          readEvents(
            'v2',
            where,
            query.order,
            after,
            pageSize,
            eventContext,
            options?.signal,
          ),
        readSecond: (after) =>
          readEvents(
            'v1',
            where,
            query.order,
            after,
            pageSize,
            eventContext,
            options?.signal,
          ),
        compare: byBlock(query.order),
        keyOf: (event) => event.id,
      }).map((page) => filterHistory(page, query))
    },

    getEvents: (query, options) => {
      const signal = options?.signal
      const pageSize = toPageSize(query.pageSize)
      // A registration id is the versioned token id; its rows start at that registration.
      const registration: ResultAsync<
        RegistrationAnchor | null,
        IndexerReadError
      > = query.registrationId
        ? zigens<{
            domains: readonly Readonly<{
              id: string
              registrationDate: number | null
            }>[]
          }>(V2.DOMAIN_BY_TOKEN, { tokenId: query.registrationId }, signal).map(
            ({ domains: [domain] }) =>
              domain
                ? {
                    namehash: domain.id,
                    registeredAt: secondsToDate(domain.registrationDate),
                  }
                : null,
          )
        : okAsync<null, IndexerReadError>(null)
      return registration.andThen((anchor) => {
        const where = toEventsWhere(query, anchor)
        if (where === null) {
          return okAsync<Page<HistoryEvent>, IndexerReadError>(EMPTY_HISTORY)
        }
        return readMerged({
          cursor: query.cursor,
          pageSize,
          readFirst: (after) =>
            readEvents(
              'v2',
              where,
              query.order,
              after,
              pageSize,
              eventContext,
              signal,
            ),
          readSecond: anchor
            ? undefined
            : (after) =>
                readEvents(
                  'v1',
                  where,
                  query.order,
                  after,
                  pageSize,
                  eventContext,
                  signal,
                ),
          compare: byBlock(query.order),
          keyOf: (event) => event.id,
        }).map((page) => filterHistory(page, query))
      })
    },

    getRegistry: ({ address, pageSize, cursor }, options) =>
      zigens<{ registry: RegistryRow | null }>(
        V2.REGISTRY,
        {
          address: address.toLowerCase(),
          first: toPageSize(pageSize),
          after: cursor,
        },
        options?.signal,
      ).map(({ registry }) => registry && toRegistry(registry)),

    getRegistryLabels: (query, options) =>
      zigens<{ registry: { labelConnection: Connection<V2Domain> } | null }>(
        V2.REGISTRY_LABELS,
        {
          address: query.address.toLowerCase(),
          where: {
            ...(query.owner && { owner: query.owner.toLowerCase() }),
            ...(query.excludeOwner && {
              owner_not: query.excludeOwner.toLowerCase(),
            }),
          },
          first: toPageSize(query.pageSize),
          after: query.cursor,
          orderBy: 'name',
          orderDirection: 'asc',
        },
        options?.signal,
      ).map(({ registry }) => {
        if (!registry) return null
        const connection = registry.labelConnection
        return {
          items: connection.edges.map(({ node }) =>
            toRegistryLabel(node, query.includeCounts),
          ),
          nextCursor: connection.pageInfo.hasNextPage
            ? connection.pageInfo.endCursor
            : null,
          totalCount: connection.totalCount ?? null,
        }
      }),

    getResolver: ({ address, pageSize, cursor }, options) => {
      const signal = options?.signal
      const size = toPageSize(pageSize)
      const variables = (skip: number) => ({
        address: address.toLowerCase(),
        first: size,
        skip,
      })
      const isIndexed = ResultAsync.combine([
        zigens<ResolverActivity>(
          V2.RESOLVER_ACTIVITY,
          { address: address.toLowerCase() },
          signal,
        ),
        zigensV1<{ resolvers: readonly unknown[] }>(
          V1.RESOLVER_EXISTS,
          { address: address.toLowerCase() },
          signal,
        ),
      ]).map(([v2, { resolvers }]) => isIndexedResolver(v2, resolvers))
      const boundNames = readMerged({
        cursor,
        pageSize: size,
        readFirst: (after) =>
          zigens<{ resolvers: readonly ResolverBinding[] }>(
            V2.RESOLVER_BINDINGS,
            variables(toSkip(after)),
            signal,
          ).map(({ resolvers }) =>
            fromSkipPage(resolvers, toSkip(after), size, toV2BoundName),
          ),
        readSecond: (after) =>
          zigensV1<{
            resolvers: readonly {
              domain: Parameters<typeof toV1BoundName>[0] | null
            }[]
          }>(V1.RESOLVER_BINDINGS, variables(toSkip(after)), signal).map(
            ({ resolvers }) =>
              fromSkipPage(
                resolvers,
                toSkip(after),
                size,
                ({ domain }) =>
                  domain && toV1BoundName(domain, address, nameWrapper),
              ),
          ),
        // ENSv2 bindings first, then ENSv1; neither schema orders them alike.
        compare: () => -1,
        keyOf: (bound) => bound.namehash,
      })
      return ResultAsync.combine([isIndexed, boundNames]).map(
        ([indexed, names]): ResolverOverview | null =>
          indexed
            ? {
                address: toAccount(address) ?? address,
                mirrorRegistry: null,
                boundNames: names,
              }
            : null,
      )
    },

    getResolverLinks: ({ address, pageSize, cursor }, options) => {
      const size = toPageSize(pageSize)
      const skip = toSkip(cursor)
      return zigens<{ resolvers: readonly ResolverBinding[] }>(
        V2.RESOLVER_BINDINGS,
        { address: address.toLowerCase(), first: size, skip },
        options?.signal,
      ).map(({ resolvers }) => ({
        items: resolvers.flatMap((binding) => toResolverLink(binding) ?? []),
        nextCursor: resolvers.length === size ? String(skip + size) : null,
        totalCount: null,
        completeness: 'full',
      }))
    },

    getResolverRoles: ({ address, pageSize, cursor }, options) =>
      zigens<{ roleConnection: Connection<RoleAssignment> }>(
        V2.ROLE_CONNECTION,
        {
          first: toPageSize(pageSize),
          after: cursor,
          contract: address.toLowerCase(),
        },
        options?.signal,
      ).map(({ roleConnection }) => ({
        items: roleConnection.edges.flatMap(
          ({ node }) => toResolverRoleGrant(node) ?? [],
        ),
        nextCursor: roleConnection.pageInfo.hasNextPage
          ? roleConnection.pageInfo.endCursor
          : null,
        totalCount: roleConnection.totalCount,
        completeness: 'full',
      })),

    getPermissions: ({ registry, pageSize, cursor }, options) =>
      zigens<{ roleConnection: Connection<RoleAssignment> }>(
        V2.ROLE_CONNECTION,
        {
          first: toPageSize(pageSize),
          after: cursor,
          contract: registry.toLowerCase(),
          resource: '0x0',
        },
        options?.signal,
      ).map(({ roleConnection }) => ({
        items: roleConnection.edges.flatMap(
          ({ node }) => toRootRoleGrant(node) ?? [],
        ),
        nextCursor: roleConnection.pageInfo.hasNextPage
          ? roleConnection.pageInfo.endCursor
          : null,
        totalCount: roleConnection.totalCount,
        // zigens lists every root assignment; there are no registry operators to leave out.
        completeness: 'full',
        hasUnlistedOperators: false,
      })),

    getSyncStatus: (_, options) =>
      ResultAsync.combine([
        zigens<{ _meta: { block: { number: number } } }>(
          V2.META,
          {},
          options?.signal,
        ),
        zigensV1<{ _meta: { block: { number: number } } }>(
          V2.META,
          {},
          options?.signal,
        ),
      ]).map(([v2, v1]) => ({
        // Synced means both sources are past the block.
        indexedBlock: Math.min(v2._meta.block.number, v1._meta.block.number),
      })),
  }
}
