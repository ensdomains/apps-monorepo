import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import { match } from 'ts-pattern'
import { type Address, isAddressEqual } from 'viem'
import { CONTRACT_DOCS } from '@/lib/constants/contractDocs'
import { ensChain } from '@/lib/wagmi'

// ensjs's `ensRegistry` is the registry that holds .eth names, not the root.
const ETH_REGISTRY = getChainContractAddress({
  chain: ensChain,
  contract: 'ensRegistry',
})

export type RegistryContractDescription = {
  readonly type: string
  readonly isVerified: boolean
  readonly docsHref: string
}

/** The Type row: the .eth registry and the root are known by address, the rest come from the factory. */
export const describeRegistryContract = ({
  address,
  rootAddress,
  isUntrusted,
  isVerified,
}: {
  readonly address: Address
  readonly rootAddress: Address | null
  /** Runs an untrusted UserRegistry implementation (WEB-2028); `undefined` while the check is pending or failed. */
  readonly isUntrusted: boolean | undefined
  /** The user-registry factory vouches for it on the approved implementation; `undefined` while pending or failed. */
  readonly isVerified: boolean | undefined
}): RegistryContractDescription => ({
  ...match(address)
    .when(
      () => isUntrusted === true,
      () => ({
        type: 'Untrusted ENS V2 permissioned registry',
        isVerified: false,
      }),
    )
    .when(
      (candidate) => isAddressEqual(candidate, ETH_REGISTRY),
      () => ({
        type: 'Official ENS V2 .eth registry',
        isVerified: isUntrusted === false,
      }),
    )
    .when(
      (candidate) =>
        rootAddress !== null && isAddressEqual(candidate, rootAddress),
      () => ({
        type: 'Official ENS V2 root registry',
        isVerified: isUntrusted === false,
      }),
    )
    .when(
      () => isVerified === true,
      () => ({
        type: 'Verified ENS V2 permissioned registry',
        isVerified: true,
      }),
    )
    .otherwise(() => ({
      type: 'ENS V2 permissioned registry',
      isVerified: false,
    })),
  docsHref: CONTRACT_DOCS.registry,
})
