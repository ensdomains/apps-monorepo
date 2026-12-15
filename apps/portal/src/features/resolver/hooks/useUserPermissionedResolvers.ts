import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import { proxyDeployedEventSnippet } from '@ensdomains/ensjs-abi/v2/verifiableFactory'
import { useQuery } from '@tanstack/react-query'
import type { Address } from 'viem'
import { usePublicClient } from 'wagmi'
import {
  filterPermissionedResolverAddresses,
  type ProxyDeployedLog,
} from '@/features/resolver/utils/permissionedResolver'
import { ensChain } from '@/lib/wagmi'

const verifiableFactory = getChainContractAddress({
  chain: ensChain,
  contract: 'ensVerifiableFactory',
})

const permissionedResolverImpl = getChainContractAddress({
  chain: ensChain,
  contract: 'ensPermissionedResolverImpl',
})

interface UseUserPermissionedResolversParams {
  readonly senderAddress?: Address
}

export const userPermissionedResolversQueryKey = createQueryKey<
  'user-permissioned-resolvers',
  { senderAddress?: Address }
>('user-permissioned-resolvers')

export const useUserPermissionedResolvers = ({
  senderAddress,
}: UseUserPermissionedResolversParams) => {
  const publicClient = usePublicClient()

  return useQuery({
    queryKey: userPermissionedResolversQueryKey({ senderAddress }),
    enabled: !!senderAddress && !!publicClient,
    queryFn: async () => {
      if (!publicClient || !senderAddress) return []

      const logs = await publicClient.getLogs({
        address: verifiableFactory,
        event: proxyDeployedEventSnippet[0],
        args: {
          sender: senderAddress,
        },
        fromBlock: 0n,
        toBlock: 'latest',
      })

      return filterPermissionedResolverAddresses(
        logs as ProxyDeployedLog[],
        permissionedResolverImpl,
      )
    },
  })
}
