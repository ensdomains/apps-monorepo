import { ResultAsync } from 'neverthrow'
import { namehash } from 'viem'
import type { IndexerClient } from '../reads/client.types'
import type { BoundName, ResolverOverview } from '../reads/registry.types'
import { toAccount } from '../shared/values'
import { encodedNode, type ReadContext } from './domains'
import { compareKeys } from './filters'
import { isRegisteredV2 } from './names'
import { fromConnection, readMerged, toPageSize, toSkip } from './paging'
import * as V2 from './queries'
import { type ResolverRecords, toRecordKeys } from './records'
import {
  isIndexedResolver,
  resolverLinkPage,
  toRegistry,
  toRegistryLabel,
  toResolverRoleGrants,
  toRootRoleGrant,
  toV2BoundName,
} from './registry'
import { toV1BoundName } from './v1/names'
import * as V1 from './v1/queries'
import type {
  Connection,
  NamedResource,
  RegistryRow,
  ResolverActivity,
  ResolverBinding,
  RoleAssignment,
  V2Domain,
} from './zigens.types'

type ResolverDomain = Pick<V2Domain, 'protocol' | 'owner'> & {
  readonly resolver: ResolverRecords | null
}
type ResolverDomains = {
  readonly domain?: ResolverDomain | null
  readonly domains: readonly ResolverDomain[]
}

// Merge by the same spelling as the Relay cursors, before displaying encoded labels.
const sortedBinding = (name: string | null, bound: BoundName | null) =>
  bound && { name, bound }

export const registryReads = ({
  zigens,
  zigensV1,
  nameWrapper,
}: ReadContext): Pick<
  IndexerClient,
  | 'getRecordKeys'
  | 'getRegistry'
  | 'getRegistryLabels'
  | 'getResolver'
  | 'getResolverLinks'
  | 'getResolverRoles'
  | 'getPermissions'
> => {
  return {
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
      const id = encodedNode(name)
      const document = id ? V2.RESOLVER_OF_NODE : V2.RESOLVER_OF_NAME
      const variables = { names: [name], ...(id && { id }) }
      return ResultAsync.combine([
        zigens<ResolverDomains>(document, variables, signal),
        zigensV1<ResolverDomains>(document, variables, signal),
      ]).map(([current, legacy]) => {
        const v2 =
          current.domain && isRegisteredV2(current.domain)
            ? current.domain
            : current.domains.find(isRegisteredV2)
        if (v2) return toRecordKeys(v2.resolver)
        const v1 = legacy.domain ?? legacy.domains[0]
        return v1 ? toRecordKeys(v1.resolver) : null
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
      const variables = (after?: string) => ({
        address: address.toLowerCase(),
        first: size,
        after,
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
          zigens<{
            domainConnection: Connection<Parameters<typeof toV2BoundName>[0]>
          }>(V2.RESOLVER_BINDINGS, variables(after), signal).map(
            ({ domainConnection }) =>
              fromConnection(
                { ...domainConnection, totalCount: null },
                (domain) => sortedBinding(domain.name, toV2BoundName(domain)),
              ),
          ),
        readSecond: (after) =>
          zigensV1<{
            domainConnection: Connection<Parameters<typeof toV1BoundName>[0]>
          }>(V1.RESOLVER_BINDINGS, variables(after), signal).map(
            ({ domainConnection }) =>
              fromConnection(
                { ...domainConnection, totalCount: null },
                (domain) =>
                  sortedBinding(
                    domain.name,
                    toV1BoundName(domain, address, nameWrapper),
                  ),
              ),
          ),
        compare: (a, b) =>
          compareKeys(a.name, b.name) ||
          a.bound.namehash.localeCompare(b.bound.namehash),
        keyOf: ({ bound }) => bound.namehash,
      })
      return ResultAsync.combine([isIndexed, boundNames]).map(
        ([indexed, names]): ResolverOverview | null =>
          indexed
            ? {
                address: toAccount(address) ?? address,
                mirrorRegistry: null,
                boundNames: {
                  ...names,
                  items: names.items.map(({ bound }) => bound),
                },
              }
            : null,
      )
    },

    getResolverLinks: ({ address, pageSize, cursor }, options) => {
      const size = toPageSize(pageSize)
      const [offset, ...previous] = cursor?.split(':') ?? []
      const skip = toSkip(offset)
      return zigens<{ resolvers: readonly ResolverBinding[] }>(
        V2.RESOLVER_LINKS,
        { address: address.toLowerCase(), first: size, skip },
        options?.signal,
      ).map(({ resolvers }) => {
        const { items, seen } = resolverLinkPage(resolvers, previous)
        return {
          items,
          nextCursor:
            resolvers.length === size ? [skip + size, ...seen].join(':') : null,
          totalCount: null,
          // A record with no corresponding resolver entity cannot be discovered.
          completeness: 'partial' as const,
        }
      })
    },

    getResolverRoles: ({ address, pageSize, cursor }, options) =>
      zigens<{
        roleConnection: Connection<RoleAssignment>
        resolver: { namedResources: readonly NamedResource[] } | null
      }>(
        V2.RESOLVER_ROLES,
        {
          first: toPageSize(pageSize),
          after: cursor,
          contract: address.toLowerCase(),
        },
        options?.signal,
      ).map(({ roleConnection, resolver }) => ({
        items: roleConnection.edges.flatMap(({ node }) =>
          toResolverRoleGrants(node, resolver?.namedResources ?? []),
        ),
        nextCursor: roleConnection.pageInfo.hasNextPage
          ? roleConnection.pageInfo.endCursor
          : null,
        // A single assignment may cover multiple named arguments.
        totalCount: null,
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
  }
}
