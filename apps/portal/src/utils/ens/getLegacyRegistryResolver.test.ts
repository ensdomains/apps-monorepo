import { beforeEach, describe, expect, it, vi } from 'vitest'

const LEGACY_REGISTRY = '0x00000000000000000000000000000000000e1000'
const LEGACY_RESOLVER = '0x2222222222222222222222222222222222222222'
const V2_OWNER = '0x1111111111111111111111111111111111111111'

const mockReadContract = vi.fn()
const mockResolveV2EthOwner = vi.fn()
const mockGetExpiredV2Token = vi.fn()

vi.mock('@ensdomains/ensjs/chain', () => ({
  getChainContractAddress: () => LEGACY_REGISTRY,
}))
vi.mock('viem/actions', () => ({ readContract: vi.fn() }))
vi.mock('viem/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('viem/utils')>()),
  getAction: () => mockReadContract,
}))
vi.mock('@/utils/ens/resolveEnsOwner', () => ({
  resolveV2EthOwner: (...args: unknown[]) => mockResolveV2EthOwner(...args),
  getExpiredV2Token: (...args: unknown[]) => mockGetExpiredV2Token(...args),
}))

const { getLegacyRegistryResolver } = await import(
  './getLegacyRegistryResolver'
)

const client = { chain: {} } as never

describe('getLegacyRegistryResolver', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockReadContract.mockResolvedValue(LEGACY_RESOLVER)
  })

  // Once ENSv2 holds the name's .eth 2LD, lookups never reach its legacy entries.
  it.each([
    {
      case: 'a lapsed ENSv1 name',
      name: 'lapsed.eth',
      expected: LEGACY_RESOLVER,
    },
    {
      case: 'a name registered in ENSv2',
      name: 'taken.eth',
      live: 'taken.eth',
      expected: null,
    },
    {
      case: 'a name whose ENSv2 registration expired',
      name: 'taken.eth',
      expired: 'taken.eth',
      expected: null,
    },
    {
      case: 'a subname under a name registered in ENSv2',
      name: 'sub.taken.eth',
      live: 'taken.eth',
      expected: null,
    },
    {
      case: 'a DNS name',
      name: 'alice.xyz',
      live: 'alice.xyz',
      expected: LEGACY_RESOLVER,
    },
  ])('$case: $expected', async ({ name, live, expired, expected }) => {
    mockResolveV2EthOwner.mockImplementation(async (_, held: string) =>
      held === live
        ? { owner: V2_OWNER, registryAddress: LEGACY_REGISTRY }
        : null,
    )
    mockGetExpiredV2Token.mockImplementation(async (_, held: string) =>
      held === expired ? { expiry: 1n } : null,
    )

    expect(await getLegacyRegistryResolver(client, name)).toBe(expected)
  })
})
