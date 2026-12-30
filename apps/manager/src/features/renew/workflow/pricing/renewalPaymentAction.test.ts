import { describe, expect, it } from 'vitest'
import { getRenewalPaymentAction } from './renewalPaymentAction'

const idle = {
  isReviewingPayment: false,
  isApprovalRequired: false,
  isAwaitingApproval: false,
  isWalletPromptOpen: false,
  isIntentRoute: true,
  isQuoting: false,
  isPaidWithEth: false,
}

describe('getRenewalPaymentAction', () => {
  it.each([
    {
      label: 'the wallet holds the renewal signature',
      state: { ...idle, isAwaitingApproval: true, isWalletPromptOpen: true },
      action: 'wallet-prompt',
    },
    {
      label: 'the renewal is quoted or submitted, with nothing in the wallet',
      state: { ...idle, isAwaitingApproval: true },
      action: 'renewing',
    },
    {
      label: 'an increased payment is under review, even with a prompt open',
      state: {
        ...idle,
        isReviewingPayment: true,
        isAwaitingApproval: true,
        isWalletPromptOpen: true,
      },
      action: 'sign-renewal',
    },
    {
      label: 'another flow holds the wallet while this one is idle',
      state: { ...idle, isWalletPromptOpen: true },
      action: 'sign-approval',
    },
    {
      label: 'the quote loads',
      state: { ...idle, isQuoting: true },
      action: 'loading',
    },
    {
      label: 'the EOA route is idle',
      state: { ...idle, isIntentRoute: false },
      action: 'renew',
    },
  ] as const)('is $action when $label', ({ state, action }) => {
    expect(getRenewalPaymentAction(state)).toBe(action)
  })
})
