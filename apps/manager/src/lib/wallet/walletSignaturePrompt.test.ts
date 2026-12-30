import { describe, expect, it, vi } from 'vitest'
import {
  isAwaitingWalletSignature,
  whileWalletAsks,
} from './walletSignaturePrompt'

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

describe('whileWalletAsks', () => {
  it('reports the wallet open only while the call runs', async () => {
    const onChange = vi.fn<(isOpen: boolean) => void>()
    const ask = vi.fn(async () => {
      expect(onChange.mock.calls).toEqual([[true]])
      return 'signature'
    })

    await expect(whileWalletAsks(onChange, ask)).resolves.toBe('signature')
    expect(onChange.mock.calls).toEqual([[true], [false]])
  })

  it('reports the wallet closed when the user rejects', async () => {
    const onChange = vi.fn<(isOpen: boolean) => void>()

    await expect(
      whileWalletAsks(onChange, async () => {
        throw new Error('User rejected the request')
      }),
    ).rejects.toThrow('User rejected the request')
    expect(onChange.mock.calls).toEqual([[true], [false]])
  })
})
