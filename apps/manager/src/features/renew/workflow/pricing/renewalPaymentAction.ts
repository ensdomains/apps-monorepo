import { match } from 'ts-pattern'

export type RenewalPaymentAction =
  | 'sign-payment-approval'
  | 'sign-renewal'
  | 'wallet-prompt'
  | 'renewing'
  | 'loading'
  | 'swap-and-renew'
  | 'sign-approval'
  | 'renew'

/** The payment button's action; a wallet holding a signature wins over "Renewing...". */
export const getRenewalPaymentAction = (state: {
  readonly isReviewingPayment: boolean
  readonly isApprovalRequired: boolean
  readonly isAwaitingApproval: boolean
  readonly isWalletPromptOpen: boolean
  readonly isIntentRoute: boolean
  readonly isQuoting: boolean
  readonly isPaidWithEth: boolean
}): RenewalPaymentAction =>
  match(state)
    .returnType<RenewalPaymentAction>()
    .with(
      { isReviewingPayment: true, isApprovalRequired: true },
      () => 'sign-payment-approval',
    )
    .with({ isReviewingPayment: true }, () => 'sign-renewal')
    .with(
      { isAwaitingApproval: true, isWalletPromptOpen: true },
      () => 'wallet-prompt',
    )
    .with({ isAwaitingApproval: true }, () => 'renewing')
    .with({ isQuoting: true }, () => 'loading')
    .with({ isIntentRoute: true, isPaidWithEth: true }, () => 'swap-and-renew')
    .with({ isIntentRoute: true }, () => 'sign-approval')
    .otherwise(() => 'renew')
