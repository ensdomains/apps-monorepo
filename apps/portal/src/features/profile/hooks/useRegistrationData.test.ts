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
vi.mock('@/utils/ens/resolveEnsOwner', () => ({ resolveEnsOwner: owner }))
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
  getBlock: async () => ({ timestamp: 1797337140n }),
}))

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
      logs.mockResolvedValue([{ blockNumber: 12344000n, transactionHash: TX }])
      const hash = await new QueryClient().fetchQuery({
        ...getRegistrationTxQueryOptions({ name: 'alice.eth', registeredAt }),
        retry: false,
      })
      expect(hash).toBe(expected)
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
