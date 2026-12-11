import { i18n } from '@lingui/core'
import { describe, expect, it } from 'vitest'
import {
  BudgetQuoteUnavailableError,
  InsufficientFundingError,
  PaymentSessionError,
} from './checkoutErrors'
import { getPricingWarning, type PricingWarning } from './pricingWarning'

i18n.loadAndActivate({ locale: 'en', messages: {} })

const run = (overrides: Partial<Parameters<typeof getPricingWarning>[0]>) =>
  getPricingWarning({
    approvalState: {},
    isPaidFromElsewhere: false,
    budgetFailureKind: null,
    mutationError: null,
    isAvailabilityError: false,
    domainName: 'jeff.eth',
    ...overrides,
  })

/** The warning as the sheet shows it: its text, or `gas-refusal` for the linked copy. */
const shown = (warning: PricingWarning) => {
  if (warning === null) return null
  if (warning.kind === 'gas-refusal') return 'gas-refusal'
  return typeof warning.message === 'string'
    ? warning.message
    : i18n._(warning.message)
}

describe('getPricingWarning', () => {
  it.each([
    ['nothing is wrong', {}, null],
    [
      'a rejected signature, even over a gas refusal',
      {
        approvalState: { approvalOutcome: 'rejected' },
        budgetFailureKind: 'gas-coverage',
      },
      'Signature cancelled. You can try again.',
    ],
    [
      "an L2 or ETH payment's own failure, as it reads",
      {
        isPaidFromElsewhere: true,
        approvalState: {
          approvalOutcome: 'failed',
          errorMessage: 'Bridge still settling',
        },
      },
      'Bridge still settling',
    ],
    ['a gas refusal', { budgetFailureKind: 'gas-coverage' }, 'gas-refusal'],
    [
      'any other failed quote',
      { budgetFailureKind: 'generic' },
      "We couldn't calculate the total. Please try again.",
    ],
    [
      'a gas refusal over a declined payment session',
      {
        budgetFailureKind: 'gas-coverage',
        mutationError: new PaymentSessionError({ isDeclined: true }),
      },
      'gas-refusal',
    ],
    [
      'a declined payment session',
      { mutationError: new PaymentSessionError({ isDeclined: true }) },
      'Signature cancelled. You can try again.',
    ],
    [
      'a payment session that could not be set up',
      { mutationError: new PaymentSessionError({ isDeclined: false }) },
      "We couldn't set up this payment. Please try again.",
    ],
    [
      'an availability check that failed',
      { isAvailabilityError: true, mutationError: new Error('rpc down') },
      "We couldn't confirm that jeff.eth is still available. Please try again.",
    ],
    [
      'nothing for a wallet short of funds, which says so elsewhere',
      {
        isAvailabilityError: true,
        mutationError: new InsufficientFundingError(10, 5),
      },
      null,
    ],
    [
      'nothing for a Pay-click refusal that no longer counts',
      {
        isAvailabilityError: true,
        mutationError: new BudgetQuoteUnavailableError({ cause: null }),
      },
      null,
    ],
  ] as const)('shows %s', (_name, overrides, expected) => {
    expect(shown(run(overrides))).toBe(expected)
  })
})
