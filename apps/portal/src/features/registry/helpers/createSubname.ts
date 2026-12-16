import { getAnalyticsNameProperties } from '@ens-apps/utils/posthog/nameProperties'
/**
 * Pure async function to create a subname.
 *
 * Prepares the createSubname transaction, starts it through
 * the transaction manager, and waits for completion.
 */

import {
  type Signer,
  transactionManager,
  waitForTransaction,
} from '@ens-apps/transaction-manager'
import type { Address, Hex, WalletClient } from 'viem'
import { startAnalyticsOperation } from '@/lib/posthog/events'
import {
  type CreateSubnameWrite,
  prepareCreateSubnameTransactions,
} from '../utils/create-subname.helpers'

export type CreateSubnameParameters = {
  /** Where the subname is written, by protocol version */
  readonly write: CreateSubnameWrite
  /** The label of the subname to create */
  readonly label: string
  /** The owner address of the new subname */
  readonly owner: Address
  /** The wallet client with account */
  readonly walletClient: WalletClient
  /** Signer for the transaction */
  readonly signer: Signer
  /** Chain ID */
  readonly chainId: number
  /** Parent name (for description) */
  readonly parentName: string
  /** Transaction ID for tracking */
  readonly id: string
  /** Which of the create's transactions to send, from 0 (V1 groups its calls by whether they bundle). */
  readonly stepIndex: number
  /** V1: whether the calls go as one atomic bundle; fixed for the whole create. */
  readonly canBatchAtomically: boolean
  /** V2 only: expiry timestamp in seconds (unix). Defaults to 1 year via ensjs. */
  readonly expires?: bigint
}

export interface CreateSubnameResult {
  readonly txId: string
  readonly hash: Hex
  readonly isLastStep: boolean
}

export async function createSubname(
  params: CreateSubnameParameters,
): Promise<CreateSubnameResult> {
  const {
    write,
    label,
    owner,
    walletClient,
    signer,
    chainId,
    parentName,
    id,
    expires,
    stepIndex,
    canBatchAtomically,
  } = params

  const operation = startAnalyticsOperation()
  const intents = prepareCreateSubnameTransactions({
    write,
    parentName,
    label,
    owner,
    walletClient,
    chainId,
    expires,
    canBatchAtomically,
  })
  const intent = intents[stepIndex]
  if (!intent) throw new Error('No such create step')

  const txId = transactionManager.startTransaction(intent, signer, {
    id,
    chainId,
    description: `Create subname ${label}.${parentName}`,
  })

  const result = await waitForTransaction(txId)
  const isLastStep = stepIndex === intents.length - 1
  if (isLastStep) {
    operation.capture('subname:name_create', {
      ...getAnalyticsNameProperties(`${label}.${parentName}`),
      chain_id: chainId,
    })
  }

  return {
    txId,
    hash: result.hash,
    isLastStep,
  }
}
