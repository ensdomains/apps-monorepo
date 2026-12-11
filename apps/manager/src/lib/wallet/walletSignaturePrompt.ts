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

export type WalletRequestListener = (isOpen: boolean) => void

/**
 * Runs `ask`, the one call that opens a wallet prompt, and reports it open
 * only for that call: not for the reads before it or the receipt after it.
 */
export const whileWalletAsks = async <T>(
  onChange: WalletRequestListener | undefined,
  ask: () => Promise<T>,
): Promise<T> => {
  onChange?.(true)
  try {
    return await ask()
  } finally {
    onChange?.(false)
  }
}
