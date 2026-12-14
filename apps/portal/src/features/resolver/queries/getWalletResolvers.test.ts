import type { PermissionRow } from '@ens-apps/indexer/bigname'
import { type Address, getAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import { resolversFromPermissions } from './getWalletResolvers'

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
