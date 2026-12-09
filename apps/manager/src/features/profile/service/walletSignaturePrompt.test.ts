import { describe, expect, it } from 'vitest'
import { isAwaitingWalletSignature } from './walletSignaturePrompt'

const snapshot = (value: unknown, signerType?: 'eoa' | 'rhinestone') => ({
  value,
  context: { signer: signerType ? { type: signerType } : undefined },
})

describe('isAwaitingWalletSignature', () => {
  it.each([
    { state: 'preparing', value: 'preparing' },
    { state: 'retrying', value: 'retrying' },
    { state: 'pending', value: 'pending' },
    { state: 'success', value: 'success' },
    { state: 'a rejected signature', value: { error: 'submission' } },
  ])('is false for an EOA transaction in $state', ({ value }) => {
    expect(isAwaitingWalletSignature(snapshot(value, 'eoa'))).toBe(false)
  })

  it('is true while an EOA transaction is with the wallet', () => {
    expect(isAwaitingWalletSignature(snapshot('submitting', 'eoa'))).toBe(true)
  })

  it('is false for a smart-account intent, which a session can sign', () => {
    expect(
      isAwaitingWalletSignature(snapshot('submitting', 'rhinestone')),
    ).toBe(false)
  })

  it.each([
    { label: 'no transaction', input: undefined },
    { label: 'no signer', input: snapshot('submitting') },
  ])('is false with $label', ({ input }) => {
    expect(isAwaitingWalletSignature(input)).toBe(false)
  })
})
