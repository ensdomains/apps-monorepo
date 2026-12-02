import {
  findHcaBudgetUnquotedError,
  type HcaBudgetFailureKind,
} from '@ens-apps/smart-account'
import { BudgetQuoteUnavailableError } from './checkoutErrors'

/** Why a required budget quote failed, for its warning; null while none has. Payment stays blocked either way. */
export function getBudgetQuoteFailureKind(params: {
  readonly hasBudgetQuoteFailed: boolean
  readonly budgetError: unknown
  readonly mutationError: unknown
  readonly isBudgetQuerySuccess: boolean
}): HcaBudgetFailureKind | null {
  // A failed Pay click counts only until the quote recovers; after that its error is stale.
  const isPayClickRefused =
    params.mutationError instanceof BudgetQuoteUnavailableError &&
    !params.isBudgetQuerySuccess
  if (!params.hasBudgetQuoteFailed && !isPayClickRefused) return null
  const error = params.budgetError ?? params.mutationError
  return findHcaBudgetUnquotedError(error)?.kind ?? 'generic'
}
