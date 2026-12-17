/**
 * React hook for setting subregistry on the parent registry.
 *
 * Uses transactionManager.startTransaction. Supports both:
 * - Deploy path: called with deployed address after deploy completes
 * - Custom path: called with custom subregistry address
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Address, Hex } from 'viem'
import { usePublicClient } from 'wagmi'
import { setSubregistry } from '@/features/registry/helpers/setSubregistry'
import { createEOASigner } from '@/features/registry/utils/signer.helpers'
import { useAppWalletClient } from '@/features/wallet/appWalletClient'
import type { ResourceId } from '@/lib/resource/resourceId'
import { ensChain } from '@/lib/wagmi'
import { pollForIndexerSync } from '@/utils/query/pollForIndexerSync'
import { getNameRegistriesQueryOptions } from './useNameRegistryDiscovery'

interface UseSetSubregistryParams {
  readonly name: string
  /**
   * The name's on-chain id, resolved by the caller. `null` when it could not
   * be established, which refuses the write rather than guessing at one.
   */
  readonly resourceId: ResourceId | null
  readonly parentRegistry: Address
  readonly id: string
}

export const useSetSubregistry = ({
  name,
  resourceId,
  parentRegistry,
  id,
}: UseSetSubregistryParams) => {
  const chainId = ensChain.id
  const queryClient = useQueryClient()
  const { data: walletClient } = useAppWalletClient()
  const publicClient = usePublicClient()

  const mutation = useMutation({
    mutationFn: async (
      subregistryAddress: Address,
    ): Promise<{ txId: string; hash: Hex }> => {
      if (!walletClient?.account || !publicClient) {
        throw new Error('Wallet not connected')
      }
      if (!resourceId) {
        throw new Error(
          `The on-chain identity of ${name} could not be established, so no registry was set`,
        )
      }
      const signer = createEOASigner(walletClient)
      return setSubregistry({
        name,
        resourceId,
        parentRegistry,
        subregistryAddress,
        walletClient,
        publicClient,
        signer,
        chainId,
        id,
      })
    },
    onSuccess: () => {
      const invalidate = () =>
        queryClient.invalidateQueries({
          queryKey: getNameRegistriesQueryOptions({ name }).queryKey,
        })
      invalidate()
      pollForIndexerSync({ invalidateQueries: invalidate })
    },
  })

  return {
    setSubregistry: mutation.mutate,
    setSubregistryAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    isError: mutation.isError,
    error: mutation.error,
    data: mutation.data,
    reset: mutation.reset,
    hasWallet: Boolean(walletClient?.account),
  }
}
