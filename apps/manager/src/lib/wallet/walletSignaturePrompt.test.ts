import { describe, expect, it } from 'vitest'
import { isAwaitingWalletSignature } from './walletSignaturePrompt'

const snapshot = (value: unknown, isAwaitingWallet?: boolean) => ({
  value,
  context: isAwaitingWallet === undefined ? {} : { isAwaitingWallet },
})

describe('isAwaitingWalletSignature', () => {
  it('is true once the wallet has been asked to sign', () => {
    expect(isAwaitingWalletSignature(snapshot('submitting', true))).toBe(true)
  })

  it.each([
    {
      label: 'submitting before the wallet is asked (chain read pending)',
      input: snapshot('submitting', false),
    },
    { label: 'a context without the flag', input: snapshot('submitting') },
    { label: 'preparing', input: snapshot('preparing', false) },
    { label: 'pending a receipt', input: snapshot('pending', false) },
    { label: 'a rejected signature', input: snapshot({ error: 'submission' }) },
    { label: 'no transaction', input: undefined },
  ])('is false for $label', ({ input }) => {
    expect(isAwaitingWalletSignature(input)).toBe(false)
  })
})
