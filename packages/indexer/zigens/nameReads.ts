import { okAsync, ResultAsync } from 'neverthrow'
import { namehash } from 'viem'
import type { IndexerClient } from '../reads/client.types'
import type { Page } from '../reads/common.types'
import type { Subname, SubnamesQuery } from '../reads/names.types'
import { readAllPages } from '../shared/paging'
import type { DomainReaders, ReadContext } from './domains'
import { isRegisteredV2, pickNameDetail, toV2Subname } from './names'
import {
  isNeverStale,
  MAX_PAGE_SIZE,
  toPageSize,
  toSkip,
  toStopError,
} from './paging'
import * as V2 from './queries'
import { toV1Subname } from './v1/names'
import * as V1 from './v1/queries'
import type { V1Domain } from './v1/types'
import type { Connection, V2Domain } from './zigens.types'

const EMPTY_SUBNAMES: Page<Subname> = {
  items: [],
  nextCursor: null,
  totalCount: 0,
}

const isUnexpired = (subname: Subname, at: Date) =>
  subname.expiresAt === null || subname.expiresAt > at

export const nameReads = (
  { zigens, zigensV1, nameWrapper, now }: ReadContext,
  { readV1Domains, readV2Domains }: DomainReaders,
): Pick<IndexerClient, 'getNameDetail' | 'getNames' | 'getSubnames'> => {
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
      const items = (connection?.edges ?? [])
        .map(({ node }) => toV2Subname(node, { now: at, includeCounts }))
        .filter(
          (subname) =>
            subname.owner !== null &&
            (includeExpired || isUnexpired(subname, at)),
        )
      return {
        items,
        nextCursor: connection?.pageInfo.hasNextPage
          ? connection.pageInfo.endCursor
          : null,
        totalCount:
          cursor === undefined && connection?.pageInfo.hasNextPage === false
            ? items.length
            : null,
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

  return {
    getNameDetail: ({ name }, options) =>
      readNames([name], options?.signal).map(([detail]) => detail ?? null),

    getNames: ({ names }, options) => readNames(names, options?.signal),

    getSubnames: (query, options) => {
      const id = namehash(query.name)
      const parents = /(?:^|\.)\[[0-9a-f]{64}\](?:\.|$)/i.test(query.name)
        ? ResultAsync.combine([
            zigens<{ domain: V2Domain | null }>(
              V2.DOMAIN_BY_ID,
              { id },
              options?.signal,
            ).map(({ domain }) => (domain?.protocol === 'v2' ? [domain] : [])),
            zigensV1<{ domain: V1Domain | null }>(
              V1.DOMAIN_BY_ID,
              { id },
              options?.signal,
            ).map(({ domain }) => (domain ? [domain] : [])),
          ])
        : ResultAsync.combine([
            readV2Domains([query.name], options?.signal),
            readV1Domains([query.name], options?.signal),
          ])
      return parents.andThen(([[v2], [v1]]) => {
        const read = (page: SubnamesQuery) => {
          if (v2 && isRegisteredV2(v2)) {
            return v2.subregistry
              ? readV2Subnames(v2.subregistry.address, page, options?.signal)
              : okAsync(EMPTY_SUBNAMES)
          }
          return v1
            ? readV1Subnames(v1, page, options?.signal)
            : okAsync(EMPTY_SUBNAMES)
        }
        return read(query).andThen((page) => {
          if (
            !query.includeTotal ||
            page.totalCount !== null ||
            query.cursor !== undefined
          )
            return okAsync(page)
          if (page.nextCursor === null)
            return okAsync({ ...page, totalCount: page.items.length })
          const firstCursor = page.nextCursor
          return readAllPages({
            readPage: (cursor) =>
              read({
                ...query,
                cursor: cursor ?? firstCursor,
                pageSize: MAX_PAGE_SIZE,
              }).map(({ items, nextCursor }) => ({
                rows: [items.length],
                nextCursor,
              })),
            isStaleError: isNeverStale,
            toStopError,
            signal: options?.signal,
          }).map((counts) => ({
            ...page,
            totalCount: counts.reduce(
              (sum, count) => sum + count,
              page.items.length,
            ),
          }))
        })
      })
    },
  }
}
