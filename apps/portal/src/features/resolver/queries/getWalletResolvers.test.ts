import { BignameError, type PermissionRow } from '@ens-apps/indexer/bigname'
import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import { errAsync, ok } from 'neverthrow'
import { type Address, getAddress } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ensChain } from '@/lib/wagmi'
import {
  getWalletResolvers,
  resolversFromPermissions,
} from './getWalletResolvers'

const getLogs = vi.hoisted(() => vi.fn())
const bigname = vi.hoisted(() => ({ permissions: vi.fn() }))

vi.mock('viem/actions', () => ({ getLogs }))
vi.mock('@/lib/bigname', () => ({ bigname }))
vi.mock('@/lib/wagmi/helpers', () => ({
  safeGetClient: () => ok({}),
}))

const WALLET = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266'
const A: Address = '0x00000000000000000000000000000000000000aa'
const B: Address = '0x00000000000000000000000000000000000000bb'

const resolverRow = (address: Address, chainId = 11155111): PermissionRow => ({
  address: WALLET,
  grant_scope: {
    kind: 'resolver',
    detail: { resolver: { chain_id: chainId, address } },
  },
  powers: ['set_text'],
})

describe('resolversFromPermissions', () => {
  it('lists each resolver the wallet holds a role on once, on this network only', () => {
    const rows: readonly PermissionRow[] = [
      resolverRow(A),
      resolverRow(A),
      resolverRow(B, 1),
      {
        address: WALLET,
        grant_scope: { kind: 'registration', detail: {} },
        powers: ['set_resolver'],
      },
      resolverRow(B),
    ]

    expect(resolversFromPermissions(rows, 11155111)).toEqual([
      getAddress(A),
      getAddress(B),
    ])
  })
})

describe('getWalletResolvers', () => {
  beforeEach(() => vi.clearAllMocks())

  it('does not list factory deploys when the role index is down', async () => {
    bigname.permissions.mockReturnValue(
      errAsync(new BignameError({ code: 'overloaded', message: 'down' })),
    )
    getLogs.mockResolvedValue([
      {
        args: {
          implementation: getChainContractAddress({
            chain: ensChain,
            contract: 'ensPermissionedResolverImpl',
          }),
          proxyAddress: A,
        },
      },
    ])

    const result = await getWalletResolvers({ wallet: getAddress(WALLET) })

    expect(getLogs).not.toHaveBeenCalled()
    expect(result.isErr() && result.error._tag).toBe('WalletResolversError')
  })
})
