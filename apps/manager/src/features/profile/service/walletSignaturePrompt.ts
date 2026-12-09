import type { Signer } from '@ens-apps/transaction-manager'

interface TransactionSignatureSnapshot {
  readonly value: unknown
  readonly context: { readonly signer?: { readonly type: Signer['type'] } }
}

/**
 * True while the wallet holds the request: an EOA transaction sits in
 * `submitting` until the user signs or rejects it. Smart-account intents can
 * be session-signed with no prompt, so they never count.
 */
export const isAwaitingWalletSignature = (
  snapshot: TransactionSignatureSnapshot | undefined,
): boolean =>
  snapshot?.value === 'submitting' && snapshot.context.signer?.type === 'eoa'
