import { errAsync, okAsync, ResultAsync } from 'neverthrow'
import type { IndexerClient } from '../reads/client.types'
import type { Page } from '../reads/common.types'
import { IndexerReadError } from '../reads/errors'
import type {
  AddressHistoryQuery,
  HistoryEvent,
  NameHistoryQuery,
} from '../reads/history.types'
import type { NameSummary } from '../reads/namesForAddress.types'
import type { GraphqlRequest } from '../shared/graphql'
import { EMPTY_PAGE, type SourcePage } from '../shared/merge'
import { secondsToDate } from '../shared/values'
import type { DomainReaders, ReadContext } from './domains'
import { toBatches } from './filters'
import { type EventContext, toHistoryEvent, toZigensTypes } from './history'
import {
  addressRoleFilter,
  addressSubjects,
  type HistoryFilter,
  isAddressEvent,
  isWithinHistoryFilter,
  type RegistrationAnchor,
  toEventsWhere,
  toEventWhere,
  toHistoryStart,
} from './historyFilters'
import { isRegisteredV2 } from './names'
import { fromConnection, MAX_PAGE_SIZE, readMerged, toPageSize } from './paging'
import * as V2 from './queries'
import type { V1Domain } from './v1/types'
import type { Connection, V2Domain, ZigensEvent } from './zigens.types'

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

export const historyReads = (
  { zigens, zigensV1, chainId, readRoleBlocks, bigname }: ReadContext,
  { readV1Domains, readV2Domains }: DomainReaders,
  readNames: IndexerClient['getNamesForAddress'],
): Pick<
  IndexerClient,
  'getNameHistory' | 'getAddressHistory' | 'getEvents'
> => {
  const eventContext = { chainId }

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
    include?: (event: ZigensEvent) => boolean,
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
      .map(({ eventConnection }) =>
        include
          ? {
              ...eventConnection,
              totalCount: null,
              edges: eventConnection.edges.filter(({ node }) => include(node)),
            }
          : (roles?.select(eventConnection) ?? eventConnection),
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

  const readAddressEvents = (
    query: AddressHistoryQuery,
    names: readonly NameSummary[],
    blocks: readonly bigint[],
    signal?: AbortSignal,
  ) => {
    const { address, order, pageSize } = query
    const base = toEventWhere(query)
    const read = (protocol: 'v1' | 'v2', after?: string) => {
      const nodes = new Set<string>(
        names
          .filter((name) => name.protocol === protocol)
          .map((name) => name.namehash),
      )
      const grants = protocol === 'v2' ? blocks : []
      const scoped = nodes.size + grants.length > 0
      const subject = scoped
        ? addressSubjects(address, nodes, grants)
        : { involved: address.toLowerCase() }
      return readEvents(
        protocol,
        withWhere(base, subject),
        order,
        after,
        scoped ? MAX_PAGE_SIZE : toPageSize(pageSize),
        eventContext,
        signal,
        scoped ? isAddressEvent(address, nodes) : undefined,
      )
    }
    return readMerged({
      cursor: query.cursor,
      pageSize: toPageSize(pageSize),
      readFirst: (after) => read('v2', after),
      readSecond: (after) => read('v1', after),
      compare: byBlock(order),
      keyOf: (event) => event.id,
    }).map((page) => filterHistory(page, query))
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
    // Keep this exclusion on the parent: explicit child registrations are independent of scope.
    const parent = {
      namehash: domain.id,
      ...(query.scope === 'name' && {
        type_not_in: toZigensTypes([
          'registration',
          'renewal',
          'expiry',
          'release',
        ]),
      }),
    }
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

  const filterHistory = (
    page: Page<HistoryEvent>,
    filter: HistoryFilter,
  ): Page<HistoryEvent> => ({
    ...page,
    items: page.items.filter(isWithinHistoryFilter(filter)),
  })

  return {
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
        const isRegistrationScope = query.scope === 'registration'
        return readMerged({
          cursor: query.cursor,
          pageSize,
          readFirst: (after) =>
            readNameEvents(
              filter,
              'v2',
              isRegistrationScope && protocol === 'v1' ? undefined : v2,
              after,
              signal,
            ),
          readSecond: (after) =>
            readNameEvents(
              filter,
              'v1',
              isRegistrationScope && protocol === 'v2' ? undefined : v1,
              after,
              signal,
            ),
          compare: byBlock(query.order),
          keyOf: (event) => event.id,
        }).map((page) => filterHistory(page, filter))
      })
    },

    getAddressHistory: (query, options) => {
      const signal = options?.signal
      if (!readRoleBlocks) return readAddressEvents(query, [], [], signal)
      const fallback = (error: IndexerReadError) => {
        if (
          !bigname ||
          signal?.aborted ||
          (query.cursor && !query.cursor.startsWith('relations:'))
        )
          return errAsync(error)
        const cursor = query.cursor?.slice('relations:'.length)
        return bigname
          .getAddressHistory({ ...query, cursor }, options)
          .map((page) => ({
            ...page,
            nextCursor: page.nextCursor && `relations:${page.nextCursor}`,
          }))
      }
      // Keep the entire walk on one backend when the subject list exceeds the event filter budget.
      const oversized = new IndexerReadError({
        kind: 'unsupported',
        cause: 'Address history scope too large',
      })
      if (query.cursor?.startsWith('relations:')) return fallback(oversized)
      const subjectLimit = 32
      return ResultAsync.combine([
        readNames(
          { address: query.address, pageSize: subjectLimit },
          { signal },
        ),
        readRoleBlocks(query.address),
      ])
        .andThen(([{ items, nextCursor }, blocks]) =>
          nextCursor !== null || items.length + blocks.length > subjectLimit
            ? errAsync(oversized)
            : readAddressEvents(query, items, blocks, signal),
        )
        .orElse(fallback)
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
  }
}
