import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import {
  type Address,
  type Chain,
  type Client,
  isAddressEqual,
  type Transport,
} from 'viem'
import { getVerifiedProxyImplementation } from '@/features/resolver/utils/permissionedResolver'

/** A chain carrying the contracts this check reads. */
export type VerifiedRegistryChain = Chain & {
  readonly contracts: {
    readonly ensUserRegistryImpl: { readonly address: Address }
    readonly ensUserRegistryFactory: { readonly address: Address }
  }
}

/**
 * Whether the user-registry factory deployed `address` and it runs the approved
 * UserRegistry implementation. A revert is a "no"; a failed read rejects.
 */
export const isVerifiedUserRegistry = async ({
  client,
  address,
}: {
  readonly client: Client<Transport, VerifiedRegistryChain>
  readonly address: Address
}): Promise<boolean> => {
  const implementation = await getVerifiedProxyImplementation({
    client,
    factoryAddress: getChainContractAddress({
      chain: client.chain,
      contract: 'ensUserRegistryFactory',
    }),
    proxyAddress: address,
  })
  return (
    implementation !== null &&
    isAddressEqual(
      implementation,
      getChainContractAddress({
        chain: client.chain,
        contract: 'ensUserRegistryImpl',
      }),
    )
  )
}
