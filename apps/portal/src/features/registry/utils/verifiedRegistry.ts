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

/** Whether the implementation the factory vouches for, if any, is the approved one. */
export const isApprovedRegistryImplementation = (
  implementation: Address | null,
  approvedImplementation: Address,
): boolean =>
  implementation !== null &&
  isAddressEqual(implementation, approvedImplementation)

/** The answer to show: a refetch in flight or a failed one may leave an outdated `data`. */
export const settledVerification = ({
  data,
  isFetching,
  isError,
}: {
  readonly data: boolean | undefined
  readonly isFetching: boolean
  readonly isError: boolean
}): boolean | undefined => (isFetching || isError ? undefined : data)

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
  return isApprovedRegistryImplementation(
    implementation,
    getChainContractAddress({
      chain: client.chain,
      contract: 'ensUserRegistryImpl',
    }),
  )
}
