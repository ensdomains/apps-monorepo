/**
 * React hook wrapper for changeResolver.
 *
 * Provides a mutation that changes the resolver via the transaction manager.
 * Invalidates resolver-related queries on success with indexer sync polling.
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Address, Hash } from 'viem'
import { usePublicClient } from 'wagmi'
import { createEOASigner } from '@/features/registry/utils/signer.helpers'
import { useAppWalletClient } from '@/features/wallet/appWalletClient'
import { ensChain } from '@/lib/wagmi'
import { pollForIndexerSync } from '@/utils/query/pollForIndexerSync'
import {
  changeResolver,
  type ResolverWriteTarget,
} from '../helpers/changeResolver'
import { invalidateResolverQueries } from '../utils/invalidateResolverQueries'

/**
 * Only a fallback. `ChangeResolverForm` passes a per-attempt id; a caller that
 * omits one gets this fixed string and reintroduces the stale-actor problem
 * this default exists to avoid silently.
 */
const CHANGE_RESOLVER_TX_ID = 'tx-change-resolver'

type UseChangeResolverParams = {
  readonly name: string
  readonly target: ResolverWriteTarget
  readonly id?: string
}

/**
 * Hook that provides a mutation for changing the resolver of an ENS name.
 *
 * Uses TransactionModal pattern for single-tx flows: open modal on submit,
 * run changeResolver when user clicks Start. Also supports changeResolverAsync
 * for multi-step flows (e.g. deploy resolver then change).
 */
export const useChangeResolver = ({
  name,
  target,
  id = CHANGE_RESOLVER_TX_ID,
}: UseChangeResolverParams) => {
  const chainId = ensChain.id
  const queryClient = useQueryClient()
  const { data: walletClient } = useAppWalletClient()
  const publicClient = usePublicClient()

  const mutation = useMutation({
    mutationFn: async (
      resolverAddress: Address,
    ): Promise<{ txId: string; hash: Hash }> => {
      if (!walletClient?.account || !publicClient) {
        throw new Error('Wallet not connected')
      }

      const signer = createEOASigner(walletClient)

      return changeResolver({
        name,
        target,
        resolverAddress,
        walletClient,
        publicClient,
        signer,
        chainId,
        id,
      })
    },
    onSuccess: () => {
      invalidateResolverQueries(queryClient, name)
      pollForIndexerSync({
        invalidateQueries: () => invalidateResolverQueries(queryClient, name),
      })
    },
  })

  return {
    changeResolver: mutation.mutate,
    changeResolverAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    isError: mutation.isError,
    error: mutation.error,
    data: mutation.data,
    reset: mutation.reset,
    hasWallet: Boolean(walletClient?.account),
  }
}
