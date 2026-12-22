import type { HcaBudgetFailureKind } from '@ens-apps/smart-account'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { match, P } from 'ts-pattern'
import {
  BudgetQuoteUnavailableError,
  InsufficientFundingError,
  PaymentSessionError,
} from './checkoutErrors'

/** The sheet-level warning above the CTA: copy to translate, or the gas refusal, whose copy carries an Explorer link. */
export type PricingWarning =
  | { readonly kind: 'text'; readonly message: MessageDescriptor | string }
  | { readonly kind: 'gas-refusal' }
  | null

const text = (message: MessageDescriptor | string): PricingWarning => ({
  kind: 'text',
  message,
})

/** Pick the one warning to show; earlier causes win. */
export const getPricingWarning = ({
  approvalState,
  isPaidFromElsewhere,
  budgetFailureKind,
  mutationError,
  isAvailabilityError,
  domainName,
}: {
  readonly approvalState: {
    readonly approvalOutcome?: string
    readonly errorMessage?: string
  }
  readonly isPaidFromElsewhere: boolean
  readonly budgetFailureKind: HcaBudgetFailureKind | null
  readonly mutationError: unknown
  readonly isAvailabilityError: boolean
  readonly domainName: string
}): PricingWarning =>
  match({
    approvalState,
    isPaidFromElsewhere,
    budgetFailureKind,
    mutationError,
    isAvailabilityError,
  })
    .with({ approvalState: { approvalOutcome: 'rejected' } }, () =>
      text(msg`Signature cancelled. You can try again.`),
    )
    .with(
      {
        isPaidFromElsewhere: true,
        approvalState: { approvalOutcome: 'failed', errorMessage: P.string },
      },
      ({ approvalState }) => text(approvalState.errorMessage),
    )
    .with({ approvalState: { approvalOutcome: 'failed' } }, () =>
      text(
        msg`We couldn't approve your payment. Please try again and approve the payment in your wallet.`,
      ),
    )
    .with({ approvalState: { errorMessage: P.string } }, () =>
      text(msg`We couldn't start your registration. Please try again.`),
    )
    // No amount on a refusal: the fallback fees are a placeholder, not a gas estimate.
    .with(
      { budgetFailureKind: 'gas-coverage' },
      (): PricingWarning => ({ kind: 'gas-refusal' }),
    )
    .with({ budgetFailureKind: 'generic' }, () =>
      text(msg`We couldn't calculate the total. Please try again.`),
    )
    .with(
      { mutationError: P.instanceOf(PaymentSessionError) },
      ({ mutationError }) =>
        text(
          mutationError.isDeclined
            ? msg`Signature cancelled. You can try again.`
            : msg`We couldn't set up this payment. Please try again.`,
        ),
    )
    .with(
      {
        isAvailabilityError: true,
        // A refused quote is not an availability failure, even once it no longer counts.
        mutationError: P.not(
          P.union(
            P.instanceOf(InsufficientFundingError),
            P.instanceOf(BudgetQuoteUnavailableError),
          ),
        ),
      },
      () =>
        text(
          msg`We couldn't confirm that ${domainName} is still available. Please try again.`,
        ),
    )
    .otherwise(() => null)
