import { BignameError } from '@ens-apps/indexer/bigname'
import { getRecords as readRecords } from '@ensdomains/ensjs/public'
import { getRecordKeys } from '@ensdomains/ensjs/public/v2'
import { QueryClient } from '@tanstack/react-query'
import { errAsync, ok, okAsync } from 'neverthrow'
import { type Address, namehash, zeroAddress } from 'viem'
import { getBlockNumber } from 'viem/actions'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bigname } from '@/lib/bigname'
import { resolveV2EthOwner } from '@/utils/ens/resolveEnsOwner'
import {
  getProfile,
  getProfileQueryOptions,
  isUnindexedResolver,
  parseRecordKeys,
} from './useProfile'
import { getRecords } from './useRecords'

const { mockReadContract, legacyLogs, codeAt } = vi.hoisted(() => ({
  mockReadContract: vi.fn(),
  legacyLogs: vi.fn(),
  codeAt: vi.fn(),
}))

vi.mock('@/lib/bigname', () => ({
  bigname: { nameRecords: vi.fn(), resolverRecords: vi.fn() },
}))
vi.mock('./useRecords', () => ({ getRecords: vi.fn() }))
vi.mock('@ensdomains/ensjs/public', async (original) => ({
  ...(await original<typeof import('@ensdomains/ensjs/public')>()),
  getRecords: vi.fn(),
}))
vi.mock('viem/actions', async (original) => ({
  ...(await original<typeof import('viem/actions')>()),
  getBlockNumber: vi.fn(),
  getLogs: legacyLogs,
  getCode: codeAt,
}))
vi.mock('@ensdomains/ensjs/public/v2', () => ({ getRecordKeys: vi.fn() }))
vi.mock('@/utils/ens/resolveEnsOwner', () => ({
  resolveV2EthOwner: vi.fn(),
  getExpiredV2Token: vi.fn(),
}))
vi.mock('viem/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('viem/utils')>()),
  getAction: () => mockReadContract,
}))

const OWN_RESOLVER: Address = '0x231b0Ee14048e9dCcD1d247744d114a4EB5E8E63'
const PARENT_RESOLVER: Address = '0x6C9Fb0A64dcE231A971ba3407D058F23E97Acad0'
const LEGACY_RESOLVER: Address = '0x2222222222222222222222222222222222222222'
const V2_OWNER: Address = '0x1111111111111111111111111111111111111111'
const ETH_REGISTRY: Address = '0x00000000000000000000000000000000000e2000'

const inventory = (
  knownKeys: readonly string[],
  unsupportedKeys: readonly string[] = [],
  resolver: Address | null = null,
) =>
  vi.mocked(bigname.nameRecords).mockReturnValue(
    okAsync({
      data: {
        namespace: 'ens',
        resolver: resolver ? { chain_id: 1, address: resolver } : null,
        records: {},
        inventory: {
          known_keys: knownKeys,
          unset_keys: [],
          unsupported_keys: unsupportedKeys,
          abi_content_types: [],
        },
      },
      meta: { as_of: {} },
    }),
  )

const resolverInventory = (
  knownKeys: readonly string[],
  resolver = PARENT_RESOLVER,
) =>
  vi.mocked(bigname.resolverRecords).mockReturnValue(
    okAsync({
      data: {
        namespace: 'ens',
        resolver: {
          chain_id: 1,
          address: resolver.toLowerCase() as Address,
        },
        records: {},
        inventory: {
          known_keys: knownKeys,
          unset_keys: [],
          unsupported_keys: [],
          abi_content_types: [],
        },
      },
      meta: { as_of: {} },
    }),
  )

const requested = () => vi.mocked(getRecords).mock.calls[0]?.[0]

describe('parseRecordKeys', () => {
  it('reads text keys and coin types from bigname record keys', () => {
    expect(
      parseRecordKeys([
        'text:com.github',
        'addr:60',
        'addr:2147483658',
        'avatar',
        'contenthash',
        'addr:not-a-number',
        'addr:',
        'addr:01',
        'addr:0x3c',
      ]),
    ).toEqual({ texts: ['com.github', 'avatar'], coins: [60, 2147483658] })
  })
})

describe('getProfile', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getRecords).mockReturnValue(okAsync({}) as never)
  })

  it('reads on-chain every key bigname lists, with the defaults', async () => {
    inventory(['text:com.github', 'addr:2147483658'])

    await getProfile({ name: 'alice.eth' })

    expect(bigname.nameRecords).toHaveBeenCalledWith('alice.eth', {
      namespace: 'ens',
      include: ['inventory'],
    })
    expect(requested()?.texts).toEqual(
      expect.arrayContaining(['com.github', 'description', 'avatar']),
    )
    expect(requested()?.coins).toEqual(
      expect.arrayContaining([2147483658, 60, 0]),
    )
  })

  it('still reads a key bigname cannot serve', async () => {
    inventory([], ['text:org.custom'])

    await getProfile({ name: 'alice.eth' })

    expect(requested()?.texts).toContain('org.custom')
  })

  it('reads the defaults for an unindexed name or an overloaded indexer', async () => {
    vi.mocked(bigname.nameRecords).mockReturnValue(
      errAsync(new BignameError({ code: 'not_found', message: 'gone' })),
    )
    expect((await getProfile({ name: 'nope.eth' })).isOk()).toBe(true)
    expect(requested()?.texts).toContain('description')

    vi.mocked(bigname.nameRecords).mockReturnValue(
      errAsync(new BignameError({ code: 'overloaded', message: 'busy' })),
    )
    expect(await getProfile({ name: 'busy.eth' })).toMatchObject({
      value: { isPartial: true },
    })
  })

  it('uses the legacy registry resolver inventory when normal resolution is empty and the name is stale', async () => {
    vi.mocked(bigname.nameRecords).mockReturnValue(
      errAsync(new BignameError({ code: 'stale', message: 'behind' })),
    )
    mockReadContract.mockResolvedValueOnce(LEGACY_RESOLVER)
    resolverInventory(['text:legacy', 'addr:2'], LEGACY_RESOLVER)
    await getProfile({ name: 'lapsed.eth' })
    const request = vi.mocked(getRecords).mock.lastCall?.[0]
    expect(request?.resolver).toEqual({ address: LEGACY_RESOLVER })
    expect(request?.texts).toContain('legacy')
    expect(request?.coins).toContain(2)
    expect(getRecordKeys).not.toHaveBeenCalled()
  })

  it('keeps direct legacy records when the expanded read exceeds the RPC limit', async () => {
    inventory(['text:indexed'])
    mockReadContract.mockResolvedValueOnce(LEGACY_RESOLVER)
    resolverInventory(['text:legacy'], LEGACY_RESOLVER)
    const defaults = {
      resolverAddress: LEGACY_RESOLVER,
      texts: [{ key: 'name', value: 'Alice' }],
      coins: [],
      contentHash: null,
      abi: null,
    }
    const actual =
      await vi.importActual<typeof import('./useRecords')>('./useRecords')
    vi.mocked(readRecords).mockRejectedValueOnce(new Error('RPC limit'))
    vi.mocked(getRecords)
      .mockReturnValueOnce(
        okAsync({ ...defaults, resolverAddress: zeroAddress }),
      )
      .mockReturnValueOnce(okAsync(defaults))
      .mockImplementationOnce(actual.getRecords)
    const client = new QueryClient()
    const options = getProfileQueryOptions({ name: 'lapsed.eth' })
    const inventoryRead = vi
      .mocked(bigname.resolverRecords)
      .getMockImplementation()
    if (inventoryRead === undefined)
      throw new Error('Missing resolver inventory')
    let initial: unknown
    vi.mocked(bigname.resolverRecords).mockImplementationOnce((...args) => {
      initial = client.getQueryData(options.queryKey)
      return inventoryRead(...args)
    })
    const profile = await client.fetchQuery(options)
    expect(initial).toEqual({ records: defaults, isPartial: true })
    expect(vi.mocked(getRecords).mock.calls[1]?.[0].texts).not.toContain(
      'legacy',
    )
    expect(vi.mocked(getRecords).mock.calls[2]?.[0].texts).toContain('legacy')
    expect(vi.mocked(getRecords).mock.calls[1]?.[0].texts).not.toContain(
      'indexed',
    )
    expect(vi.mocked(getRecords).mock.calls[2]?.[0].texts).toContain('indexed')
    expect(profile).toEqual({ records: defaults, isPartial: true })
  })

  it('does not show the legacy records of a name held in ENSv2', async () => {
    inventory([])
    vi.mocked(resolveV2EthOwner).mockResolvedValueOnce({
      owner: V2_OWNER,
      registryAddress: ETH_REGISTRY,
    })
    mockReadContract.mockResolvedValueOnce(LEGACY_RESOLVER)

    const profile = await getProfile({ name: 'taken.eth' })

    expect(profile._unsafeUnwrap()).toEqual({ records: {} })
    expect(getRecords).toHaveBeenCalledOnce()
  })
})

describe('isUnindexedResolver', () => {
  it.each([
    {
      case: 'bigname has no resolver for the name',
      indexed: null,
      answering: PARENT_RESOLVER,
      expected: true,
    },
    {
      case: 'bigname names another resolver',
      indexed: OWN_RESOLVER,
      answering: PARENT_RESOLVER,
      expected: true,
    },
    {
      case: 'bigname names the answering resolver',
      indexed: PARENT_RESOLVER.toLowerCase() as Address,
      answering: PARENT_RESOLVER,
      expected: false,
    },
    {
      case: 'bigname has not indexed the name',
      indexed: undefined,
      answering: PARENT_RESOLVER,
      expected: false,
    },
    {
      case: 'no resolver answered',
      indexed: null,
      answering: undefined,
      expected: false,
    },
  ] as const)('$case: $expected', ({ indexed, answering, expected }) => {
    expect(
      isUnindexedResolver({
        indexedResolver: indexed,
        answeringResolver: answering,
      }),
    ).toBe(expected)
  })
})

describe('getProfile with a resolver bigname does not attribute', () => {
  const answer = () =>
    vi.mocked(getRecords).mockReturnValue(
      okAsync({
        resolverAddress: PARENT_RESOLVER,
        texts: [],
        coins: [],
        contentHash: null,
        abi: null,
      }),
    )

  it('publishes the answering resolver defaults while log discovery is still running', async () => {
    answer()
    const failure = errAsync<never, BignameError>(
      new BignameError({ code: 'network', message: 'offline' }),
    )
    vi.mocked(bigname.nameRecords).mockReturnValue(failure)
    vi.mocked(bigname.resolverRecords).mockReturnValue(failure)
    const client = new QueryClient()
    const options = getProfileQueryOptions({ name: 'alice.eth' })
    let initial: unknown
    vi.mocked(getRecordKeys).mockImplementation(async () => {
      initial = client.getQueryData(options.queryKey)
      return { texts: ['custom'], coinTypes: [] }
    })
    const result = await client.fetchQuery(options)
    expect(initial).toMatchObject({
      records: { resolverAddress: PARENT_RESOLVER },
      isPartial: true,
    })
    expect(result.isPartial).toBeFalsy()
    expect(vi.mocked(getRecords).mock.lastCall?.[0].texts).toContain('custom')
  })

  it('tries the answering resolver when the name has no indexed entry', async () => {
    answer()
    vi.mocked(bigname.nameRecords).mockReturnValue(
      errAsync(new BignameError({ code: 'not_found', message: 'unindexed' })),
    )
    resolverInventory(['text:custom', 'addr:2'])
    await getProfile({ name: 'child.alice.eth' })
    expect(vi.mocked(getRecords).mock.lastCall?.[0].texts).toContain('custom')
    expect(vi.mocked(getRecords).mock.lastCall?.[0].coins).toContain(2)
    expect(getRecordKeys).not.toHaveBeenCalled()
  })

  it('uses the resolver inventory for records predating the V2 registry', async () => {
    answer()
    vi.mocked(bigname.nameRecords).mockReturnValue(
      errAsync(new BignameError({ code: 'stale', message: 'behind' })),
    )
    resolverInventory(['text:legacy', 'addr:2'])
    await getProfile({ name: 'alice.eth' })
    const reread = vi.mocked(getRecords).mock.calls[1]?.[0]
    expect(reread?.texts).toContain('legacy')
    expect(reread?.coins).toContain(2)
    expect(getRecordKeys).not.toHaveBeenCalled()
  })

  it.each([
    'stale',
    'network',
    'malformed_response',
    'request_timeout',
    'overloaded',
  ] as const)(
    'recovers public resolver events before V2 when both inventories fail: %s',
    async (code) => {
      const resolverAddress = '0x8FADE66B79cC9f707aB26799354482EB93a5B7dD'
      const failure = errAsync<never, BignameError>(
        new BignameError({ code, message: 'unavailable' }),
      )
      vi.mocked(bigname.nameRecords).mockReturnValue(failure)
      vi.mocked(bigname.resolverRecords).mockReturnValue(failure)
      vi.mocked(getRecords).mockReturnValue(
        okAsync({
          resolverAddress,
          texts: [],
          coins: [],
          contentHash: null,
          abi: null,
        }),
      )
      legacyLogs.mockImplementation(
        async (_, { address, args, event, fromBlock, toBlock }) => {
          if (
            address !== resolverAddress ||
            args.node !== namehash('alice.eth') ||
            fromBlock > 12_230_000n ||
            toBlock !== 'latest'
          )
            return []
          if (event.name === 'AddressChanged')
            return [{ args: { coinType: 2n } }]
          return [
            { args: { key: event.inputs.length === 4 ? 'custom' : 'older' } },
          ]
        },
      )
      await getProfile({ name: 'alice.eth' })
      const reread = vi.mocked(getRecords).mock.calls[1]?.[0]
      expect(reread?.texts).toEqual(expect.arrayContaining(['custom', 'older']))
      expect(reread?.coins).toContain(2)
      expect(legacyLogs).toHaveBeenCalledTimes(3)
      expect(codeAt).not.toHaveBeenCalled()
      expect(getRecordKeys).not.toHaveBeenCalled()
    },
  )

  it('forwards cancellation and skips a reread after late inventory success', async () => {
    answer()
    inventory([])
    resolverInventory(['text:extra'])
    const controller = new AbortController()
    const response = vi.mocked(bigname.resolverRecords).getMockImplementation()
    if (response === undefined) throw new Error('missing inventory')
    vi.mocked(bigname.resolverRecords).mockImplementationOnce((...args) => {
      controller.abort()
      return response(...args)
    })
    await getProfile({ name: 'alice.eth' }, controller.signal)
    expect(vi.mocked(bigname.resolverRecords).mock.calls[0]?.[3]?.signal).toBe(
      controller.signal,
    )
    expect(getRecords).toHaveBeenCalledOnce()
  })

  it('requests the full resolver history without a head lookup or range cap', async () => {
    answer()
    inventory([])
    vi.mocked(bigname.resolverRecords).mockReturnValue(
      errAsync(new BignameError({ code: 'network', message: 'offline' })),
    )
    vi.mocked(getRecordKeys).mockResolvedValue({
      texts: ['older'],
      coinTypes: [],
    })
    await getProfile({ name: 'alice.eth' })
    expect(getRecordKeys).toHaveBeenCalledOnce()
    expect(getRecordKeys).toHaveBeenCalledWith(expect.anything(), {
      name: 'alice.eth',
      resolverAddress: PARENT_RESOLVER,
    })
    expect(vi.mocked(getRecords).mock.calls[1]?.[0]?.texts).toContain('older')
    expect(getBlockNumber).not.toHaveBeenCalled()
  })

  it('keeps defaults as partial data without retrying rejected ranges', async () => {
    answer()
    inventory([])
    vi.mocked(bigname.resolverRecords).mockReturnValue(
      errAsync(new BignameError({ code: 'stale', message: 'behind' })),
    )
    vi.mocked(getRecordKeys).mockRejectedValue(new Error('range too large'))
    expect(await getProfile({ name: 'alice.eth' })).toMatchObject({
      value: { records: { resolverAddress: PARENT_RESOLVER }, isPartial: true },
    })
    expect(getRecordKeys).toHaveBeenCalledOnce()
  })
  it.each(['name', 'resolver'])(
    'discovers non-default keys when the %s snapshot is stale',
    async (source) => {
      const stale = errAsync<never, BignameError>(
        new BignameError({ code: 'stale', message: 'snapshot unavailable' }),
      )
      inventory([])
      if (source === 'name')
        vi.mocked(bigname.nameRecords).mockReturnValue(stale)
      vi.mocked(bigname.resolverRecords).mockReturnValue(stale)
      answer()
      const actual =
        await vi.importActual<typeof import('./useRecords')>('./useRecords')
      vi.mocked(readRecords).mockRejectedValueOnce(new Error('RPC limit'))
      vi.mocked(getRecords)
        .mockReturnValueOnce(
          okAsync({
            resolverAddress: PARENT_RESOLVER,
            texts: [],
            coins: [],
            contentHash: null,
            abi: null,
          }),
        )
        .mockImplementationOnce(actual.getRecords)
      vi.mocked(getRecordKeys).mockResolvedValueOnce({
        texts: ['test'],
        coinTypes: [60n],
      })

      const client = new QueryClient({
        defaultOptions: { queries: { staleTime: Infinity } },
      })
      const options = getProfileQueryOptions({ name: 'coinbasey.eth' })
      expect(await client.fetchQuery(options)).toHaveProperty('isPartial', true)

      const read =
        source === 'name' ? bigname.nameRecords : bigname.resolverRecords
      expect(vi.mocked(read).mock.calls.length).toBeGreaterThan(1)
      expect(getRecordKeys).toHaveBeenNthCalledWith(1, expect.anything(), {
        resolverAddress: PARENT_RESOLVER,
        name: 'coinbasey.eth',
      })
      expect(requested()?.coins).toContain(60)
      expect(vi.mocked(getRecords).mock.calls[1]?.[0]?.texts).toContain('test')
      if (source === 'name') expect(bigname.resolverRecords).toHaveBeenCalled()
      inventory(['text:recovered'], [], PARENT_RESOLVER)
      await client.fetchQuery(options)
      expect(vi.mocked(getRecords).mock.lastCall?.[0].texts).toContain(
        'recovered',
      )
    },
  )

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getRecordKeys).mockReset()
  })

  it('reads the keys the answering resolver holds for the name', async () => {
    inventory([])
    const linkedRecords = { texts: [{ key: 'test', value: 'test' }] }
    vi.mocked(getRecords)
      .mockReturnValueOnce(
        okAsync({ resolverAddress: PARENT_RESOLVER }) as never,
      )
      .mockReturnValueOnce(okAsync(linkedRecords) as never)
    resolverInventory(['text:test', 'addr:60'])

    const profile = await getProfile({ name: '1.dragonsy.eth' })

    expect(bigname.resolverRecords).toHaveBeenCalledWith(
      expect.any(Number),
      PARENT_RESOLVER.toLowerCase(),
      { name: '1.dragonsy.eth', values: false, include: ['inventory'] },
      { signal: undefined },
    )
    const reread = vi.mocked(getRecords).mock.calls[1]?.[0]
    expect(reread?.texts).toEqual(
      expect.arrayContaining(['test', 'description']),
    )
    expect(reread).not.toHaveProperty('resolver')
    expect(profile._unsafeUnwrap()).toEqual({ records: linkedRecords })
  })

  it('reads once when bigname attributes the answering resolver', async () => {
    inventory([], [], PARENT_RESOLVER)
    vi.mocked(getRecords).mockReturnValue(
      okAsync({ resolverAddress: PARENT_RESOLVER }) as never,
    )

    await getProfile({ name: 'alice.eth' })

    expect(bigname.resolverRecords).not.toHaveBeenCalled()
    expect(getRecords).toHaveBeenCalledOnce()
  })

  it('keeps the records it has when the re-read fails', async () => {
    inventory([])
    const records = { resolverAddress: PARENT_RESOLVER }
    vi.mocked(getRecords)
      .mockReturnValueOnce(okAsync(records) as never)
      .mockReturnValueOnce(errAsync(new Error('timed out')) as never)
    resolverInventory(['text:test'])

    const profile = await getProfile({ name: '1.dragonsy.eth' })

    expect(profile).toEqual(ok({ records, isPartial: true }))
  })

  it('reads the keys on-chain when bigname has none for the resolver', async () => {
    inventory([])
    vi.mocked(getRecords)
      .mockReturnValueOnce(
        okAsync({ resolverAddress: PARENT_RESOLVER }) as never,
      )
      .mockReturnValueOnce(okAsync({}) as never)
    vi.mocked(bigname.resolverRecords).mockReturnValue(
      errAsync(new BignameError({ code: 'not_found', message: 'gone' })),
    )
    vi.mocked(getRecordKeys).mockResolvedValue({
      texts: ['test'],
      coinTypes: [60n],
    })

    await getProfile({ name: '1.dragonsy.eth' })

    expect(getRecordKeys).toHaveBeenCalledWith(expect.anything(), {
      resolverAddress: PARENT_RESOLVER,
      name: '1.dragonsy.eth',
    })
    expect(vi.mocked(getRecords).mock.calls[1]?.[0]?.texts).toContain('test')
  })

  it('keeps the records it has when neither bigname nor the logs have keys', async () => {
    inventory([])
    const records = { resolverAddress: PARENT_RESOLVER }
    vi.mocked(getRecords).mockReturnValue(okAsync(records) as never)
    vi.mocked(bigname.resolverRecords).mockReturnValue(
      errAsync(new BignameError({ code: 'not_found', message: 'gone' })),
    )
    vi.mocked(getRecordKeys).mockRejectedValue(new Error('range too large'))

    const profile = await getProfile({ name: '1.dragonsy.eth' })

    expect(profile).toEqual(ok({ records, isPartial: true }))
    expect(getRecords).toHaveBeenCalledOnce()
  })
})
