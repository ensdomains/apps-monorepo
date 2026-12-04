import { ok } from 'neverthrow'
import { zeroAddress } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const LEGACY_REGISTRY = '0x00000000000000000000000000000000000e1000'
const UR_RESOLVER = '0x1111111111111111111111111111111111111111'
const LEGACY_RESOLVER = '0x2222222222222222222222222222222222222222'

const mockGetResolver = vi.fn()
const mockReadContract = vi.fn()
const mockResolveV2EthOwner = vi.fn()

vi.mock('@/lib/wagmi/helpers', () => ({
  safeGetClient: () => ok({ chain: {} }),
}))
vi.mock('@ensdomains/ensjs/chain', () => ({
  getChainContractAddress: () => LEGACY_REGISTRY,
}))
vi.mock('@ensdomains/ensjs/public', () => ({
  getResolver: (...args: unknown[]) => mockGetResolver(...args),
}))
vi.mock('@/utils/ens/resolveEnsOwner', () => ({
  resolveV2EthOwner: (...args: unknown[]) => mockResolveV2EthOwner(...args),
  getExpiredV2Token: async () => null,
}))
vi.mock('viem/actions', () => ({ readContract: vi.fn() }))
vi.mock('viem/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('viem/utils')>()),
  getAction: () => mockReadContract,
}))

const { getNameResolver } = await import('./useNameResolverAddress')

const read = (name = 'lapsed.eth') => getNameResolver({ name })

describe('getNameResolver', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockReadContract.mockResolvedValue(LEGACY_RESOLVER)
    mockResolveV2EthOwner.mockResolvedValue(null)
  })

  it('reports the resolver the UniversalResolver walk finds', async () => {
    mockGetResolver.mockResolvedValue(UR_RESOLVER)

    expect((await read())._unsafeUnwrap()).toEqual({
      address: UR_RESOLVER,
      source: 'lookup',
    })
    expect(mockReadContract).not.toHaveBeenCalled()
  })

  // A lapsed ENSv1 name leaves the walk 28 days before its grace ends, while
  // the legacy registry still names the resolver its owner can write. Lookups
  // don't read it, so it is tagged (WEB-2017).
  it('falls back to the legacy registry when the walk finds nothing', async () => {
    mockGetResolver.mockResolvedValue(null)

    expect((await read())._unsafeUnwrap()).toEqual({
      address: LEGACY_RESOLVER,
      source: 'v1-registry',
    })
    expect(mockReadContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: LEGACY_REGISTRY }),
    )
  })

  // A recreated child keeps a V1 registry entry; once its V2 resolver is
  // cleared, that entry is stale and must not be shown as its resolver.
  it('does not fall back for a name registered in V2', async () => {
    mockGetResolver.mockResolvedValue(null)
    mockResolveV2EthOwner.mockResolvedValue({
      owner: UR_RESOLVER,
      registryAddress: LEGACY_REGISTRY,
    })

    expect((await read('child.parent.eth'))._unsafeUnwrap()).toBeNull()
    expect(mockReadContract).not.toHaveBeenCalled()
  })

  it('reports no resolver when neither source names one', async () => {
    mockGetResolver.mockResolvedValue(zeroAddress)
    mockReadContract.mockResolvedValue(zeroAddress)

    expect((await read())._unsafeUnwrap()).toBeNull()
  })
})
