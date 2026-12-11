/**
 * React hook wrapper for grantRoles.
 *
 * Provides a mutation that grants roles via the transaction manager.
 * Invalidates name roles queries on success with indexer sync polling.
 */

import type { Role } from '@ensdomains/ensjs/utils/v2'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Address } from 'viem'
import { usePublicClient } from 'wagmi'
import { createEOASigner } from '@/features/registry/utils/signer.helpers'
import { useAppWalletClient } from '@/features/wallet/appWalletClient'
import type { ResourceId } from '@/lib/resource/resourceId'
import { ensChain } from '@/lib/wagmi'
import { pollForIndexerSync } from '@/utils/query/pollForIndexerSync'
import { grantRoles } from '../helpers/grantRoles'
import { invalidateRolesQueries } from '../utils/invalidateRolesQueries'

type UseGrantRolesParameters = {
  readonly name: string
  readonly resourceId: ResourceId
  readonly account: Address
  readonly roles: Role[]
  readonly id: string
  readonly registryAddress: Address
}

export function useGrantRoles() {
  const chainId = ensChain.id
  const queryClient = useQueryClient()
  const { data: walletClient } = useAppWalletClient()
  const publicClient = usePublicClient()

  const mutation = useMutation({
    mutationFn: async (params: UseGrantRolesParameters) => {
      if (!walletClient?.account || !publicClient) {
        throw new Error('Wallet not connected')
      }

      return grantRoles({
        ...params,
        walletClient,
        publicClient,
        signer: createEOASigner(walletClient),
        chainId,
        registryAddress: params.registryAddress,
      })
    },
    onSuccess: () => {
      invalidateRolesQueries(queryClient, { isIndexed: false })
      pollForIndexerSync({
        invalidateQueries: () => invalidateRolesQueries(queryClient),
      })
    },
  })

  return {
    grantRoles: mutation.mutate,
    isPending: mutation.isPending,
    isError: mutation.isError,
    error: mutation.error,
    isSuccess: mutation.isSuccess,
    reset: mutation.reset,
  }
}
