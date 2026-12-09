import {
  type Signer,
  transactionManager,
  type WaitForTransactionResult,
  waitForTransaction,
} from '@ens-apps/transaction-manager'

export type AwaitingWalletSignatureListener = (awaiting: boolean) => void

interface TransactionSnapshot {
  readonly value: unknown
}

export interface TransactionSnapshotSource {
  readonly getSnapshot: () => TransactionSnapshot
  readonly subscribe: (listener: (snapshot: TransactionSnapshot) => void) => {
    readonly unsubscribe: () => void
  }
}

// An EOA request sits in `submitting` until the wallet signs or rejects it.
export const isAwaitingWalletSignature = (stateValue: unknown): boolean =>
  stateValue === 'submitting'

/** Reports each change in wallet-signature wait; the returned stop always ends on `false`. */
export const watchWalletSignature = (
  transaction: TransactionSnapshotSource | undefined,
  onChange: AwaitingWalletSignatureListener | undefined,
): (() => void) => {
  if (!transaction || !onChange) return () => undefined

  let awaiting = false
  const report = (snapshot: TransactionSnapshot) => {
    const next = isAwaitingWalletSignature(snapshot.value)
    if (next === awaiting) return
    awaiting = next
    onChange(next)
  }

  report(transaction.getSnapshot())
  const subscription = transaction.subscribe(report)

  return () => {
    subscription.unsubscribe()
    if (awaiting) onChange(false)
    awaiting = false
  }
}

// Smart-account intents can be session-signed, so only EOA requests prompt.
export const walletSignatureListenerFor = (
  signerType: Signer['type'],
  listener: AwaitingWalletSignatureListener | undefined,
): AwaitingWalletSignatureListener | undefined =>
  signerType === 'eoa' ? listener : undefined

export const waitForWalletTransaction = async (
  transactionId: string,
  onAwaitingWalletSignatureChange?: AwaitingWalletSignatureListener,
): Promise<WaitForTransactionResult> => {
  const stopWatching = watchWalletSignature(
    transactionManager.getTransaction(transactionId),
    onAwaitingWalletSignatureChange,
  )
  try {
    return await waitForTransaction(transactionId)
  } finally {
    stopWatching()
  }
}
