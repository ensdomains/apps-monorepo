import { errAsync, okAsync } from 'neverthrow'
import { labelhash, namehash } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { IndexerReadError } from '../reads/errors'
import { readAllNames } from '../reads/paging'
import { ZIGENS_NAME_LIMIT } from './filters'
import { createZigensIndexer, type ZigensIndexerOptions } from './indexer'
import type { V1Domain } from './v1/types'
import type { V2Domain } from './zigens.types'

const ZIGENS = 'https://zigens.example/graphql'
const ZIGENS_V1 = 'https://v1.zigens.example/'
const ADDRESS = '0xda53c38ffacb571f904587e46a8ebf3f5f45e945'

const v2 = (name: string): V2Domain => ({
  id: namehash(name),
  name,
  labelName: name.split('.')[0] ?? null,
  labelhash: `0x${'1'.repeat(64)}`,
  normalizedName: name,
  protocol: 'v2',
  owner: { id: ADDRESS },
  registrant: { id: ADDRESS },
  resolver: null,
  resolvedAddress: null,
  subregistry: null,
  expiryDate: 1826469384,
  registrationDate: 1794911784,
  createdAt: 1794911784,
  isReachable: true,
  isMigrated: false,
  tokenId: null,
  subdomainCount: 0,
  roleHolderCount: 0,
  parent: null,
})

const v1 = (name: string): V1Domain => ({
  isLegacy: false,
  registrationDate: 1690405056,
  id: namehash(name),
  name,
  labelName: null,
  labelhash: null,
  owner: { id: ADDRESS },
  registrant: { id: ADDRESS },
  wrappedOwner: null,
  resolver: null,
  resolvedAddress: null,
  expiryDate: '2015726758',
  createdAt: '1690405056',
  subdomainCount: 0,
  parent: null,
  registration: { registrationDate: '1690405056', expiryDate: '2007950758' },
  wrappedDomain: null,
})

type Answer = (variables: Readonly<Record<string, unknown>>) => unknown

/** Answers each GraphQL request by endpoint and operation name; anything else gets a 503. */
const indexerWith = (
  answers: Readonly<Record<string, Answer>>,
  options: Partial<ZigensIndexerOptions> = {},
) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const { query, variables } = JSON.parse(String(init?.body))
    const operation = /query (\w+)/.exec(query)?.[1]
    const answer = answers[`${url} ${operation}`]
    return answer
      ? new Response(JSON.stringify({ data: answer(variables) }))
      : new Response('{}', { status: 503 })
  })
  const indexer = createZigensIndexer({
    zigensGraphql: ZIGENS,
    zigensV1Graphql: ZIGENS_V1,
    chainId: 11155111,
    nameWrapper: '0x0635513f179d50a207757e05759cbd106d7dfce8',
    fetch,
    now: () => new Date('2026-11-17T12:00:00Z'),
    ...options,
  })
  return { indexer, fetch }
}

/** A Relay page of `names` after the cursor, which is a name. */
const connection = (
  names: readonly string[],
  after: unknown,
  first: unknown,
  totalCount: number | null = null,
  domainOf: (name: string) => V2Domain = v2,
) => {
  const start = typeof after === 'string' ? names.indexOf(after) + 1 : 0
  const page = names.slice(start, start + Number(first))
  return {
    domainConnection: {
      pageInfo: {
        hasNextPage: start + page.length < names.length,
        endCursor: page.at(-1) ?? null,
      },
      totalCount,
      edges: page.map((name) => ({ cursor: name, node: domainOf(name) })),
    },
  }
}

const event = (
  type: string,
  blockNumber: number,
  data: object = {},
  logIndex = 1,
) => ({
  type,
  blockNumber,
  id: `0x${blockNumber}-${logIndex}`,
  transactionHash: `0x${blockNumber}`,
  timestamp: 1690405056 + (blockNumber - 3970144) * 12,
  name: null,
  namehash: namehash('test.eth'),
  contractAddress: ADDRESS,
  data: JSON.stringify(data),
})
const events = (
  nodes: readonly (ReturnType<typeof event> & {
    readonly domain?: { readonly name: string }
  })[],
) => ({
  eventConnection: {
    pageInfo: { hasNextPage: false, endCursor: null },
    totalCount: null,
    edges: nodes.map((node) => ({ cursor: node.id, node })),
  },
})

describe('createZigensIndexer', () => {
  it('keeps unreachable encoded names visible in detail and history', async () => {
    const name = `[${'1'.repeat(64)}].eth`
    const domain = { ...v2(name), isReachable: false }
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainById`]: ({ names }) => ({
        domain: null,
        domains: Array.isArray(names) && names.includes(name) ? [domain] : [],
      }),
      [`${ZIGENS_V1} DomainById`]: () => ({ domain: null, domains: [] }),
      [`${ZIGENS} EventConnection`]: () =>
        events([
          { ...event('ResolverUpdate', 3970144), namehash: namehash(name) },
        ]),
    })
    expect(await indexer.getNameDetail({ name })).toMatchObject({
      value: { namehash: domain.id },
    })
    expect(await indexer.getNameHistory({ name })).toMatchObject({
      value: { items: [{ type: 'resolver' }] },
    })
  })

  it.each(['v1', 'v2'] as const)(
    'reads %s details and history by node after an encoded ancestor is healed',
    async (protocol) => {
      const name = `parent.[${'1'.repeat(64)}].eth`
      const node = namehash(name)
      const source = protocol === 'v1' ? ZIGENS_V1 : ZIGENS
      const domain = {
        ...(protocol === 'v1' ? v1 : v2)('parent.known.eth'),
        id: node,
      }
      const { indexer } = indexerWith({
        [`${ZIGENS} DomainById`]: ({ id }) => ({
          domain: id === node && protocol === 'v2' ? domain : null,
        }),
        [`${ZIGENS_V1} DomainById`]: ({ id }) => ({
          domain: id === node && protocol === 'v1' ? domain : null,
        }),
        [`${source} EventConnection`]: ({ where }) => {
          expect(where).toMatchObject({ namehash: node })
          return events([
            { ...event('ResolverUpdate', 3970144), namehash: node },
          ])
        },
      })
      expect(await indexer.getNameDetail({ name })).toMatchObject({
        value: { namehash: node, protocol },
      })
      expect(await indexer.getNameHistory({ name })).toMatchObject({
        value: { items: [{ type: 'resolver' }] },
      })
    },
  )

  it.each([true, false])(
    'does not repeat a renewed boundary name (renew before second page: %s)',
    async (early) => {
      let expiry = 1826469384
      const { indexer } = indexerWith({
        [`${ZIGENS} DomainConnection`]: ({ after, first }) =>
          connection(
            ['a.eth', 'b.eth', 'c.eth'],
            after,
            first,
            null,
            (name) => ({
              ...v2(name),
              expiryDate:
                name === 'a.eth'
                  ? expiry
                  : name === 'b.eth'
                    ? 1826469484
                    : 1826469684,
            }),
          ),
      })
      const query = {
        address: ADDRESS,
        protocol: 'v2',
        relations: ['owner'],
        sort: 'expiry',
        order: 'asc',
        pageSize: 1,
      } as const
      const first = await indexer.getNamesForAddress(query)
      if (first.isErr() || first.value.nextCursor === null)
        return expect.fail('Missing cursor')
      if (early) expiry = 1826469584
      const second = await indexer.getNamesForAddress({
        ...query,
        cursor: first.value.nextCursor,
      })
      if (second.isErr() || second.value.nextCursor === null)
        return expect.fail('Missing second cursor')
      expiry = 1826469584
      expect(
        await indexer.getNamesForAddress({
          ...query,
          cursor: second.value.nextCursor,
        }),
      ).toMatchObject({
        value: { items: [{ name: 'c.eth' }], nextCursor: null },
      })
      expect(
        await indexer.getNamesForAddress({
          ...query,
          pageSize: 2,
          cursor: first.value.nextCursor,
        }),
      ).toMatchObject({
        value: {
          items: [{ name: 'b.eth' }, { name: 'c.eth' }],
          nextCursor: null,
        },
      })
    },
  )

  it('merges current resolver domains across pages and prefers the v2 owner for shared nodes', async () => {
    const bindings =
      (names: string[], version: 'v1' | 'v2'): Answer =>
      ({ after, first, address }) => {
        expect(address).toBe(ADDRESS)
        const page = connection(names, after, first).domainConnection
        return {
          domainConnection: {
            ...page,
            edges: page.edges.map(({ cursor: name }) => ({
              cursor: name,
              node:
                version === 'v2'
                  ? v2(name)
                  : {
                      ...v1(name),
                      registrant: null,
                      owner: { id: `0x${'1'.repeat(40)}` },
                      resolver: { address: ADDRESS },
                    },
            })),
          },
        }
      }
    const newer = ['b.eth', 'c.eth']
    const { indexer, fetch } = indexerWith({
      [`${ZIGENS} ResolverActivity`]: () => ({
        resolver: null,
        resolvers: [{}],
      }),
      [`${ZIGENS_V1} ResolverExists`]: () => ({ resolvers: [{}] }),
      [`${ZIGENS} ResolverBindings`]: bindings(newer, 'v2'),
      [`${ZIGENS_V1} ResolverBindings`]: bindings(['a.eth', 'b.eth'], 'v1'),
    })
    const first = await indexer.getResolver({ address: ADDRESS, pageSize: 2 })
    const legacyQueries = fetch.mock.calls
      .filter(([url]) => url === ZIGENS_V1)
      .map(([, init]) => JSON.parse(String(init?.body)).query)
    expect(legacyQueries).toContainEqual(
      expect.stringMatching(
        /domainConnection\(\s*where:\s*\{[^}]*includeUnnormalized:\s*true/,
      ),
    )
    if (first.isErr() || !first.value?.boundNames.nextCursor)
      return expect.fail('Missing resolver cursor')
    expect(first.value.boundNames.items).toMatchObject([
      { name: 'a.eth' },
      { name: 'b.eth', owner: ADDRESS },
    ])
    newer.unshift('aa.eth')
    expect(
      await indexer.getResolver({
        address: ADDRESS,
        pageSize: 2,
        cursor: first.value.boundNames.nextCursor,
      }),
    ).toMatchObject({ value: { boundNames: { items: [{ name: 'c.eth' }] } } })
  })

  it('paginates by the original resolver name even when encoding moves it before b.eth', async () => {
    const name = 'zZ.eth'
    const { indexer } = indexerWith({
      [`${ZIGENS} ResolverActivity`]: () => ({
        resolver: null,
        resolvers: [{}],
      }),
      [`${ZIGENS_V1} ResolverExists`]: () => ({ resolvers: [{}] }),
      [`${ZIGENS} ResolverBindings`]: ({ after, first }) =>
        connection(['b.eth'], after, first),
      [`${ZIGENS_V1} ResolverBindings`]: ({ after, first }) => {
        const page = connection([name], after, first).domainConnection
        return {
          domainConnection: {
            ...page,
            edges: page.edges.map(({ cursor }) => ({
              cursor,
              node: { ...v1(name), resolver: { address: ADDRESS } },
            })),
          },
        }
      },
    })
    const first = await indexer.getResolver({ address: ADDRESS, pageSize: 1 })
    if (first.isErr() || !first.value?.boundNames.nextCursor)
      return expect.fail('Missing resolver cursor')
    expect(first.value.boundNames.items).toMatchObject([{ name: 'b.eth' }])
    expect(
      await indexer.getResolver({
        address: ADDRESS,
        pageSize: 1,
        cursor: first.value.boundNames.nextCursor,
      }),
    ).toMatchObject({
      value: {
        boundNames: {
          items: [
            {
              name: `[${labelhash('zZ').slice(2)}].eth`,
              namehash: namehash(name),
            },
          ],
          nextCursor: null,
        },
      },
    })
  })

  it('uses explicit resolver links rather than the canonical domain or inherited default', async () => {
    const node = namehash('b.eth')
    const linkedNames = [{ name: 'b.eth', namehash: node, recordId: '7' }]
    const { indexer } = indexerWith({
      [`${ZIGENS} ResolverLinks`]: ({ skip, first }) => ({
        resolvers: [node, namehash('other.eth')]
          .map((hash) => ({
            id: `11155111-v2-${ADDRESS}-${hash}`,
            linkedNames,
          }))
          .slice(Number(skip), Number(skip) + Number(first)),
      }),
    })
    expect(await indexer.getResolverLinks({ address: ADDRESS })).toMatchObject({
      value: { items: [{ namehash: node, name: 'b.eth', recordId: '7' }] },
    })
    const first = await indexer.getResolverLinks({
      address: ADDRESS,
      pageSize: 1,
    })
    if (first.isErr() || !first.value.nextCursor)
      return expect.fail('Missing links cursor')
    expect(
      await indexer.getResolverLinks({
        address: ADDRESS,
        cursor: first.value.nextCursor,
      }),
    ).toMatchObject({
      value: { items: [], nextCursor: null, completeness: 'partial' },
    })
  })

  it('retains a default link even without a zero-node resolver entity', async () => {
    const zero = `0x${'0'.repeat(64)}`
    const { indexer } = indexerWith({
      [`${ZIGENS} ResolverLinks`]: () => ({
        resolvers: [
          {
            id: `11155111-v2-${ADDRESS}-${namehash('a.eth')}`,
            linkedNames: [{ name: '', recordId: '2', namehash: zero }],
          },
        ],
      }),
    })
    expect(await indexer.getResolverLinks({ address: ADDRESS })).toMatchObject({
      value: { items: [{ namehash: zero, isDefault: true, name: null }] },
    })
  })

  it.each([ZIGENS, ZIGENS_V1])(
    'does not report a synced block when %s has indexing errors',
    async (failed) => {
      const meta = (source: string) => () => ({
        _meta: { block: { number: 55 }, hasIndexingErrors: source === failed },
      })
      const { indexer } = indexerWith({
        [`${ZIGENS} Meta`]: meta(ZIGENS),
        [`${ZIGENS_V1} Meta`]: meta(ZIGENS_V1),
      })
      expect(await indexer.getSyncStatus()).toMatchObject({
        value: { indexedBlock: null },
      })
    },
  )

  it('returns an encoded label rather than a full node for a missing registry name', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} RegistryLabels`]: () => ({
        registry: {
          labelConnection: connection(['a.eth'], null, 1, 1, (name) => ({
            ...v2(name),
            name: null,
            normalizedName: null,
          })).domainConnection,
        },
      }),
    })
    const placeholder = `[${'1'.repeat(64)}]`
    expect(await indexer.getRegistryLabels({ address: ADDRESS })).toMatchObject(
      {
        value: {
          items: [
            {
              name: placeholder,
              displayName: placeholder,
              namehash: namehash('a.eth'),
            },
          ],
        },
      },
    )
  })

  it('omits ownerless reservations from subname pages and the filtered total', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainsByNames`]: () => ({
        domains: [{ ...v2('test.eth'), subregistry: { address: ADDRESS } }],
      }),
      [`${ZIGENS_V1} DomainsByNames`]: () => ({ domains: [] }),
      [`${ZIGENS} RegistryLabels`]: ({ after, first }) => ({
        registry: {
          labelConnection: connection(
            ['a.test.eth', 'b.test.eth'],
            after,
            first,
            2,
            (name) =>
              name.startsWith('a')
                ? { ...v2(name), owner: { id: `0x${'0'.repeat(40)}` } }
                : v2(name),
          ).domainConnection,
        },
      }),
    })
    expect(
      await indexer.getSubnames({
        name: 'test.eth',
        includeTotal: true,
        pageSize: 1,
      }),
    ).toMatchObject({
      value: { items: [], nextCursor: 'a.test.eth', totalCount: 1 },
    })
  })

  it.each(['name', 'expiry', 'created', 'registered'] as const)(
    'resumes %s order after the boundary name disappears',
    async (sort) => {
      let names = ['a.eth', 'b.eth', 'c.eth']
      const { indexer } = indexerWith({
        [`${ZIGENS} DomainConnection`]: ({ after, first }) =>
          connection(names, after, first),
      })
      const query = {
        address: ADDRESS,
        protocol: 'v2',
        relations: ['owner'],
        sort,
        order: 'desc',
        pageSize: 1,
      } as const
      const all = await indexer.getNamesForAddress({ ...query, pageSize: 3 })
      const first = await indexer.getNamesForAddress(query)
      if (all.isErr() || first.isErr() || first.value.nextCursor === null)
        return expect.fail('Missing first page')
      names = names.filter((name) => name !== first.value.items[0]?.name)
      const next = await indexer.getNamesForAddress({
        ...query,
        cursor: first.value.nextCursor,
      })
      expect(next).toMatchObject({
        value: { items: all.value.items.slice(1, 2) },
      })
    },
  )

  it('loads all dashboard roles in one pass across source pages', async () => {
    const names = Array.from({ length: 105 }, (_, i) => `a${i}.eth`)
    const roles = vi.fn(() => rolePage([]))
    const domains = vi.fn<Answer>(({ after, first }) =>
      connection(names, after, first),
    )
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainConnection`]: domains,
      [`${ZIGENS} RoleConnection`]: roles,
    })
    const result = await readAllNames(
      indexer.getNamesForAddress,
      { address: ADDRESS, protocol: 'v2', includeRoles: true },
      { pageSize: 50 },
    )
    expect(
      result.map((rows) => new Set(rows.map((row) => row.name)).size),
    ).toMatchObject({ value: 105 })
    expect(roles).toHaveBeenCalledTimes(1)
    expect(domains).toHaveBeenCalledTimes(2)
  })

  it.each([ZIGENS, ZIGENS_V1])(
    'filters lifecycle events before slicing name history on %s',
    async (source) => {
      const name = 'test.eth'
      const { indexer } = indexerWith({
        [`${ZIGENS} DomainsByNames`]: () => ({
          domains: source === ZIGENS ? [v2(name)] : [],
        }),
        [`${ZIGENS_V1} DomainsByNames`]: () => ({
          domains: source === ZIGENS_V1 ? [v1(name)] : [],
        }),
        [`${source} EventConnection`]: ({ where, first }) => {
          const excluded =
            typeof where === 'object' &&
            where !== null &&
            'type_not_in' in where &&
            Array.isArray(where.type_not_in)
              ? where.type_not_in
              : []
          return events(
            [
              event('NameRegistered', 3970148),
              event('NameRenewed', 3970147),
              event('TextChanged', 3970146, { key: 'url' }),
            ]
              .filter((row) => !excluded.includes(row.type))
              .slice(0, Number(first)),
          )
        },
      })
      expect(
        await indexer.getNameHistory({ name, scope: 'name', pageSize: 1 }),
      ).toMatchObject({ value: { items: [{ type: 'record' }] } })
      expect(
        await indexer.getNameHistory({ name, scope: 'both', pageSize: 1 }),
      ).toMatchObject({ value: { items: [{ type: 'registration' }] } })
    },
  )

  it('skips stale wrapped holders but retains current token holders for lapsed names', async () => {
    const wrapper = '0x0635513f179d50a207757e05759cbd106d7dfce8'
    const other = { id: `0x${'2'.repeat(40)}` }
    const former = {
      ...v1('former.eth'),
      owner: other,
      registrant: other,
      wrappedOwner: { id: ADDRESS },
      registration: {
        registrationDate: '1762113756',
        expiryDate: '1793649756',
      },
      expiryDate: '1801425756',
    }
    const domains = vi.fn(() => ({
      domains: [
        former,
        {
          ...former,
          name: 'wrapped.eth',
          id: namehash('wrapped.eth'),
          owner: { id: wrapper },
        },
      ],
    }))
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainConnection`]: () => connection([], null, 100),
      [`${ZIGENS_V1} Domains`]: domains,
      [`${ZIGENS} DomainsByNames`]: () => ({ domains: [] }),
    })
    expect(
      await indexer.getLapsedNames({
        address: ADDRESS,
        now: new Date('2026-11-17'),
        since: new Date('2026-10-18'),
      }),
    ).toMatchObject({ value: [{ name: 'wrapped.eth' }] })
    expect(domains).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          or: [
            { registrant: ADDRESS },
            { and: [{ wrappedOwner: ADDRESS }, { owner: wrapper }] },
          ],
        }),
      }),
    )
  })
  it('uses the node for an encoded parent and hides expired children from the total', async () => {
    const name = `[${'1'.repeat(64)}].eth`
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainById`]: ({ id }) => ({
        domain:
          id === namehash(name)
            ? { ...v2('known.eth'), id, subregistry: { address: ADDRESS } }
            : null,
      }),
      [`${ZIGENS_V1} DomainById`]: () => ({ domain: null }),
      [`${ZIGENS} RegistryLabels`]: ({ after, first }) => ({
        registry: {
          labelConnection: connection(
            ['live.known.eth', 'old.known.eth'],
            after,
            first,
            2,
            (child) =>
              child.startsWith('old')
                ? { ...v2(child), expiryDate: 1 }
                : v2(child),
          ).domainConnection,
        },
      }),
    })
    expect(
      await indexer.getSubnames({
        name,
        includeExpired: false,
        includeTotal: true,
        pageSize: 1,
      }),
    ).toMatchObject({
      value: { items: [{ name: 'live.known.eth' }], totalCount: 1 },
    })
  })

  it('lists ENSv1 children when an encoded ancestor has a known preimage', async () => {
    const name = `parent.[${'1'.repeat(64)}].eth`
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainById`]: () => ({ domain: null }),
      [`${ZIGENS_V1} DomainById`]: ({ id }) => ({
        domain:
          id === namehash(name) ? { ...v1('parent.known.eth'), id } : null,
      }),
      [`${ZIGENS_V1} Subdomains`]: ({ id }) => ({
        domain: {
          subdomains: id === namehash(name) ? [v1('a.parent.known.eth')] : [],
        },
      }),
    })
    expect(await indexer.getSubnames({ name })).toMatchObject({
      value: { items: [{ name: 'a.parent.known.eth' }] },
    })
  })

  it('counts only distinct held direct children across both versions before slicing', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainConnection`]: ({ after, first }) =>
        connection(
          ['a.eth', 'child.a.eth', 'old.eth'],
          after,
          first,
          3,
          (name) =>
            name === 'old.eth' ? { ...v2(name), expiryDate: 1 } : v2(name),
        ),
      [`${ZIGENS_V1} Domains`]: ({ skip, first }) => ({
        domains: ['a.eth', 'b.eth']
          .slice(Number(skip), Number(skip) + Number(first))
          .map(v1),
      }),
      [`${ZIGENS} DomainsByNames`]: () => ({ domains: [] }),
    })
    const query = {
      address: ADDRESS,
      parent: 'eth',
      relations: ['owner'],
      pageSize: 1,
    } as const
    const first = (
      await indexer.getNamesForAddress({ ...query, includeTotal: true })
    )._unsafeUnwrap()
    expect(first).toMatchObject({
      totalCount: 2,
      items: [{ name: 'a.eth', protocol: 'v2' }],
    })
    expect(
      await indexer.getNamesForAddress({
        ...query,
        cursor: first.nextCursor ?? undefined,
      }),
    ).toMatchObject({
      value: { items: [{ name: 'b.eth' }], nextCursor: null },
    })
  })

  it('resumes after the last ordered name despite insertions, rejecting foreign cursors', async () => {
    let names = ['b.eth', 'c.eth']
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainConnection`]: ({ after, first }) =>
        connection(names, after, first),
    })
    const query = {
      address: ADDRESS,
      protocol: 'v2',
      relations: ['owner'],
      includeTotal: true,
      pageSize: 1,
    } as const
    const first = (await indexer.getNamesForAddress(query))._unsafeUnwrap()
    names = ['a.eth', ...names]
    expect(
      await indexer.getNamesForAddress({
        ...query,
        cursor: first.nextCursor ?? undefined,
      }),
    ).toMatchObject({
      value: { items: [{ name: 'c.eth' }] },
    })
    expect(
      await indexer.getNamesForAddress({ ...query, cursor: 'ordered:bad' }),
    ).toMatchObject({ error: { kind: 'rejected' } })
  })

  it.each([true, false])(
    'sorts the full dashboard stream before releasing the first page (includeTotal: %s)',
    async (includeTotal) => {
      const { indexer } = indexerWith({
        [`${ZIGENS} DomainConnection`]: ({ after, first }) =>
          connection(['-z.eth', 'a.eth'], after, Math.min(Number(first), 1)),
      })
      expect(
        await indexer.getNamesForAddress({
          address: ADDRESS,
          protocol: 'v2',
          relations: ['owner'],
          sort: 'name',
          includeTotal,
          pageSize: 1,
        }),
      ).toMatchObject({
        value: { items: [{ name: 'a.eth' }] },
      })
    },
  )

  it('orders a registrar lease before a wrapped subname expiring during its grace', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS_V1} Domains`]: ({ skip, first }) => ({
        domains: [
          {
            ...v1('sub.a.eth'),
            registration: null,
            owner: { id: '0x0635513f179d50a207757e05759cbd106d7dfce8' },
            wrappedOwner: { id: ADDRESS },
            wrappedDomain: { expiryDate: '2010000000', fuses: 0 },
            expiryDate: '2010000000',
          },
          v1('lease.eth'),
        ].slice(Number(skip), Number(skip) + Number(first)),
      }),
      [`${ZIGENS} DomainsByNames`]: () => ({ domains: [] }),
    })
    expect(
      await indexer.getNamesForAddress({
        address: ADDRESS,
        protocol: 'v1',
        sort: 'expiry',
        pageSize: 1,
      }),
    ).toMatchObject({
      value: { items: [{ name: 'lease.eth' }] },
    })
  })

  it('counts ENSv1 configured records alongside subnames', async () => {
    const { indexer, fetch } = indexerWith({
      [`${ZIGENS_V1} Domains`]: () => ({
        domains: [
          {
            ...v1('legacy.eth'),
            resolver: {
              address: ADDRESS,
              texts: ['avatar'],
              coinTypes: ['60'],
              abis: [1],
            },
          },
        ],
      }),
      [`${ZIGENS} DomainsByNames`]: () => ({ domains: [] }),
    })
    expect(
      await indexer.getNamesForAddress({
        address: ADDRESS,
        protocol: 'v1',
        includeCounts: true,
      }),
    ).toMatchObject({
      value: {
        items: [{ name: 'legacy.eth', recordCount: 3, subnameCount: 0 }],
      },
    })
    expect(String(fetch.mock.calls[0]?.[1]?.body)).toContain('coinTypes')
  })

  it('counts configured records alongside subnames', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainConnection`]: ({ after, first }) =>
        connection(['a.eth'], after, first, 1, (name) => ({
          ...v2(name),
          resolver: {
            address: ADDRESS,
            texts: ['url'],
            coinTypes: ['60', '2147492101'],
          },
        })),
    })
    expect(
      await indexer.getNamesForAddress({
        address: ADDRESS,
        protocol: 'v2',
        relations: ['owner'],
        includeCounts: true,
      }),
    ).toMatchObject({
      value: { items: [{ recordCount: 3, subnameCount: 0 }] },
    })
  })

  const resource = `0x${'1'.repeat(56)}00000002`
  const grant = {
    account: ADDRESS,
    resource,
    contractAddress: ADDRESS,
    permissions: ['SET_TEXT'],
    name: 'a.eth',
    timestamp: 1,
    blockNumber: 1,
    transactionHash: '0x01',
  }
  const rolePage = (nodes: readonly object[]) => ({
    roleConnection: {
      pageInfo: { hasNextPage: false, endCursor: null },
      totalCount: nodes.length,
      edges: nodes.map((node) => ({ node })),
    },
  })

  it('only assigns powers on the current registry and label', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} RoleConnection`]: () =>
        rolePage([
          { ...grant, contractAddress: '0x02' },
          { ...grant, name: 'resolver-only.eth', contractAddress: '0x02' },
          { ...grant, resource: '0x1234' },
          { ...grant, permissions: ['RENEW'] },
        ]),
      [`${ZIGENS} DomainConnection`]: ({ after, first }) =>
        connection(['a.eth', 'resolver-only.eth'], after, first, 2, (name) => ({
          ...v2(name),
          owner: { id: '0x0000000000000000000000000000000000000002' },
          parent: { subregistry: { address: ADDRESS } },
        })),
    })
    expect(
      await indexer.getNamesForAddress({
        address: ADDRESS,
        protocol: 'v2',
        relations: ['role_holder'],
        includeRoles: true,
      }),
    ).toMatchObject({
      value: {
        items: [
          { name: 'a.eth', relations: ['role_holder'], heldPowers: ['renew'] },
        ],
        totalCount: null,
      },
    })
  })

  it('does not attach another holder’s selector on the same resource', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} ResolverRoles`]: () => ({
        ...rolePage([
          grant,
          {
            ...grant,
            account: '0x0000000000000000000000000000000000000002',
            permissions: ['SET_DATA'],
          },
        ]),
        resolver: {
          namedResources: ['text', 'data'].map((recordKind) => ({
            resource,
            protocol: 'v2',
            recordKind,
            recordKey: 'url',
            coinType: '-1',
          })),
        },
      }),
    })
    expect(await indexer.getResolverRoles({ address: ADDRESS })).toMatchObject({
      value: {
        items: [
          { recordResource: { kind: 'text' } },
          { recordResource: { kind: 'data' } },
        ],
      },
    })
  })

  it.each([
    ['text', 'url', '-1', { kind: 'text', key: 'url' }],
    ['data', 'avatar', '-1', { kind: 'data', key: 'avatar' }],
    [
      'interface',
      '0x12345678',
      '-1',
      { kind: 'interface', interfaceId: '0x12345678' },
    ],
    ['addr', '', '2147492101', { kind: 'address', coinType: 2147492101n }],
    ['abi', '', '2', { kind: 'abi', contentType: 2n }],
  ])(
    'links a %s grant to its argument',
    async (recordKind, recordKey, coinType, expected) => {
      const { indexer } = indexerWith({
        [`${ZIGENS} ResolverRoles`]: () => ({
          ...rolePage([
            {
              ...grant,
              permissions: [
                `SET_${recordKind === 'addr' ? 'ADDRESS' : recordKind.toUpperCase()}`,
              ],
            },
          ]),
          resolver: {
            namedResources: [
              { resource, protocol: 'v2', recordKind, recordKey, coinType },
            ],
          },
        }),
      })
      expect(
        await indexer.getResolverRoles({ address: ADDRESS }),
      ).toMatchObject({
        value: { items: [{ recordResource: { ...expected, hash: resource } }] },
      })
    },
  )
  it('keeps only direct ENSv1 children in a parent-filtered address page', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS_V1} Domains`]: () => ({
        domains: [v1('a.test.eth'), v1('b.a.test.eth')],
      }),
      [`${ZIGENS} DomainsByNames`]: () => ({ domains: [] }),
    })
    const page = (
      await indexer.getNamesForAddress({
        address: ADDRESS,
        protocol: 'v1',
        parent: 'test.eth',
      })
    )._unsafeUnwrap()
    expect(page.items.map((row) => row.name)).toEqual(['a.test.eth'])
  })

  it.each([ZIGENS, ZIGENS_V1])(
    'discovers encoded name inventory by node on %s',
    async (source) => {
      const name = 'zZ.eth'
      const resolver = {
        address: ADDRESS,
        texts: ['custom'],
        coinTypes: ['1234'],
      }
      const answer =
        (url: string): Answer =>
        ({ id }) => ({
          domain:
            url === source && id === namehash(name)
              ? { ...(url === ZIGENS ? v2(name) : v1(name)), resolver }
              : null,
          domains: [],
        })
      const { indexer } = indexerWith({
        [`${ZIGENS} ResolverOfName`]: answer(ZIGENS),
        [`${ZIGENS_V1} ResolverOfName`]: answer(ZIGENS_V1),
      })
      expect(
        await indexer.getRecordKeys({
          name: `[${labelhash('zZ').slice(2)}].eth`,
        }),
      ).toMatchObject({
        value: {
          resolver: ADDRESS,
          inventory: { knownKeys: ['text:custom', 'addr:1234'] },
        },
      })
    },
  )

  it('includes binary keys in the active resolver inventory', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} ResolverOfName`]: () => ({
        domains: [
          {
            ...v2('test.eth'),
            resolver: {
              address: ADDRESS,
              dataKeys: ['app:config'],
              interfaces: [{ interfaceId: '0x01ffc9a7' }],
            },
          },
        ],
      }),
      [`${ZIGENS_V1} ResolverOfName`]: () => ({ domains: [] }),
    })
    expect(await indexer.getRecordKeys({ name: 'test.eth' })).toMatchObject({
      value: {
        inventory: { knownKeys: ['data:app:config', 'interface:0x01ffc9a7'] },
      },
    })
  })

  it('discovers binary keys from record writes even when only a value hash is indexed', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} EventConnection`]: () =>
        events([
          event('DataUpdated', 3970146, {
            key: 'binary',
            recordId: '4',
            valueHash: '0x1234',
          }),
        ]),
      [`${ZIGENS_V1} EventConnection`]: () =>
        events([
          event('DataChanged', 3970145, { key: 'legacy', value: '0xab' }),
        ]),
    })
    const result = await indexer.getEvents({
      name: 'test.eth',
      resolver: ADDRESS,
      types: ['record'],
    })
    const items = result.isOk() ? result.value.items : []
    expect(items[0]?.data).not.toHaveProperty('value')
    expect(items).toMatchObject([
      { data: { key: 'data:binary', record_id: '4' } },
      { data: { key: 'data:legacy', value: '0xab' } },
    ])
  })

  it.each(['unavailable RPC', 'oversized scope'])(
    'keeps paged relation history for an %s',
    async (scenario) => {
      const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
        if (String(url).startsWith('https://bigname.example')) {
          return Response.json({
            data: [],
            page: { has_more: true, next_cursor: 'older' },
            meta: { as_of: {} },
          })
        }
        const { query } = JSON.parse(String(init?.body))
        const data = query.includes('RoleConnection')
          ? rolePage([])
          : query.includes('DomainConnection')
            ? connection([], null, 1)
            : query.includes('EventConnection')
              ? events([])
              : { domains: [] }
        return Response.json({ data })
      })
      const { indexer } = indexerWith(
        {},
        {
          fetch,
          bignameApi: 'https://bigname.example',
          readRoleBlocks: () =>
            scenario === 'unavailable RPC'
              ? errAsync(
                  new IndexerReadError({ kind: 'unavailable', cause: 'RPC' }),
                )
              : okAsync(Array.from({ length: 150 }, (_, i) => BigInt(i))),
        },
      )
      const first = (
        await indexer.getAddressHistory({ address: ADDRESS })
      )._unsafeUnwrap()
      await indexer.getAddressHistory({
        address: ADDRESS,
        cursor: first.nextCursor ?? undefined,
      })
      expect(String(fetch.mock.calls.at(-1)?.[0])).toContain('cursor=older')
      expect(String(fetch.mock.calls.at(-1)?.[0])).toContain('relation=any')
    },
  )

  it('includes held-name writes and past grants and revokes without other grantees in the same block', async () => {
    const grant = {
      account: ADDRESS,
      resource: '0x0',
      oldRoleBitmap: '0x0',
      newRoleBitmap: '0x1',
    }
    const { indexer } = indexerWith(
      {
        [`${ZIGENS} RoleConnection`]: () => rolePage([]),
        [`${ZIGENS} DomainConnection`]: ({ after, first }) =>
          connection(['held.eth'], after, first),
        [`${ZIGENS_V1} Domains`]: () => ({ domains: [v1('legacy.eth')] }),
        [`${ZIGENS} DomainsByNames`]: () => ({ domains: [] }),
        [`${ZIGENS} RoleEmitters`]: () => ({ r0: { address: ADDRESS } }),
        [`${ZIGENS_V1} EventConnection`]: ({ where }) => {
          expect(where).toMatchObject({
            or: expect.arrayContaining([{ namehash: namehash('legacy.eth') }]),
          })
          return events([
            {
              ...event('TextChanged', 3970145, { key: 'avatar' }),
              domain: { name: 'legacy.eth' },
            },
          ])
        },
        [`${ZIGENS} EventConnection`]: ({ where }) => {
          expect(where).toMatchObject({
            or: expect.arrayContaining([
              { involved: ADDRESS },
              { namehash: namehash('held.eth') },
              {
                type: 'EACRolesChanged',
                blockNumber_gte: 3970147,
                blockNumber_lte: 3970147,
              },
            ]),
          })
          return events([
            {
              ...event('TextChanged', 3970148, { key: 'url' }),
              namehash: namehash('held.eth'),
              domain: { name: 'held.eth' },
            },
            event('EACRolesChanged', 3970147, {
              ...grant,
              oldRoleBitmap: '0x1',
              newRoleBitmap: '0x0',
            }),
            event(
              'EACRolesChanged',
              3970147,
              {
                ...grant,
                account: '0x0000000000000000000000000000000000000002',
              },
              2,
            ),
            event('EACRolesChanged', 3970146, grant),
          ])
        },
      },
      { readRoleBlocks: () => okAsync([3970147n, 3970146n]) },
    )
    expect(await indexer.getAddressHistory({ address: ADDRESS })).toMatchObject(
      {
        value: {
          items: [
            { name: 'held.eth', type: 'record' },
            { data: { removed_powers: ['registrar'] } },
            { data: { added_powers: ['registrar'] } },
            { name: 'legacy.eth', type: 'record' },
          ],
          totalCount: null,
        },
      },
    )
  })

  it('keeps the first page of general address activity scoped to that address', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} EventConnection`]: ({ where }) => {
        expect(where).toEqual({ involved: ADDRESS, protocol: 'v2' })
        return events([event('Transfer', 3970147, { to: ADDRESS })])
      },
      [`${ZIGENS_V1} EventConnection`]: () => events([]),
    })
    expect(await indexer.getAddressHistory({ address: ADDRESS })).toMatchObject(
      {
        value: { items: [{ type: 'transfer' }] },
      },
    )
  })

  it.each(['address', 'root'])(
    'includes only the grantee’s role events in %s history',
    async (source) => {
      const grant = {
        resource: '0x0',
        oldRoleBitmap: '0x0',
        newRoleBitmap: '0x1',
      }
      const { indexer } = indexerWith({
        [`${ZIGENS} EventConnection`]: ({ where }) => {
          // Zigens only indexes owner, from and to under `involved`.
          if (where && typeof where === 'object' && 'involved' in where)
            return events([])
          return events([
            event('EACRolesChanged', 3970147, {
              ...grant,
              account: '0x0000000000000000000000000000000000000002',
            }),
            event('EACRolesChanged', 3970146, { ...grant, account: ADDRESS }),
          ])
        },
        [`${ZIGENS_V1} EventConnection`]: () => events([]),
        [`${ZIGENS} RoleEmitters`]: () => ({ r0: { address: ADDRESS } }),
      })
      const page = await (source === 'address'
        ? indexer.getAddressHistory({ address: ADDRESS, types: ['permission'] })
        : indexer.getEvents({
            address: ADDRESS,
            contractAddress: ADDRESS,
            kinds: ['RootPermissionChanged'],
          }))
      expect(page).toMatchObject({
        value: { items: [{ data: { address: ADDRESS } }], totalCount: null },
      })
    },
  )

  it.each(['events', 'name', 'address'])(
    'decodes mixed permission emitters in %s history',
    async (source) => {
      const resolver = '0x0000000000000000000000000000000000000002'
      const grant = {
        account: ADDRESS,
        oldRoleBitmap: '0x0',
        newRoleBitmap: '0x1',
        resource: '0x0',
      }
      const { indexer } = indexerWith({
        [`${ZIGENS} DomainsByNames`]: () => ({ domains: [v2('test.eth')] }),
        [`${ZIGENS_V1} DomainsByNames`]: () => ({ domains: [] }),
        [`${ZIGENS} EventConnection`]: () =>
          events([
            event('EACRolesChanged', 3970147, grant),
            {
              ...event('EACRolesChanged', 3970146, grant),
              contractAddress: resolver,
            },
            {
              ...event('EACRolesChanged', 3970145, {
                ...grant,
                oldRoleBitmap: '0x1',
                newRoleBitmap: '0x0',
              }),
              contractAddress: resolver,
            },
          ]),
        [`${ZIGENS_V1} EventConnection`]: () => events([]),
        [`${ZIGENS} RoleEmitters`]: (variables) =>
          Object.fromEntries(
            Object.entries(variables).map(([key, address]) => [
              key,
              address === ADDRESS ? { address } : null,
            ]),
          ),
      })
      const page = await (source === 'name'
        ? indexer.getNameHistory({ name: 'test.eth' })
        : source === 'address'
          ? indexer.getAddressHistory({ address: ADDRESS })
          : indexer.getEvents({}))
      expect(page).toMatchObject({
        value: {
          items: [
            { data: { added_powers: ['registrar'] } },
            { data: { added_powers: ['set_addr'] } },
            { data: { removed_powers: ['set_addr'] } },
          ],
        },
      })
    },
  )

  it('reads ABI and text keys from a specific ENSv1 resolver by namehash', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} ResolverAt`]: () => ({ resolvers: [] }),
      [`${ZIGENS_V1} ResolverAt`]: ({ node, protocol }) => {
        expect([node, protocol]).toEqual([namehash('test.eth'), 'v1'])
        return {
          resolvers: [{ address: ADDRESS, abis: [4, 1], texts: ['avatar'] }],
        }
      },
    })
    const keys = (
      await indexer.getRecordKeys({ name: 'test.eth', resolver: ADDRESS })
    )._unsafeUnwrap()
    expect(keys?.inventory).toMatchObject({
      knownKeys: ['text:avatar'],
      abiContentTypes: [1n, 4n],
    })
  })
  it('merges ENSv2 and ENSv1 names into one sorted page and resumes both', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} RoleConnection`]: () => ({
        roleConnection: {
          pageInfo: { hasNextPage: false, endCursor: null },
          totalCount: 0,
          edges: [],
        },
      }),
      [`${ZIGENS} DomainConnection`]: ({ after, first }) =>
        connection(['a.eth', 'c.eth', 'e.eth'], after, first),
      [`${ZIGENS} DomainsByNames`]: () => ({ domains: [] }),
      [`${ZIGENS_V1} Domains`]: ({ skip, first }) => ({
        domains: ['b.eth', 'd.eth']
          .slice(Number(skip), Number(skip) + Number(first))
          .map(v1),
      }),
    })

    const first = (
      await indexer.getNamesForAddress({ address: ADDRESS, pageSize: 2 })
    )._unsafeUnwrap()
    const second = (
      await indexer.getNamesForAddress({
        address: ADDRESS,
        pageSize: 2,
        cursor: first.nextCursor ?? undefined,
      })
    )._unsafeUnwrap()

    expect(
      first.items.map(({ name, protocol }) => `${name}:${protocol}`),
    ).toEqual(['a.eth:v2', 'b.eth:v1'])
    expect(second.items.map(({ name }) => name)).toEqual(['c.eth', 'd.eth'])
  })

  it('reports no total once zigens v1 has run out, rather than the zigens count alone', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} RoleConnection`]: () => ({
        roleConnection: {
          pageInfo: { hasNextPage: false, endCursor: null },
          totalCount: 0,
          edges: [],
        },
      }),
      [`${ZIGENS} DomainConnection`]: ({ after, first }) =>
        connection(['a.eth', 'c.eth', 'e.eth'], after, first, 3),
      [`${ZIGENS} DomainsByNames`]: () => ({ domains: [] }),
      [`${ZIGENS_V1} Domains`]: () => ({ domains: [v1('b.eth')] }),
    })
    const read = (cursor?: string) =>
      indexer.getNamesForAddress({ address: ADDRESS, pageSize: 2, cursor })

    const first = (await read())._unsafeUnwrap()
    const second = (await read(first.nextCursor ?? undefined))._unsafeUnwrap()

    expect(second.items.map(({ name }) => name)).toEqual(['c.eth', 'e.eth'])
    expect([first.totalCount, second.totalCount]).toEqual([null, null])
  })

  it('pages every name when the role names are too many for one zigens filter', async () => {
    const roleNames = Array.from(
      { length: ZIGENS_NAME_LIMIT + 1 },
      (_, index) => `r${String(index).padStart(4, '0')}.eth`,
    )
    // Each cursor rereads the union; hash each fixture once across all pages.
    const domains = new Map(
      ['a.eth', ...roleNames].map((name) => [name, v2(name)]),
    )
    const { indexer, fetch } = indexerWith({
      [`${ZIGENS} RoleConnection`]: () => ({
        roleConnection: {
          pageInfo: { hasNextPage: false, endCursor: null },
          totalCount: roleNames.length,
          edges: roleNames.map((name) => ({
            cursor: name,
            node: {
              id: name,
              resource: '0x1',
              account: ADDRESS,
              contractAddress: '0x01',
              roleBitmap: '0x1',
              permissions: ['registrar'],
              blockNumber: 1,
              transactionHash: '0x01',
              timestamp: 1,
              name,
            },
          })),
        },
      }),
      // Each term is read on its own: the owner, or at most ZIGENS_NAME_LIMIT role names.
      [`${ZIGENS} DomainConnection`]: ({ where, after, first }) => {
        const term = (where as { or: readonly Record<string, unknown>[] }).or[0]
        const names = Array.isArray(term?.name_in)
          ? term.name_in.map(String)
          : ['a.eth', 'r0000.eth']
        return connection(
          names,
          after,
          first,
          null,
          (name) => domains.get(name) ?? v2(name),
        )
      },
      [`${ZIGENS_V1} Domains`]: () => ({ domains: [] }),
      [`${ZIGENS} DomainsByNames`]: () => ({ domains: [] }),
    })
    const read = (cursor?: string) =>
      indexer.getNamesForAddress({
        address: ADDRESS,
        relations: ['owner', 'role_holder'],
        sort: 'name',
        order: 'asc',
        pageSize: 30,
        cursor,
      })

    const names: string[] = []
    let cursor: string | undefined
    do {
      const page = (await read(cursor))._unsafeUnwrap()
      names.push(...page.items.map(({ name }) => name))
      cursor = page.nextCursor ?? undefined
    } while (cursor)

    expect(names).toEqual(['a.eth', ...roleNames])
    expect(
      fetch.mock.calls.every(
        ([, init]) =>
          !String(init?.body).includes('name_in') ||
          (JSON.parse(String(init?.body)).variables.where.or[0].name_in
            ?.length ?? 0) <= ZIGENS_NAME_LIMIT,
      ),
    ).toBe(true)
  })

  it('uses the linked domain when an ENSv1 resolver event has no name', async () => {
    // Recorded from mainnet: the contenthash of everlight.identitymd.eth.
    const node =
      '0x73ab2c4ff7c9690093cb4cfeee3039bab2e9939ccb3e365fccbe0b892996c4e5'
    const tx =
      '0x7a150f7d89bac80c51e424afd46832bc3e9d976398b1a9255e55a066e647acb0'
    const { indexer } = indexerWith({
      [`${ZIGENS} EventConnection`]: () => events([]),
      [`${ZIGENS_V1} EventConnection`]: () => ({
        eventConnection: {
          pageInfo: { hasNextPage: false, endCursor: null },
          totalCount: null,
          edges: [
            {
              cursor: 'c',
              node: {
                id: `${tx}-917`,
                type: 'ContenthashChanged',
                blockNumber: 26442424,
                transactionHash: tx,
                timestamp: 1795010591,
                contractAddress: '0xf29100983e058b709f3d539b0c765937b804ac15',
                name: null,
                namehash: node,
                domain: { name: 'everlight.identitymd.eth' },
                data: `{"namehash":"${node}","contentHash":"0xe3010170"}`,
              },
            },
          ],
        },
      }),
    })

    const page = (await indexer.getEvents({ order: 'desc' }))._unsafeUnwrap()

    expect(page.items).toMatchObject([
      {
        name: 'everlight.identitymd.eth',
        logIndex: 917,
        type: 'record',
        data: { key: 'contenthash', value: '0xe3010170' },
      },
    ])
  })

  it('lists an ENSv1 name as lapsed only while no ENSv2 reservation holds it', async () => {
    // Both leases ended on 2 November; the subgraph expiry adds the 90-day grace.
    const lapsed = (name: string): V1Domain => ({
      ...v1(name),
      expiryDate: '1801425756',
      registration: {
        registrationDate: '1762113756',
        expiryDate: '1793649756',
      },
    })
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainConnection`]: () => connection([], undefined, 100),
      [`${ZIGENS_V1} Domains`]: ({ skip }) => ({
        domains:
          Number(skip) === 0 ? [lapsed('brewing.eth'), lapsed('gone.eth')] : [],
      }),
      // brewing.eth holds a reservation until 2027-01-01, the way bigname serves it active.
      [`${ZIGENS} DomainsByNames`]: () => ({
        domains: [
          {
            ...v2('brewing.eth'),
            owner: { id: '0x0000000000000000000000000000000000000000' },
            expiryDate: 1799006556,
          },
        ],
      }),
    })

    const names = (
      await indexer.getLapsedNames({
        address: ADDRESS,
        now: new Date('2026-11-17T12:00:00Z'),
        since: new Date('2026-10-18T12:00:00Z'),
      })
    )._unsafeUnwrap()

    expect(
      names.map(
        ({ name, registrationStatus }) => `${name}:${registrationStatus}`,
      ),
    ).toEqual(['gone.eth:expired'])
  })

  it('fails a merged read when either source fails, rather than lose its half', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainConnection`]: ({ after, first }) =>
        connection(['a.eth'], after, first),
    })

    const result = await indexer.getNamesForAddress({
      address: ADDRESS,
      relations: ['owner'],
    })

    expect(result._unsafeUnwrapErr().kind).toBe('unavailable')
  })

  it('looks names up within the most a zigens filter takes, in the order asked', async () => {
    const names = Array.from(
      { length: ZIGENS_NAME_LIMIT + 6 },
      (_, index) => `n${index}.eth`,
    )
    const { indexer, fetch } = indexerWith({
      // Served out of order, as a name filter may answer.
      [`${ZIGENS} DomainsByNames`]: ({ names: batch }) => ({
        domains: [...(batch as readonly string[])].reverse().map(v2),
      }),
      [`${ZIGENS_V1} DomainsByNames`]: () => ({ domains: [] }),
    })

    const details = (await indexer.getNames({ names }))._unsafeUnwrap()

    expect(details.map((detail) => detail?.name)).toEqual(names)
    expect(
      fetch.mock.calls.map(
        ([, init]) => JSON.parse(String(init?.body)).variables.names.length,
      ),
    ).toEqual([300, 300, 300, 106, 300, 300, 300, 106])
  })

  it('reads a name ENSv2 does not hold from ENSv1', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainsByNames`]: () => ({ domains: [] }),
      [`${ZIGENS_V1} DomainsByNames`]: () => ({ domains: [v1('test.eth')] }),
    })

    const detail = (
      await indexer.getNameDetail({ name: 'test.eth' })
    )._unsafeUnwrap()

    expect(detail?.protocol).toBe('v1')
  })

  it('signals the Ethereum-only fallback for an all-EVM search', async () => {
    const { indexer, fetch } = indexerWith({})
    const result = await indexer.getNamesForAddress({
      address: ADDRESS,
      resolvesTo: true,
      coinType: 'evm',
    })
    expect(result).toMatchObject({ error: { kind: 'unsupported' } })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('pages from the original registration into ENSv2 but scopes the current registration to ENSv2', async () => {
    const name = 'test.eth'
    const original = vi.fn(() => events([event('NameRegistered', 3970144)]))
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainsByNames`]: () => ({ domains: [v2(name)] }),
      [`${ZIGENS_V1} DomainsByNames`]: () => ({ domains: [v1(name)] }),
      [`${ZIGENS} EventConnection`]: () =>
        events([event('LabelRegistered', 13000000)]),
      [`${ZIGENS_V1} EventConnection`]: original,
    })
    const query = { name, order: 'asc', pageSize: 1 } as const
    const first = await indexer.getNameHistory(query)
    expect(first).toMatchObject({
      value: { items: [{ kind: 'RegistrationGranted' }] },
    })
    const cursor = first.isOk() ? first.value?.nextCursor : null
    const next = await indexer.getNameHistory({
      ...query,
      cursor: cursor ?? undefined,
    })
    const current = await indexer.getNameHistory({
      name,
      scope: 'registration',
    })
    for (const result of [next, current]) {
      expect(result).toMatchObject({
        value: { items: [{ kind: 'LabelRegistered' }], nextCursor: null },
      })
    }
    expect(original).toHaveBeenCalledTimes(1)
  })

  it('uses the ENSv1 domain date when a reserved name has no linked registration', async () => {
    const name = 'test.eth'
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainsByNames`]: () => ({
        domains: [
          {
            ...v2(name),
            owner: { id: '0x0000000000000000000000000000000000000000' },
          },
        ],
      }),
      [`${ZIGENS_V1} DomainsByNames`]: () => ({
        domains: [{ ...v1(name), registration: null }],
      }),
      [`${ZIGENS_V1} EventConnection`]: () =>
        events([
          event('NameRegistered', 3970144),
          event('NameRegistered', 3000000),
        ]),
    })
    const current = await indexer.getNameHistory({
      name,
      scope: 'registration',
    })
    expect(current).toMatchObject({
      value: { items: [{ blockNumber: 3970144 }] },
    })
  })

  it.each([ZIGENS, ZIGENS_V1])(
    'includes only direct child registrations alongside parent events on %s',
    async (url) => {
      const name = 'test.eth'
      const child = 'sub.test.eth'
      const id = namehash(child)
      const { indexer } = indexerWith({
        [`${ZIGENS} DomainsByNames`]: () => ({
          domains: url === ZIGENS ? [{ ...v2(name), subdomainCount: 1 }] : [],
        }),
        [`${ZIGENS_V1} DomainsByNames`]: () => ({
          domains:
            url === ZIGENS_V1 ? [{ ...v1(name), subdomainCount: 1 }] : [],
        }),
        [`${url} HistoryChildren`]: () => ({
          domain: { subdomains: [{ id, name: child }] },
        }),
        [`${url} EventConnection`]: ({ where }) => {
          expect(where).toMatchObject({
            or: [
              { namehash: namehash(name) },
              { namehash: id, type_in: ['LabelRegistered', 'NameRegistered'] },
            ],
          })
          return events([
            { ...event('NameRegistered', 3970145), namehash: id },
            event('ResolverUpdate', 3970144),
          ])
        },
      })
      const page = await indexer.getNameHistory({
        name,
        includeChildRegistrations: true,
      })
      expect(page).toMatchObject({
        value: {
          items: [
            { name: child, subject: 'child', type: 'registration' },
            { type: 'resolver' },
          ],
        },
      })
    },
  )

  it('reads just the parent by default even when it has children', async () => {
    const name = 'test.eth'
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainsByNames`]: () => ({
        domains: [{ ...v2(name), subdomainCount: 1 }],
      }),
      [`${ZIGENS_V1} DomainsByNames`]: () => ({ domains: [] }),
      [`${ZIGENS} EventConnection`]: ({ where }) => {
        expect(where).toEqual({ namehash: namehash(name), protocol: 'v2' })
        return events([event('LabelRegistered', 3970144)])
      },
    })
    expect(await indexer.getNameHistory({ name })).toMatchObject({
      value: { items: [{ kind: 'LabelRegistered' }] },
    })
  })

  it('keeps addr.reverse history available without enumerating its reverse nodes', async () => {
    const name = 'addr.reverse'
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainsByNames`]: () => ({ domains: [] }),
      [`${ZIGENS_V1} DomainsByNames`]: () => ({
        domains: [{ ...v1(name), subdomainCount: 481988 }],
      }),
      [`${ZIGENS_V1} EventConnection`]: ({ where }) => {
        expect(where).toEqual({ namehash: namehash(name), protocol: 'v1' })
        return events([
          { ...event('ResolverUpdate', 3970144), namehash: namehash(name) },
        ])
      },
    })
    expect(
      await indexer.getNameHistory({ name, includeChildRegistrations: true }),
    ).toMatchObject({
      value: { items: [{ kind: 'ResolverChanged' }] },
    })
  })

  it('reads large ENSv2 parents and their subregistry registrations on one cursor', async () => {
    const name = 'test.eth'
    const child = 'sub.test.eth'
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainsByNames`]: () => ({
        domains: [
          {
            ...v2(name),
            subdomainCount: 50001,
            subregistry: { address: ADDRESS },
          },
        ],
      }),
      [`${ZIGENS_V1} DomainsByNames`]: () => ({ domains: [] }),
      [`${ZIGENS} EventConnection`]: ({ where }) => {
        expect(where).toMatchObject({
          or: [
            { namehash: namehash(name) },
            {
              contractAddress: ADDRESS,
              type_in: ['LabelRegistered', 'NameRegistered'],
            },
          ],
        })
        return events([
          ...['sub.other.eth', 'nested.sub.test.eth'].map((other, index) => ({
            ...event('LabelRegistered', 3970147 - index),
            namehash: namehash(other),
            domain: { name: other },
          })),
          {
            ...event('LabelRegistered', 3970145),
            namehash: namehash(child),
            domain: { name: child },
          },
          event('LabelRegistered', 3970144),
        ])
      },
    })
    expect(
      await indexer.getNameHistory({ name, includeChildRegistrations: true }),
    ).toMatchObject({
      value: {
        items: [{ subject: 'child', name: child }, { kind: 'LabelRegistered' }],
      },
    })
  })

  it('advances past an unrelated registry page without counting its rows', async () => {
    const name = 'test.eth'
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainsByNames`]: () => ({
        domains: [
          {
            ...v2(name),
            subdomainCount: 101,
            subregistry: { address: ADDRESS },
          },
        ],
      }),
      [`${ZIGENS_V1} DomainsByNames`]: () => ({ domains: [] }),
      [`${ZIGENS} EventConnection`]: ({ after }) => {
        const child = after === 'next' ? 'sub.test.eth' : 'sub.other.eth'
        const page = events([
          {
            ...event('LabelRegistered', 3970145),
            namehash: namehash(child),
            domain: { name: child },
          },
        ])
        return {
          eventConnection: {
            ...page.eventConnection,
            totalCount: 2,
            pageInfo: { hasNextPage: after === undefined, endCursor: 'next' },
          },
        }
      },
    })
    const query = { name, includeChildRegistrations: true }
    const first = await indexer.getNameHistory(query)
    expect(first).toMatchObject({ value: { items: [], totalCount: null } })
    const cursor = first.isOk() ? first.value?.nextCursor : null
    expect(
      await indexer.getNameHistory({ ...query, cursor: cursor ?? undefined }),
    ).toMatchObject({
      value: {
        items: [{ name: 'sub.test.eth' }],
        nextCursor: null,
        totalCount: null,
      },
    })
  })

  it('dates ENSv1 events directly and leaves missing dates unknown', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainsByNames`]: () => ({ domains: [] }),
      [`${ZIGENS_V1} DomainsByNames`]: () => ({ domains: [v1('test.eth')] }),
      [`${ZIGENS_V1} EventConnection`]: () =>
        events([
          event(
            'NameRegistered',
            3970144,
            { owner: ADDRESS, expires: 2007950758 },
            60,
          ),
          event('ResolverUpdate', 3970143, { resolver: ADDRESS }, 12),
          { ...event('NameRenewed', 3970142), timestamp: 0 },
        ]),
    })
    const page = (
      await indexer.getNameHistory({ name: 'test.eth' })
    )._unsafeUnwrap()
    expect(page?.items).toMatchObject([
      {
        kind: 'RegistrationGranted',
        logIndex: 60,
        timestamp: new Date(1690405056000),
        data: { registrant: ADDRESS, expires_at: '2007950758' },
      },
      {
        kind: 'ResolverChanged',
        logIndex: 12,
        timestamp: new Date(1690405044000),
      },
      { timestamp: null },
    ])
    expect(page?.items[0]?.data).not.toHaveProperty('token_id')
  })

  it('merges address events from both protocols in block order', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} EventConnection`]: () =>
        events([event('Transfer', 3970145, { to: ADDRESS })]),
      [`${ZIGENS_V1} EventConnection`]: ({ where }) => {
        expect(where).toMatchObject({ involved: ADDRESS, protocol: 'v1' })
        return events([
          event('NameWrapped', 3970146, {
            owner: ADDRESS,
            fuses: 1,
            expiry: 100,
          }),
          event('RegistryTransfer', 3970144, { owner: ADDRESS }),
        ])
      },
    })
    expect(
      (await indexer.getAddressHistory({ address: ADDRESS }))._unsafeUnwrap()
        .items,
    ).toMatchObject([
      {
        type: 'authority',
        data: {
          action: 'name_wrapped',
          owner: ADDRESS,
          fuses: 1,
          expires_at: '100',
        },
      },
      { type: 'transfer', blockNumber: 3970145 },
      { type: 'transfer', data: { to: ADDRESS } },
    ])
  })

  it('reads legacy children from the parent and filters expired leases', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainsByNames`]: () => ({ domains: [] }),
      [`${ZIGENS_V1} DomainsByNames`]: () => ({ domains: [v1('test.eth')] }),
      [`${ZIGENS_V1} Subdomains`]: ({ id }) => {
        expect(id).toBe(namehash('test.eth'))
        return {
          domain: {
            subdomains: [
              { ...v1('old.test.eth'), isLegacy: true },
              { ...v1('expired.test.eth'), registration: { expiryDate: 1 } },
            ],
          },
        }
      },
    })
    expect(
      (await indexer.getSubnames({ name: 'test.eth' }))._unsafeUnwrap().items,
    ).toMatchObject([{ name: 'old.test.eth', isInOldRegistry: true }])
  })

  it('scopes ENSv1 history to the current registration, keeping every row since it began', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} DomainsByNames`]: () => ({ domains: [] }),
      [`${ZIGENS_V1} DomainsByNames`]: () => ({ domains: [v1('test.eth')] }),
      [`${ZIGENS_V1} EventConnection`]: () =>
        events([
          event('NameRenewed', 3970400, { expires: 2039526758 }),
          event('ResolverUpdate', 3970300, { resolver: ADDRESS }),
          event('Transfer', 3970200, { owner: ADDRESS }),
          event('NameRegistered', 3970144, {
            owner: ADDRESS,
            expires: 2007950758,
          }),
          event('ResolverUpdate', 3000000, { resolver: ADDRESS }),
        ]),
    })
    const page = (
      await indexer.getNameHistory({
        name: 'test.eth',
        scope: 'registration',
        pageSize: 10,
      })
    )._unsafeUnwrap()

    expect(
      page?.items.map(({ kind, blockNumber }) => [kind, blockNumber]),
    ).toEqual([
      ['RegistrationRenewed', 3970400],
      ['ResolverChanged', 3970300],
      ['TokenControlTransferred', 3970200],
      ['RegistrationGranted', 3970144],
    ])
  })

  it('reports a block both sources have indexed', async () => {
    const { indexer } = indexerWith({
      [`${ZIGENS} Meta`]: () => ({ _meta: { block: { number: 12 } } }),
      [`${ZIGENS_V1} Meta`]: () => ({ _meta: { block: { number: 10 } } }),
    })

    expect((await indexer.getSyncStatus())._unsafeUnwrap()).toEqual({
      indexedBlock: 10,
    })
  })
})
