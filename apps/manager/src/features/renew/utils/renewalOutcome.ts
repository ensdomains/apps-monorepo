import {
  CallsBundleTimeoutError,
  TransactionRevertedError,
  TransactionStoppedError,
  TransactionTimeoutError,
} from '@ens-apps/transaction-manager/errors/transaction.errors'

/** The orchestrator accepted the renewal, but the app could not observe its fill. */
class UnobservedRenewalError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
  }
}

export const isUnobservedRenewal = (error: unknown): boolean =>
  error instanceof UnobservedRenewalError ||
  error instanceof TransactionTimeoutError ||
  error instanceof CallsBundleTimeoutError ||
  error instanceof TransactionStoppedError

/** The SDK's IntentFailedError sets no name, so it is matched by its message and intent id. */
const isFailedIntentFill = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  const context: unknown = Reflect.get(error, 'context')
  const isFailedIntent =
    error.message === 'Intent failed' &&
    typeof context === 'object' &&
    context !== null &&
    'intentId' in context
  return isFailedIntent || isFailedIntentFill(error.cause)
}

export const classifyRenewalFillError = (
  error: unknown,
  isIntentAccepted: boolean,
): unknown =>
  isIntentAccepted &&
  !(error instanceof TransactionRevertedError) &&
  !isFailedIntentFill(error)
    ? new UnobservedRenewalError(error)
    : error
