import {
  type HcaFundingPrompt,
  transactionManager,
} from '@ens-apps/transaction-manager'
import { getAnalyticsNameProperties } from '@ens-apps/utils/posthog/nameProperties'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useSelector } from '@xstate/react'
import { useState } from 'react'
import type { Address, Hex, PublicClient } from 'viem'
import { useChainId, useConnection } from 'wagmi'
import { startAnalyticsOperation } from '@/lib/posthog/events'
import {
  useHcaFundingPrompt,
  useSmartAccountContext,
} from '@/lib/smart-account'
import { publicClient } from '@/lib/wagmi'
import { getIsSafeWalletQueryOptions } from '@/lib/wallet/safe'
import { isAwaitingWalletSignature } from '@/lib/wallet/walletSignaturePrompt'
import {
  setPrimaryName,
  setPrimaryNameWithEthFallback,
} from '../service/setPrimaryName'

export interface SetPrimaryNameArgs {
  name: string
  owner?: Address
}

export interface UseSetPrimaryNameOptions {
  /** Run once the primary-name update settles successfully. */
  onSuccess?: () => void
}

export interface UseSetPrimaryNameResult {
  /** Submit the primary-name update. Rejects on validation or transaction error. */
  submit: (args: SetPrimaryNameArgs) => Promise<void>
  isSubmitting: boolean
  isSuccess: boolean
  isError: boolean
  error: Error | null
  /** Hash of the in-flight / latest transaction, tracked reactively. */
  txHash: Hex | undefined
  /** True while the wallet holds the current EOA transaction for signing. */
  isAwaitingWallet: boolean
  /**
   * Set while the HCA path is waiting for the user to accept the USDC funding
   * amount. The submit promise is parked until {@link approveFunding} or
   * {@link declineFunding} is called, and no wallet signature is requested
   * until then — render this and nothing else will ask the user to approve a
   * figure they have not seen.
   */
  fundingPrompt: HcaFundingPrompt | null
  approveFunding: () => void
  declineFunding: () => void
  reset: () => void
}

/**
 * Drives the primary-name update through the transaction manager (replacing
 * primaryNameMachine). Exposes react-query mutation state for the UI and tracks
 * the current transaction hash via a selector on the tx actor. Success handling
 * (toast, cache invalidation, closing the dialog) belongs in `onSuccess`, not a
 * `useEffect` watching `isSuccess`.
 */
export function useSetPrimaryName(
  options?: UseSetPrimaryNameOptions,
): UseSetPrimaryNameResult {
  const account = useSmartAccountContext()
  const chainId = useChainId()
  const queryClient = useQueryClient()
  const { connector, address } = useConnection()
  const [txId, setTxId] = useState<string | undefined>()

  const txActor = txId ? transactionManager.getTransaction(txId) : undefined
  const txHash = useSelector(txActor, (snapshot) => snapshot?.context.hash)
  const isAwaitingWallet = useSelector(txActor, isAwaitingWalletSignature)

  const {
    prompt: fundingPrompt,
    confirmFunding: requestFundingApproval,
    approve: approveFunding,
    decline: declineFunding,
  } = useHcaFundingPrompt()

  const mutation = useMutation({
    onSuccess: options?.onSuccess,
    mutationFn: async ({ name, owner }: SetPrimaryNameArgs) => {
      const analytics = startAnalyticsOperation()
      const nameProperties = getAnalyticsNameProperties(name)
      if (!owner) {
        throw new Error('Cannot set primary name - ENS owner is not available.')
      }

      const { signer, walletClient, ownerAddress } = account
      // A Safe can't sign the HCA's owner intent; an unreadable session is not a Safe, as at registration.
      const isSafeWallet = await queryClient
        .ensureQueryData(getIsSafeWalletQueryOptions({ connector, address }))
        .catch(() => false)

      // HCA path: one owner-signed, user-paid intent via the reverse adapters.
      // The wallet client is required even here — it signs the intent and, when
      // the HCA cannot cover its own USDC fee, the funding permit as well.
      // With no USDC to pay, the owner sends the direct transactions in ETH.
      if (
        signer?.type === 'rhinestone' &&
        !isSafeWallet &&
        ownerAddress &&
        walletClient
      ) {
        await setPrimaryNameWithEthFallback({
          name,
          signer,
          ownerAddress: ownerAddress as Address,
          walletClient,
          publicClient: publicClient as PublicClient,
          chainId,
          connector,
          onTxId: setTxId,
          confirmFunding: requestFundingApproval,
        })
        analytics.capture('profile:primary_name_update', {
          ...nameProperties,
          chain_id: chainId,
        })
        return
      }

      // EOA fallback: the owner wallet, or a Safe, sends the two transactions directly.
      if (!walletClient || !ownerAddress) {
        throw new Error(
          'Cannot set primary name - account not ready. Please wait for wallet to connect.',
        )
      }

      await setPrimaryName({
        name,
        ownerAddress: ownerAddress as Address,
        walletClient,
        publicClient: publicClient as PublicClient,
        chainId,
        connector,
        onTxId: setTxId,
      })
      analytics.capture('profile:primary_name_update', {
        ...nameProperties,
        chain_id: chainId,
      })
    },
  })

  return {
    submit: mutation.mutateAsync,
    isSubmitting: mutation.isPending,
    isSuccess: mutation.isSuccess,
    isError: mutation.isError,
    error: mutation.error,
    txHash,
    isAwaitingWallet,
    fundingPrompt,
    approveFunding,
    declineFunding,
    reset: () => {
      // Settle any parked prompt first, or the submit promise never resolves
      // and the mutation is stuck pending behind a dialog that is now gone.
      declineFunding()
      mutation.reset()
      setTxId(undefined)
    },
  }
}
