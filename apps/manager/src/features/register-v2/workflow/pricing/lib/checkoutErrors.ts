import { TaggedError } from '@ens-apps/utils/neverthrow'

/** Raised when the wallet cannot cover the funding budget. */
export class InsufficientFundingError extends Error {
  constructor(
    readonly required: number,
    readonly available: number,
  ) {
    super('Insufficient USDC to fund the registration')
    this.name = 'InsufficientFundingError'
  }
}

/**
 * The funding budget could not be quoted. Not a funding failure, but still a
 * hard stop: the only figure left is the price, which is less than the permit
 * must cover, so proceeding strands a paid-for commitment (Immunefi #93021).
 */
export class BudgetQuoteUnavailableError extends TaggedError(
  'BudgetQuoteUnavailableError',
)<{
  cause: unknown
}> {}

/** The session an ETH or L2 payment signs with was declined or could not be authorized. */
export class PaymentSessionError extends TaggedError('PaymentSessionError')<{
  readonly isDeclined: boolean
}> {}
