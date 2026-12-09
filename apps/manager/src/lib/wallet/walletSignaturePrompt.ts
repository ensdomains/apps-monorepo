interface TransactionSignatureSnapshot {
  readonly value: unknown
  readonly context: { readonly isAwaitingWallet?: boolean }
}

/**
 * True while the wallet holds the request: the transaction manager sets
 * `isAwaitingWallet` inside `submitting` only once it has asked the wallet to
 * sign, after its chain checks. Smart-account intents never set it.
 */
export const isAwaitingWalletSignature = (
  snapshot: TransactionSignatureSnapshot | undefined,
): boolean =>
  snapshot?.value === 'submitting' && snapshot.context.isAwaitingWallet === true
