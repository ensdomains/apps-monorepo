import { BignameError } from '@ens-apps/indexer/bigname'
import { getRecordKeys } from '@ensdomains/ensjs/public/v2'
import { errAsync, okAsync } from 'neverthrow'
import type { Address } from 'viem'
import { getBlockNumber } from 'viem/actions'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bigname } from '@/lib/bigname'
import { resolveV2EthOwner } from '@/utils/ens/resolveEnsOwner'
import { getProfile, isUnindexedResolver, parseRecordKeys } from './useProfile'
import { getRecords } from './useRecords'

const { mockReadContract } = vi.hoisted(() => ({ mockReadContract: vi.fn() }))

vi.mock('@/lib/bigname', () => ({
  bigname: { nameRecords: vi.fn(), resolverRecords: vi.fn() },
}))
vi.mock('./useRecords', () => ({ getRecords: vi.fn() }))
vi.mock('viem/actions', async (original) => ({
  ...(await original<typeof import('viem/actions')>()),
  getBlockNumber: vi.fn(),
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

const resolverInventory = (knownKeys: readonly string[]) =>
  vi.mocked(bigname.resolverRecords).mockReturnValue(
    okAsync({
      data: {
        namespace: 'ens',
        resolver: {
          chain_id: 1,
          address: PARENT_RESOLVER.toLowerCase() as Address,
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

  it('reads the defaults for a name bigname has not indexed, and fails on other errors', async () => {
    vi.mocked(bigname.nameRecords).mockReturnValue(
      errAsync(new BignameError({ code: 'not_found', message: 'gone' })),
    )
    expect((await getProfile({ name: 'nope.eth' })).isOk()).toBe(true)
    expect(requested()?.texts).toContain('description')

    vi.mocked(bigname.nameRecords).mockReturnValue(
      errAsync(new BignameError({ code: 'overloaded', message: 'busy' })),
    )
    expect(
      (await getProfile({ name: 'busy.eth' }))._unsafeUnwrapErr()._tag,
    ).toBe('GetProfileError')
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
  it.each(['name', 'resolver'])(
    'discovers non-default keys when the %s snapshot is stale',
    async (source) => {
      const stale = errAsync<never, BignameError>(
        new BignameError({ code: 'stale', message: 'snapshot unavailable' }),
      )
      inventory([])
      if (source === 'name')
        vi.mocked(bigname.nameRecords).mockReturnValue(stale)
      else vi.mocked(bigname.resolverRecords).mockReturnValue(stale)
      vi.mocked(getBlockNumber).mockResolvedValue(12_344_228n)
      vi.mocked(getRecords).mockReturnValue(
        okAsync({
          resolverAddress: PARENT_RESOLVER,
          texts: [],
          coins: [],
          contentHash: null,
          abi: null,
        }),
      )
      vi.mocked(getRecordKeys)
        .mockResolvedValueOnce({ texts: ['test'], coinTypes: [60n] })
        .mockRejectedValueOnce(new Error('pruned'))

      await getProfile({ name: 'coinbasey.eth' })

      const read =
        source === 'name' ? bigname.nameRecords : bigname.resolverRecords
      expect(vi.mocked(read).mock.calls.length).toBeGreaterThan(1)
      expect(getRecordKeys).toHaveBeenNthCalledWith(
        1,
        expect.anything(),
        expect.objectContaining({
          fromBlock: 12_342_229n,
          toBlock: 12_344_228n,
        }),
      )
      expect(requested()?.coins).toContain(60)
      expect(vi.mocked(getRecords).mock.calls[1]?.[0]?.texts).toContain('test')
      if (source === 'name')
        expect(bigname.resolverRecords).not.toHaveBeenCalled()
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

    expect(profile._unsafeUnwrap()).toEqual({ records })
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

    expect(profile._unsafeUnwrap()).toEqual({ records })
    expect(getRecords).toHaveBeenCalledOnce()
  })
})
