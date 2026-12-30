import { BignameError } from '@ens-apps/indexer/bigname'
import { QueryClient } from '@tanstack/react-query'
import { errAsync, okAsync } from 'neverthrow'
import { describe, expect, it, vi } from 'vitest'
import { bigname } from '@/lib/bigname'
import {
  getNativeRegistrationQueryOptions,
  getRegistrationDataQueryOptions,
  getRegistrationTxQueryOptions,
} from './useRegistrationData'

vi.mock('@/lib/bigname', () => ({
  bigname: { nameHistory: vi.fn(), name: vi.fn() },
}))
const { owner, expiry, logs, expired, legacy } = vi.hoisted(() => ({
  expired: vi.fn().mockResolvedValue({ expiry: 1700000000n }),
  legacy: vi.fn().mockResolvedValue(null),
  owner: vi.fn(),
  expiry: vi.fn(),
  logs: vi.fn(),
}))
vi.mock('@/utils/ens/resolveEnsOwner', () => ({
  resolveEnsOwner: owner,
  getExpiredV2Token: expired,
}))
vi.mock('@ensdomains/ensjs/public/v1', async (original) => ({
  ...(await original<typeof import('@ensdomains/ensjs/public/v1')>()),
  getExpiry: legacy,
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
  getLogs: logs,
  getBlock: async (
    _client: unknown,
    { blockNumber }: { blockNumber: bigint },
  ) => ({ timestamp: blockNumber === 12344001n ? 1797337152n : 1797337140n }),
}))

it('returns expiry before a slow native grant and still recovers its date and link', async () => {
  vi.useFakeTimers()
  try {
    vi.mocked(bigname.name).mockReturnValue(
      errAsync(new BignameError({ code: 'stale', message: 'behind' })),
    )
    owner.mockResolvedValue({
      protocolVersion: 'ENSv2',
      registryAddress: '0x1111111111111111111111111111111111111111',
    })
    expiry.mockResolvedValue(1828894740n)
    const grant = {
      blockNumber: 12344000n,
      transactionHash: '0x123',
      args: { tokenId: 1n, label: 'alice' },
    }
    logs
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => setTimeout(() => resolve([grant]), 2000)),
      )
      .mockResolvedValueOnce([grant])
    const client = new QueryClient()
    const name = 'alice.eth'
    const options = getRegistrationDataQueryOptions({ name })
    const detail = client.fetchQuery(options).then(options.select)
    await vi.advanceTimersByTimeAsync(5000)
    const data = await detail
    expect(data.expiry).toBe(1828894740)
    expect(logs).not.toHaveBeenCalled()
    if (data.registrationRegistry === undefined)
      throw new Error('Missing registry')
    const lease = {
      name,
      registryAddress: data.registrationRegistry,
      tokenId: '1',
      expiry: data.expiry,
    }
    const registration = client.fetchQuery(
      getNativeRegistrationQueryOptions(lease),
    )
    await vi.advanceTimersByTimeAsync(2000)
    expect(await registration).toEqual({
      registeredAt: 1797337140,
      transactionHash: '0x123',
    })
    const renewed = { ...lease, expiry: 1850000000 }
    expect(
      await client.fetchQuery(getNativeRegistrationQueryOptions(renewed)),
    ).toEqual({
      registeredAt: 1797337140,
      transactionHash: '0x123',
    })
    expect(logs).toHaveBeenCalledTimes(2)
    const nextGrant = {
      ...grant,
      args: { ...grant.args, tokenId: 2n },
      transactionHash: '0x456',
    }
    logs.mockResolvedValueOnce([nextGrant]).mockResolvedValueOnce([nextGrant])
    expect(
      await client.fetchQuery(
        getNativeRegistrationQueryOptions({
          name,
          registryAddress: data.registrationRegistry,
          tokenId: '2',
        }),
      ),
    ).toMatchObject({ transactionHash: '0x456' })
  } finally {
    vi.useRealTimers()
  }
})

it.each(['failed', 'stale', 'unsupported', 'mismatch'] as const)(
  'reads chain dates for an HTTP 200 with read_status %s',
  async (read_status) => {
    vi.mocked(bigname.name).mockReturnValue(
      okAsync({
        data: {
          name: 'alice.eth',
          display_name: 'alice.eth',
          namehash: '0xabc',
          namespace: 'ens',
          read_status,
        },
        meta: { as_of: {} },
      }),
    )
    owner.mockResolvedValue({
      protocolVersion: 'ENSv2',
      registryAddress: '0x1111111111111111111111111111111111111111',
    })
    expiry.mockResolvedValue(1828894740n)
    const options = getRegistrationDataQueryOptions({ name: 'alice.eth' })
    expect(
      options.select(await new QueryClient().fetchQuery(options)),
    ).toMatchObject({
      expiry: 1828894740,
      registrationRegistry: '0x1111111111111111111111111111111111111111',
    })
  },
)

it('does not store a newer grant under the token observed before the scan', async () => {
  const grant = {
    blockNumber: 12344000n,
    transactionHash: '0x456',
    args: { tokenId: 2n, label: 'alice' },
  }
  logs.mockResolvedValue([grant])
  const client = new QueryClient()
  const options = getNativeRegistrationQueryOptions({
    name: 'alice.eth',
    registryAddress: '0x1111111111111111111111111111111111111111',
    tokenId: '1',
  })
  expect(await client.fetchQuery(options)).toBeNull()
})

it('returns expiry while optional registration logs are stalled', async () => {
  vi.useFakeTimers()
  try {
    vi.mocked(bigname.name).mockReturnValue(
      errAsync(new BignameError({ code: 'stale', message: 'behind' })),
    )
    owner.mockResolvedValue({
      protocolVersion: 'ENSv2',
      registryAddress: '0x1111111111111111111111111111111111111111',
    })
    expiry.mockResolvedValue(1828894740n)
    logs.mockImplementationOnce(() => new Promise(() => {}))
    const options = getRegistrationDataQueryOptions({ name: 'alice.eth' })
    const client = new QueryClient()
    const detail = client.fetchQuery(options).then(options.select)
    await vi.advanceTimersByTimeAsync(5000)
    expect(await Promise.race([detail, 'pending'])).toMatchObject({
      expiry: 1828894740,
      registeredAt: null,
    })
    const { registrationRegistry } = await detail
    if (registrationRegistry === undefined) throw new Error('Missing registry')
    const scan = getNativeRegistrationQueryOptions({
      tokenId: '1',
      name: 'alice.eth',
      registryAddress: registrationRegistry,
    })
    void client.prefetchQuery(scan)
    await vi.advanceTimersByTimeAsync(5000)
    expect(logs).toHaveBeenCalled()
    expect(client.getQueryState(scan.queryKey)?.fetchStatus).toBe('fetching')
    await client.cancelQueries()
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  'stale',
  'network',
  'internal_error',
  'request_timeout',
  'malformed_response',
  'unsupported',
] as const)(
  'links a native grant when both indexed reads fail: %s',
  async (code) => {
    const failure = errAsync(new BignameError({ code, message: 'unavailable' }))
    vi.mocked(bigname.name).mockReturnValue(failure)
    vi.mocked(bigname.nameHistory).mockReturnValue(failure)
    owner.mockResolvedValue({
      protocolVersion: 'ENSv2',
      registryAddress: '0x1111111111111111111111111111111111111111',
    })
    expiry.mockResolvedValue(1828894740n)
    const blockNumber = 12340000n
    const grant = {
      blockNumber,
      transactionHash: '0x123',
      args: { tokenId: 1n, label: 'alice' },
    }
    logs.mockImplementation(async (_client, { event, fromBlock, toBlock }) => {
      if (
        fromBlock > blockNumber ||
        (toBlock !== 'latest' && toBlock < blockNumber)
      )
        return []
      if (event.name === 'LabelRegistered' && toBlock !== 'latest')
        throw new Error('Expected a single read through latest')
      if (event.name === 'NameRegistered' && fromBlock !== toBlock) return []
      return [grant]
    })
    const client = new QueryClient()
    const options = getRegistrationDataQueryOptions({ name: 'alice.eth' })
    const { registrationRegistry } = options.select(
      await client.fetchQuery(options),
    )
    if (registrationRegistry === undefined) throw new Error('Missing registry')
    const grantData = await client.fetchQuery(
      getNativeRegistrationQueryOptions({
        name: 'alice.eth',
        registryAddress: registrationRegistry,
        tokenId: '1',
      }),
    )
    expect(grantData?.registeredAt).toBe(1797337140)
    if (grantData == null) throw new Error('Missing native registration date')
    const { registeredAt } = grantData
    expect(
      await client.fetchQuery(
        getRegistrationTxQueryOptions({ name: 'alice.eth', registeredAt }),
      ),
    ).toBe('0x123')
  },
)

it('does not date a migrated name by its V2 grant and retries partial detail', async () => {
  vi.mocked(bigname.name).mockReturnValue(
    errAsync(new BignameError({ code: 'stale', message: 'behind' })),
  )
  owner.mockResolvedValue({
    protocolVersion: 'ENSv2',
    registryAddress: '0x1111111111111111111111111111111111111111',
  })
  expiry.mockResolvedValue(1828894740n)
  logs.mockImplementation(async (_client, { event }) =>
    event.name === 'NameRegistered'
      ? []
      : [
          {
            blockNumber: 12344000n,
            transactionHash: '0x123',
            args: { tokenId: 1n, label: 'alice' },
          },
        ],
  )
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
  const { registrationRegistry } = options.select(detail)
  if (registrationRegistry === undefined) throw new Error('Missing registry')
  expect(
    await client.fetchQuery(
      getNativeRegistrationQueryOptions({
        name: 'alice.eth',
        registryAddress: registrationRegistry,
        tokenId: '1',
      }),
    ),
  ).toBeNull()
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

it('falls through a reverting child path but preserves transport failures', async () => {
  vi.mocked(bigname.name).mockReturnValue(
    errAsync(new BignameError({ code: 'stale', message: 'behind' })),
  )
  owner.mockResolvedValue({ protocolVersion: 'ENSv1' })
  expired
    .mockRejectedValueOnce({ cause: { name: 'ContractFunctionRevertedError' } })
    .mockRejectedValueOnce(new Error('offline'))
  legacy.mockResolvedValueOnce({ expiry: 1800000000n, gracePeriod: 0 })
  const client = new QueryClient()
  const options = getRegistrationDataQueryOptions({ name: 'child.legacy.eth' })
  expect(options.select(await client.fetchQuery(options)).expiry).toBe(
    1800000000,
  )
  await expect(client.fetchQuery(options)).rejects.toMatchObject({
    cause: new Error('offline'),
  })
})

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
