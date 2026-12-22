import { describe, expect, it } from 'vitest'
import { walletTxIdOf } from './renewalUi.selectors'

describe('walletTxIdOf', () => {
  const context = { approvalTxId: 'approve-1', renewalTxId: 'renew-1' }

  it.each([
    { step: 'waitingForTokenApproval', txId: 'approve-1' },
    { step: 'waitingForRenewal', txId: 'renew-1' },
    { step: 'checkingAllowance', txId: undefined },
    { step: 'submittingPlainRenewal', txId: undefined },
    { step: 'success', txId: undefined },
  ])('follows $txId in $step', ({ step, txId }) => {
    expect(walletTxIdOf(step, context)).toBe(txId)
  })
})
