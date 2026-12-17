import {
  scopeTransactionId,
  transactionManager,
  waitForTransaction,
} from '@ens-apps/transaction-manager'
import { getAnalyticsNameProperties } from '@ens-apps/utils/posthog/nameProperties'
import { resultMutationOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import type { GetDnsImportDataReturnType } from '@ensdomains/ensjs/dns'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { useConfig, useConnection, usePublicClient } from 'wagmi'
import { getEnsOwnerQueryOptions } from '@/features/profile/hooks/useEnsOwner'
import { createEOASigner } from '@/features/registry/utils/signer.helpers'
import { useFlowAttempt } from '@/features/transaction-manager/hooks/useFlowAttempt'
import { useTransactionModal } from '@/features/transaction-manager/hooks/useTransactionModal'
import type { Transaction } from '@/features/transaction-manager/types'
import { getAppWalletClient } from '@/features/wallet/appWalletClient'
import { startAnalyticsOperation } from '@/lib/posthog/events'
import { ensChain } from '@/lib/wagmi'
import { prepareSyncManagerTransaction } from '../helpers/syncManager'
import { getDnsImportDataResult } from '../queries/getDnsImportData'
import { getDnsOwnerQueryOptions } from '../queries/getDnsOwner'

const CHAIN_ID = ensChain.id

/**
 * Sync Manager (WEB-465): re-proves the `_ens` TXT record and runs a plain
 * `proveAndClaim`, which re-points the v1 registry owner (manager) to the
 * current record address. One transaction; the fresh proof is fetched when the
 * user clicks the banner button so it can't be stale on open.
 */
export const useSyncManagerTransaction = ({
  name,
}: {
  readonly name: string
}) => {
  const config = useConfig()
  const publicClient = usePublicClient()
  const queryClient = useQueryClient()
  const { address: connectedAddress } = useConnection()
  const { closeModal, clearTransaction } = useTransactionModal()
  const attempt = useFlowAttempt()

  const [proof, setProof] = useState<GetDnsImportDataReturnType | null>(null)
  const startedRef = useRef(false)

  const prepareMutation = useMutation(
    resultMutationOptions({
      mutationFn: () => getDnsImportDataResult({ name }),
      onSuccess: (dnsImportData) => {
        startedRef.current = false
        setProof(dnsImportData)
        if (connectedAddress) attempt.start(connectedAddress)
      },
    }),
  )

  const txId = scopeTransactionId(`dns-sync-manager-${name}`, attempt.scope)

  const finishFlow = () => {
    closeModal()
    clearTransaction()
    attempt.end()
    setProof(null)
    void Promise.all([
      queryClient.invalidateQueries({
        queryKey: getEnsOwnerQueryOptions({ name }).queryKey,
      }),
      queryClient.invalidateQueries({
        queryKey: getDnsOwnerQueryOptions({ name, strict: false }).queryKey,
      }),
    ])
  }

  const runSync = async () => {
    if (startedRef.current) return
    startedRef.current = true
    const operation = startAnalyticsOperation()
    try {
      if (!proof) throw new Error('DNS proof not ready')
      const walletClient = await getAppWalletClient(config, {
        account: connectedAddress,
      })
      if (!walletClient?.account || !publicClient) {
        throw new Error('No connected wallet')
      }
      const id = transactionManager.startTransaction(
        prepareSyncManagerTransaction({
          chain: ensChain,
          name,
          dnsImportData: proof,
          from: walletClient.account.address,
        }),
        createEOASigner(walletClient),
        {
          id: txId,
          description: `Sync manager for ${name}`,
          publicClient,
          chainId: CHAIN_ID,
        },
      )
      await waitForTransaction(id)
      operation.capture('dns:manager_sync', {
        ...getAnalyticsNameProperties(name),
        chain_id: CHAIN_ID,
      })
    } catch (err) {
      console.error('Sync manager failed:', err)
      startedRef.current = false
    }
  }

  const transactions: Transaction[] = proof
    ? [
        {
          id: txId,
          title: 'Sync manager',
          transactionName: `Sync manager for ${name}`,
          intent: {
            prepare: connectedAddress
              ? ({ walletClient }) =>
                  prepareSyncManagerTransaction({
                    chain: ensChain,
                    name,
                    dnsImportData: proof,
                    from: walletClient.account.address,
                  })
              : undefined,
          },
          onStart: () => void runSync(),
          onDone: finishFlow,
        },
      ]
    : []

  return {
    transactions,
    startSync: () => prepareMutation.mutate(),
    isPreparing: prepareMutation.isPending,
    prepareError: prepareMutation.error,
  }
}
