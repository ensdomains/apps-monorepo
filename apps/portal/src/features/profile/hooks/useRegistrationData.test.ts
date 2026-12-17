import { BignameError } from '@ens-apps/indexer/bigname'
import { QueryClient } from '@tanstack/react-query'
import { errAsync, okAsync } from 'neverthrow'
import { describe, expect, it, vi } from 'vitest'
import { bigname } from '@/lib/bigname'
import {
  getRegistrationDataQueryOptions,
  getRegistrationTxQueryOptions,
} from './useRegistrationData'

vi.mock('@/lib/bigname', () => ({
  bigname: { nameHistory: vi.fn(), name: vi.fn() },
}))
const { owner, expiry, logs } = vi.hoisted(() => ({
  owner: vi.fn(),
  expiry: vi.fn(),
  logs: vi.fn(),
}))
vi.mock('@/utils/ens/resolveEnsOwner', () => ({
  resolveEnsOwner: owner,
  getExpiredV2Token: async () => ({ expiry: 1700000000n }),
}))
vi.mock('@ensdomains/ensjs/public/v1', async (original) => ({
  ...(await original<typeof import('@ensdomains/ensjs/public/v1')>()),
  getExpiry: async () => null,
}))
vi.mock('@ensdomains/ensjs/public/v2', async (original) => ({
  ...(await original<typeof import('@ensdomains/ensjs/public/v2')>()),
  getExpiry: expiry,
  getNameRegistries: async () => [
    null,
    '0x1111111111111111111111111111111111111111',
  ],
}))
vi.mock('viem/actions', async (original) => ({
  ...(await original<typeof import('viem/actions')>()),
  getBlockNumber: async () => 12344228n,
  getLogs: logs,
  getBlock: async (
    _client: unknown,
    { blockNumber }: { blockNumber: bigint },
  ) => ({ timestamp: blockNumber === 12344001n ? 1797337152n : 1797337140n }),
}))

it('does not date a migrated name by its V2 grant and retries partial detail', async () => {
  vi.mocked(bigname.name).mockReturnValue(
    errAsync(new BignameError({ code: 'stale', message: 'behind' })),
  )
  owner.mockResolvedValue({ protocolVersion: 'ENSv2' })
  expiry.mockResolvedValue(1828894740n)
  logs.mockResolvedValue([{ blockNumber: 12344000n }])
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  })
  const options = getRegistrationDataQueryOptions({ name: 'alice.eth' })
  const detail = await client.fetchQuery(options)
  expect(options.select(detail)).toMatchObject({
    registeredAt: null,
    expiry: 1828894740,
  })
  expect(detail).toMatchObject({ isPartial: true })
  expiry.mockResolvedValue(1828894741n)
  expect(options.select(await client.fetchQuery(options)).expiry).toBe(
    1828894741,
  )
})

it('retries chain detail even when the legacy registry has no expiry', async () => {
  vi.mocked(bigname.name).mockReturnValue(
    errAsync(new BignameError({ code: 'stale', message: 'behind' })),
  )
  owner.mockResolvedValue({ protocolVersion: 'ENSv1' })
  const options = getRegistrationDataQueryOptions({ name: 'legacy.eth' })
  const client = new QueryClient()
  const detail = await client.fetchQuery(options)
  expect(options.select(detail).expiry).toBeNull()
  vi.mocked(bigname.name).mockClear()
  await client.fetchQuery(options)
  expect(bigname.name).toHaveBeenCalled()
})

it.each([null, { protocolVersion: 'ENSv1' }])(
  'prefers expired V2 child state over %j',
  async (legacy) => {
    vi.mocked(bigname.name).mockReturnValue(
      errAsync(new BignameError({ code: 'stale', message: 'behind' })),
    )
    owner.mockResolvedValue(legacy)
    const options = getRegistrationDataQueryOptions({ name: 'child.alice.eth' })
    expect(
      options.select(await new QueryClient().fetchQuery(options)),
    ).toMatchObject({ expiry: 1700000000, graceEnd: 1700000000 })
  },
)

it.each([
  ['coinbasey.eth', 1828894740 + 28 * 86400],
  ['child.coinbasey.eth', 1828894740],
] as const)(
  'recovers expiry for %s even when historical logs fail',
  async (name, graceEnd) => {
    vi.mocked(bigname.name).mockReturnValue(
      errAsync(new BignameError({ code: 'stale', message: 'stale' })),
    )
    owner.mockResolvedValue({
      protocolVersion: 'ENSv2',
      registryAddress: '0x1111111111111111111111111111111111111111',
    })
    expiry.mockResolvedValue(1828894740n)
    logs.mockRejectedValue(new Error('logs unavailable'))
    const options = getRegistrationDataQueryOptions({ name })
    const detail = await new QueryClient().fetchQuery({
      ...options,
      retry: false,
    })
    expect(options.select(detail)).toMatchObject({
      expiry: 1828894740,
      graceEnd,
      registeredAt: null,
    })
  },
)

const TX = '0x94139e4aecf39b7b78dd14b45df241b83f911ea2029ec92646a6881060fcfba4'

describe('getRegistrationTxQueryOptions', () => {
  it.each([
    [1797337140, TX],
    [1797337139, null],
  ] as const)(
    'only links a stale registration at the matching timestamp %s',
    async (registeredAt, expected) => {
      vi.mocked(bigname.nameHistory).mockReturnValue(
        errAsync(new BignameError({ code: 'stale', message: 'behind' })),
      )
      logs.mockResolvedValue([
        { blockNumber: 12344000n, transactionHash: TX },
        { blockNumber: 12344001n, transactionHash: '0xabc' },
      ])
      const client = new QueryClient({
        defaultOptions: { queries: { staleTime: Infinity } },
      })
      const options = {
        ...getRegistrationTxQueryOptions({ name: 'alice.eth', registeredAt }),
        retry: false,
      }
      const hash = await client.fetchQuery(options)
      expect(hash).toBe(expected)
      if (expected === null) {
        vi.mocked(bigname.nameHistory).mockClear()
        await client.fetchQuery(options)
        expect(bigname.nameHistory).toHaveBeenCalled()
      }
    },
  )
  it('reads the first registration row from registered_at, so a migrated name links its ENSv1 registration', async () => {
    vi.mocked(bigname.nameHistory).mockReturnValue(
      okAsync({
        data: [
          {
            id: 'a'.repeat(64),
            type: 'registration',
            name: 'goatagent.eth',
            registration_id: null,
            namespace: 'ens',
            block_number: 1,
            timestamp: '1791041136',
            transaction_hash: TX,
            log_index: 0,
          },
        ],
        meta: { as_of: {} },
      }),
    )

    const hash = await new QueryClient().fetchQuery(
      getRegistrationTxQueryOptions({
        name: 'GoatAgent.eth',
        registeredAt: 1768579704,
      }),
    )

    expect(hash).toBe(TX)
    expect(bigname.nameHistory).toHaveBeenCalledWith(
      'goatagent.eth',
      {
        namespace: 'ens',
        type: ['registration'],
        order: 'asc',
        from_timestamp: '1768579704',
        page_size: 1,
      },
      { signal: expect.any(AbortSignal) },
    )
  })
})
