import { BignameError, type Subname } from '@ens-apps/indexer/bigname'
import { QueryClient } from '@tanstack/react-query'
import { errAsync, ok, okAsync } from 'neverthrow'
import { keccak256, labelhash, stringToBytes, zeroAddress } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bigname } from '@/lib/bigname'
import {
  getSubnameLabelStatusQueryOptions,
  getSubnamePagesQueryOptions,
  getSubnamesCount,
  getSubnamesCountQueryOptions,
  getSubnamesQueryKey,
  toChainSubnames,
} from './useSubnames'

vi.mock('@/lib/bigname', () => ({
  bigname: { subnames: vi.fn(), name: vi.fn() },
}))

const { mockClient, mockEnsjsGetOwner, mockReadContract } = vi.hoisted(() => {
  const mockReadContract = vi.fn()
  return {
    mockClient: { chain: { id: 11155111 }, readContract: mockReadContract },
    mockEnsjsGetOwner: vi.fn(),
    mockReadContract,
  }
})
vi.mock('@/lib/wagmi/helpers', () => ({
  safeGetClient: () => ok(mockClient),
}))
vi.mock('@ensdomains/ensjs/public/v1', () => ({
  getOwner: mockEnsjsGetOwner,
}))
const { registries, logs } = vi.hoisted(() => ({
  registries: vi.fn(),
  logs: vi.fn(),
}))
vi.mock('@ensdomains/ensjs/public/v2', () => ({
  getNameRegistries: registries,
}))
vi.mock('viem/actions', async (original) => ({
  ...(await original<typeof import('viem/actions')>()),
  getBlockNumber: async () => 12344228n,
  getLogs: logs,
}))

const OWNER = '0x1234567890abcdef1234567890abcdef12345678'

describe('toChainSubnames', () => {
  const child = (label: string, status = 2) => ({
    hash: labelhash(label),
    label,
    state: { status, latestOwner: OWNER, expiry: 1850000000n } as const,
  })

  it('sorts registered children by name and excludes released labels even with a previous owner', () => {
    const page = toChainSubnames('test.eth', [
      child('zebra'),
      child('released', 0),
      child('alpha'),
    ])
    expect(page.totalCount).toBeUndefined()
    expect(page.isPartial).toBe(true)
    expect(page.subnames.map(({ name }) => name)).toEqual([
      'alpha.test.eth',
      'zebra.test.eth',
    ])
  })

  it.each([
    ['', 'secret'],
    ['wrong', 'secret'],
    ['ALICE', 'ALICE'],
    ['nested.label', 'nested.label'],
  ])(
    'uses the encoded hash for an unverified label "%s"',
    (label, original) => {
      const entry = child(original)
      const page = toChainSubnames('test.eth', [{ ...entry, label }])
      expect(page.subnames[0]).toMatchObject({
        name: `[${entry.hash.slice(2)}].test.eth`,
        labelName: null,
      })
    },
  )
})

const row = (label: string, overrides: Partial<Subname> = {}): Subname => ({
  name: `${label}.test.eth`,
  display_name: `${label}.test.eth`,
  namespace: 'ens',
  namehash: '0x01',
  labelhash: labelhash(label),
  owner: OWNER,
  status: 'active',
  ...overrides,
})

const page = (
  data: readonly Subname[],
  {
    total,
    next = null,
  }: { readonly total: number; readonly next?: string | null },
) =>
  okAsync({
    data,
    page: {
      cursor: null,
      next_cursor: next,
      page_size: data.length,
      total_count: total,
      has_more: next !== null,
    },
    meta: { as_of: {} },
  })

const asked = (call = 0) => vi.mocked(bigname.subnames).mock.calls[call]

beforeEach(() => vi.clearAllMocks())

// The first page, as the subnames page reads it, for either era.
const firstPage = async (name: string) =>
  (
    await new QueryClient().fetchInfiniteQuery(
      getSubnamePagesQueryOptions({ name, protocolVersion: 'ENSv1' }),
    )
  ).pages[0]?.subnames ?? []

describe('subname pages', () => {
  it('lists a V1 name’s subnames from bigname, holder as owner', async () => {
    vi.mocked(bigname.subnames).mockReturnValue(
      page([row('sub')], { total: 1 }),
    )

    const subnames = await firstPage('test.eth')

    expect(asked()).toEqual([
      'test.eth',
      {
        namespace: 'ens',
        include_expired: 'false',
        sort: 'name',
        page_size: 100,
        include: ['counts'],
      },
      { signal: expect.any(AbortSignal) },
    ])
    expect(subnames).toEqual([
      {
        name: 'sub.test.eth',
        labelName: 'sub',
        labelhash: labelhash('sub'),
        owner: '0x1234567890AbcdEF1234567890aBcdef12345678',
        protocol: null,
        v1Wrapping: null,
        isInOldRegistry: false,
        subnameCount: undefined,
      },
    ])
  })

  it('carries how bigname says each V1 subname is held, and its count', async () => {
    vi.mocked(bigname.subnames).mockReturnValue(
      page(
        [
          row('plain', {
            ens_v1: { wrapper_state: 'unwrapped' },
            subname_count: 0,
          }),
          row('wrapped', { ens_v1: { wrapper_state: 'wrapped' } }),
          row('free', { ens_v1: { wrapper_state: 'emancipated' } }),
          row('odd', { ens_v1: { wrapper_state: 'unknown' } }),
        ],
        { total: 4 },
      ),
    )

    const subnames = await firstPage('test.eth')

    expect(
      subnames.map(({ v1Wrapping, subnameCount }) => ({
        v1Wrapping,
        subnameCount,
      })),
    ).toEqual([
      { v1Wrapping: { isWrapped: false }, subnameCount: 0 },
      {
        v1Wrapping: {
          isWrapped: true,
          parentCannotControl: false,
          isLocked: false,
        },
        subnameCount: undefined,
      },
      {
        v1Wrapping: {
          isWrapped: true,
          parentCannotControl: true,
          isLocked: false,
        },
        subnameCount: undefined,
      },
      { v1Wrapping: null, subnameCount: undefined },
    ])
  })

  it('marks a locked V1 subname, which its owner cannot unwrap to zero', async () => {
    vi.mocked(bigname.subnames).mockReturnValue(
      page(
        [
          row('locked', { ens_v1: { wrapper_state: 'locked' } }),
          row('free', { ens_v1: { wrapper_state: 'emancipated' } }),
        ],
        { total: 2 },
      ),
    )

    const subnames = await firstPage('test.eth')

    expect(
      subnames.map(({ v1Wrapping }) =>
        v1Wrapping?.isWrapped ? v1Wrapping.isLocked : null,
      ),
    ).toEqual([true, false])
  })

  // WEB-2345: the V1 registry only reads these, so their holder writes the 2017 one.
  it('marks a V1 subname whose record is only in the 2017 registry', async () => {
    vi.mocked(bigname.subnames).mockReturnValue(
      page(
        [
          row('old', { authority: 'ens_v0' }),
          row('moved', { authority: 'ens_v1' }),
        ],
        { total: 2 },
      ),
    )

    const subnames = await firstPage('test.eth')

    expect(subnames.map(({ isInOldRegistry }) => isInOldRegistry)).toEqual([
      true,
      false,
    ])
  })

  it('counts expired children only when asked, as a row’s count does', async () => {
    vi.mocked(bigname.subnames).mockReturnValue(page([], { total: 7 }))

    expect(
      (
        await getSubnamesCount({
          name: 'test.eth',
          protocolVersion: 'ENSv1',
          includeExpired: true,
        })
      )._unsafeUnwrap(),
    ).toBe(7)
    expect(asked()[1]).toMatchObject({ include_expired: 'true' })

    await getSubnamesCount({ name: 'test.eth', protocolVersion: 'ENSv1' })
    expect(asked(1)[1]).toMatchObject({ include_expired: 'false' })
  })

  it('carries the era bigname serves each subname from', async () => {
    vi.mocked(bigname.subnames).mockReturnValue(
      page(
        [
          row('old', { authority: 'ens_v1' }),
          row('new', { authority: 'ens_v2' }),
          row('unsaid'),
        ],
        { total: 3 },
      ),
    )

    const subnames = await firstPage('test.eth')

    expect(subnames.map(({ protocol }) => protocol)).toEqual(['v1', 'v2', null])
  })

  it('asks for counts only on V1 pages', async () => {
    vi.mocked(bigname.subnames).mockReturnValue(page([], { total: 0 }))

    await new QueryClient().fetchInfiniteQuery(
      getSubnamePagesQueryOptions({
        name: 'test.eth',
        protocolVersion: 'ENSv2',
      }),
    )

    expect(asked()[1]).not.toHaveProperty('include')
  })

  it('keeps a child bigname cannot label as its placeholder, and drops rows with no holder', async () => {
    const hash = labelhash('secret')
    vi.mocked(bigname.subnames).mockReturnValue(
      page(
        [
          row('secret', { name: `[${hash.slice(2)}].test.eth` }),
          row('gone', { owner: undefined }),
        ],
        { total: 2 },
      ),
    )

    const subnames = await firstPage('test.eth')

    expect(subnames).toEqual([
      expect.objectContaining({
        name: `[${hash.slice(2)}].test.eth`,
        labelName: null,
        labelhash: hash,
      }),
    ])
  })

  it('names subnames from the parent it was asked about', async () => {
    vi.mocked(bigname.subnames).mockReturnValue(
      page([row('sub', { name: 'sub.[abc].eth' })], { total: 1 }),
    )

    const [subname] = await firstPage('healed.eth')

    expect(subname?.name).toBe('sub.healed.eth')
  })
})

describe('getSubnamePagesQueryOptions', () => {
  const options = getSubnamePagesQueryOptions({
    name: 'test.eth',
    protocolVersion: 'ENSv2',
  })

  it('keeps the count unknown without a V2 subregistry and retries for legacy children', async () => {
    vi.mocked(bigname.subnames).mockReturnValue(
      errAsync(new BignameError({ code: 'stale', message: 'behind' })),
    )
    registries.mockResolvedValue([zeroAddress])
    const client = new QueryClient()
    expect((await client.fetchInfiniteQuery(options)).pages[0]).toStrictEqual({
      subnames: [],
      isPartial: true,
      totalCount: undefined,
      nextCursor: null,
    })
    const count = getSubnamesCountQueryOptions({
      name: 'test.eth',
      protocolVersion: 'ENSv2',
    })
    registries.mockClear()
    expect(await client.fetchQuery(count)).toBeNull()
    expect(registries).not.toHaveBeenCalled()
    vi.mocked(bigname.subnames).mockReturnValue(
      page([row('legacy')], { total: 1 }),
    )
    expect(await client.fetchQuery(count)).toBe(1)
  })

  it.each(['stale', 'network', 'overloaded', 'malformed_response'] as const)(
    'lists current registrations after %s, excluding released labels',
    async (code) => {
      vi.mocked(bigname.subnames).mockReturnValue(
        errAsync(new BignameError({ code, message: 'unavailable' })),
      )
      registries.mockResolvedValue([OWNER])
      const child = (label: string) => ({
        args: { label, labelHash: labelhash(label) },
      })
      logs.mockImplementation(async (_client, { fromBlock, toBlock }) => {
        if (toBlock - fromBlock >= 2000n) throw new Error('range too large')
        return fromBlock <= 12340000n && toBlock >= 12340000n
          ? [child('one'), child('one'), child('old')]
          : []
      })
      mockReadContract.mockImplementation(async ({ args }) => ({
        status: args[0] === BigInt(labelhash('one')) ? 2 : 0,
        latestOwner: OWNER,
        expiry: 1850000000n,
      }))
      const client = new QueryClient()
      const data = await client.fetchInfiniteQuery({
        ...options,
        retry: false,
      })
      expect(data.pages[0]).toMatchObject({
        totalCount: undefined,
        isPartial: true,
        subnames: [{ name: 'one.test.eth', protocol: 'v2' }],
      })
      vi.mocked(bigname.subnames).mockReturnValue(
        page([row('one'), row('legacy')], { total: 2 }),
      )
      expect(
        (await client.fetchInfiniteQuery(options)).pages[0]?.totalCount,
      ).toBe(2)
    },
  )

  it('loads one page with the name’s total', async () => {
    vi.mocked(bigname.subnames).mockReturnValue(
      page([row('a')], { total: 2, next: 'next' }),
    )

    const data = await new QueryClient().fetchInfiniteQuery(options)

    expect(bigname.subnames).toHaveBeenCalledTimes(1)
    expect(data.pages[0]?.totalCount).toBe(2)
  })

  it('reads the next page from bigname’s cursor', async () => {
    vi.mocked(bigname.subnames)
      .mockReturnValueOnce(page([row('a')], { total: 2, next: 'next' }))
      .mockReturnValueOnce(page([row('b')], { total: 2 }))

    const data = await new QueryClient().fetchInfiniteQuery({
      ...options,
      pages: 2,
    })

    expect(asked(1)?.[1]).toMatchObject({ cursor: 'next' })
    expect(
      data.pages.flatMap((p) => p.subnames.map((s) => s.labelName)),
    ).toEqual(['a', 'b'])
  })

  it('has no next page once bigname has no cursor', () => {
    expect(
      options.getNextPageParam(
        { subnames: [], totalCount: 5, nextCursor: null },
        [],
        undefined,
        [],
      ),
    ).toBeUndefined()
  })

  it('is empty for an unindexed name and fails when both sources fail', async () => {
    vi.mocked(bigname.subnames).mockReturnValueOnce(
      errAsync(new BignameError({ code: 'not_found', message: 'gone' })),
    )
    const data = await new QueryClient().fetchInfiniteQuery(options)
    expect(data.pages[0]).toEqual({
      subnames: [],
      totalCount: 0,
      nextCursor: null,
    })

    registries.mockRejectedValueOnce(new Error('offline'))
    vi.mocked(bigname.subnames).mockReturnValueOnce(
      errAsync(new BignameError({ code: 'overloaded', message: 'busy' })),
    )
    await expect(
      new QueryClient().fetchInfiniteQuery(options),
    ).rejects.toMatchObject({ _tag: 'GetSubnamesError' })
  })

  it('is invalidated by the name’s subnames key', async () => {
    vi.mocked(bigname.subnames).mockReturnValue(page([row('a')], { total: 1 }))
    const queryClient = new QueryClient()
    await queryClient.fetchInfiniteQuery(options)

    await queryClient.invalidateQueries({
      queryKey: getSubnamesQueryKey({
        name: 'test.eth',
        protocolVersion: 'ENSv2',
      }),
      refetchType: 'none',
    })

    expect(queryClient.getQueryState(options.queryKey)?.isInvalidated).toBe(
      true,
    )
  })
})

describe('getSubnamesCountQueryOptions', () => {
  it('distinguishes an unknown V1 count from a failed deletion preflight', async () => {
    vi.mocked(bigname.subnames).mockReturnValue(
      errAsync(new BignameError({ code: 'stale', message: 'behind' })),
    )
    const params = { name: 'legacy.eth', protocolVersion: 'ENSv1' } as const
    registries.mockClear()
    expect(await getSubnamesCount(params)).toEqual(ok(null))
    expect(registries).not.toHaveBeenCalled()
    expect(
      (await getSubnamesCount({ ...params, includeExpired: true })).isErr(),
    ).toBe(true)
  })
  it.each(['ENSv1', 'ENSv2'] as const)(
    'reads the %s count as bigname’s total, without listing the subnames',
    async (protocolVersion) => {
      vi.mocked(bigname.subnames).mockReturnValue(
        page([row('a')], { total: 7 }),
      )

      const count = await new QueryClient().fetchQuery(
        getSubnamesCountQueryOptions({ name: 'test.eth', protocolVersion }),
      )

      expect(count).toBe(7)
      expect(asked()?.[1]).toMatchObject({ page_size: 1 })
    },
  )
})

describe('getSubnameLabelStatusQueryOptions', () => {
  const REGISTRY = '0x1111111111111111111111111111111111111111'
  const v2Status = () =>
    new QueryClient().fetchQuery(
      getSubnameLabelStatusQueryOptions({
        name: 'test.eth',
        label: 'sub',
        protocolVersion: 'ENSv2',
        registryAddress: REGISTRY,
      }),
    )

  it('asks the subregistry about the label, not bigname', async () => {
    mockReadContract.mockResolvedValue(2)

    expect(await v2Status()).toBe('registered')
    expect(mockReadContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: REGISTRY,
        functionName: 'getStatus',
        args: [BigInt(keccak256(stringToBytes('sub')))],
      }),
    )
    expect(bigname.name).not.toHaveBeenCalled()
  })

  it('is available once a label has expired, and tells a reservation apart', async () => {
    mockReadContract.mockResolvedValue(0)
    expect(await v2Status()).toBe('available')

    mockReadContract.mockResolvedValue(1)
    expect(await v2Status()).toBe('reserved')
  })

  it('fails on a status the registry does not define', async () => {
    mockReadContract.mockResolvedValue(3)

    await expect(v2Status()).rejects.toThrow()
  })

  const v1Status = () =>
    new QueryClient().fetchQuery(
      getSubnameLabelStatusQueryOptions({
        name: 'test.eth',
        label: 'sub',
        protocolVersion: 'ENSv1',
      }),
    )

  it('reads a V1 subname from the registry, not the indexer', async () => {
    mockEnsjsGetOwner.mockResolvedValue({
      owner: OWNER,
      ownershipLevel: 'registry',
    })

    expect(await v1Status()).toBe('registered')
    expect(mockEnsjsGetOwner).toHaveBeenCalledWith(mockClient, {
      name: 'sub.test.eth',
    })
    expect(bigname.name).not.toHaveBeenCalled()
  })

  it('is available when the V1 registry has no owner for the subname', async () => {
    mockEnsjsGetOwner.mockResolvedValue(null)

    expect(await v1Status()).toBe('available')
  })
})
