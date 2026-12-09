import type { CustomTransactionIntent } from '@ens-apps/transaction-manager'
import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import {
  decodeFunctionData,
  getAddress,
  labelhash,
  namehash,
  parseAbi,
} from 'viem'
import { describe, expect, it } from 'vitest'
import type { V1ManagerAuthority } from '@/features/transfer/v1/rules'
import { ensChain } from '@/lib/wagmi'
import type { WalletClientWithAccount } from '@/utils/types'
import { prepareChangeManagerTransaction } from './useChangeManagerMutation'

const ME = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
const NEW_MANAGER = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')

const REGISTRAR = getChainContractAddress({
  chain: ensChain,
  contract: 'ensBaseRegistrarImplementation',
})
const LEGACY_REGISTRY = getChainContractAddress({
  chain: ensChain,
  contract: 'ensLegacyRegistry',
})

/** The EOA call an intent would send: its target and decoded calldata. */
const call = (intent: CustomTransactionIntent) => {
  if (intent.request.type !== 'eoa') throw new Error('expected an EOA request')
  return {
    to: intent.request.to,
    ...decodeFunctionData({
      abi: parseAbi([
        'function reclaim(uint256 id, address owner)',
        'function setOwner(bytes32 node, address owner)',
      ]),
      data: intent.request.data ?? '0x',
    }),
  }
}

const prepare = (authority: V1ManagerAuthority, name: string) =>
  call(
    prepareChangeManagerTransaction({
      name,
      manager: NEW_MANAGER,
      authority,
      walletClient: { account: { address: ME } } as WalletClientWithAccount,
      chainId: ensChain.id,
    }),
  )

describe('prepareChangeManagerTransaction', () => {
  // The name is route-supplied: an unnormalised spelling must still key the
  // write on `alice.eth`, or it would point at a different token and node.
  it.each(['alice.eth', 'Alice.eth'])(
    'the registrant reclaims the slot onto the new manager (%s)',
    (name) => {
      expect(prepare('registrant', name)).toEqual({
        to: REGISTRAR,
        functionName: 'reclaim',
        args: [BigInt(labelhash('alice')), NEW_MANAGER],
      })
    },
  )

  it.each(['alice.eth', 'Alice.eth'])(
    'a manager-only wallet sets the registry owner to the new manager (%s)',
    (name) => {
      expect(prepare('controller', name)).toEqual({
        to: LEGACY_REGISTRY,
        functionName: 'setOwner',
        args: [namehash('alice.eth'), NEW_MANAGER],
      })
    },
  )
})
