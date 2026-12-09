import { waitForTransaction } from '@ens-apps/transaction-manager'
import { describe, expect, it, vi } from 'vitest'
import { createActor, createMachine } from 'xstate'
import {
  waitForWalletTransaction,
  walletSignatureListenerFor,
  watchWalletSignature,
} from './walletSignaturePrompt'

const getTransaction = vi.hoisted(() => vi.fn())
vi.mock('@ens-apps/transaction-manager', () => ({
  transactionManager: { getTransaction },
  waitForTransaction: vi.fn(),
}))

// Mirrors the transaction machine's states around the wallet prompt.
const transactionLifecycle = createMachine({
  initial: 'preparing',
  states: {
    preparing: { on: { PREPARED: 'submitting' } },
    submitting: {
      on: { SIGNED: 'pending', REJECTED: 'error', RETRY: 'retrying' },
    },
    retrying: { on: { RESUBMIT: 'submitting' } },
    pending: { on: { MINED: 'confirming' } },
    confirming: { on: { CONFIRMED: 'success' } },
    success: {},
    error: {},
  },
})

const startWatching = () => {
  const actor = createActor(transactionLifecycle).start()
  const onChange = vi.fn<(awaiting: boolean) => void>()
  const stop = watchWalletSignature(actor, onChange)
  return { actor, onChange, stop }
}

describe('watchWalletSignature', () => {
  it('reports the wallet wait only while the request is with the wallet', () => {
    const { actor, onChange } = startWatching()

    expect(onChange).not.toHaveBeenCalled()
    actor.send({ type: 'PREPARED' })
    expect(onChange.mock.calls).toEqual([[true]])

    actor.send({ type: 'SIGNED' })
    actor.send({ type: 'MINED' })
    actor.send({ type: 'CONFIRMED' })
    expect(onChange.mock.calls).toEqual([[true], [false]])
  })

  it('clears the wallet wait when the signature is rejected', () => {
    const { actor, onChange } = startWatching()

    actor.send({ type: 'PREPARED' })
    actor.send({ type: 'REJECTED' })

    expect(onChange.mock.calls).toEqual([[true], [false]])
  })

  it('reports the wallet wait again when a submission is retried', () => {
    const { actor, onChange } = startWatching()

    actor.send({ type: 'PREPARED' })
    actor.send({ type: 'RETRY' })
    actor.send({ type: 'RESUBMIT' })

    expect(onChange.mock.calls).toEqual([[true], [false], [true]])
  })

  it('reports a request that is already with the wallet when watching starts', () => {
    const actor = createActor(transactionLifecycle).start()
    actor.send({ type: 'PREPARED' })
    const onChange = vi.fn<(awaiting: boolean) => void>()

    watchWalletSignature(actor, onChange)

    expect(onChange.mock.calls).toEqual([[true]])
  })

  it('ends on false and ignores later states once stopped', () => {
    const { actor, onChange, stop } = startWatching()

    actor.send({ type: 'PREPARED' })
    stop()
    actor.send({ type: 'RETRY' })
    actor.send({ type: 'RESUBMIT' })

    expect(onChange.mock.calls).toEqual([[true], [false]])
  })

  it('does nothing when the transaction is not found', () => {
    const onChange = vi.fn<(awaiting: boolean) => void>()

    watchWalletSignature(undefined, onChange)()

    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('waitForWalletTransaction', () => {
  it('ends the wallet wait when the user rejects the signature', async () => {
    const actor = createActor(transactionLifecycle).start()
    actor.send({ type: 'PREPARED' })
    getTransaction.mockReturnValue(actor)
    vi.mocked(waitForTransaction).mockRejectedValueOnce(
      new Error('User rejected the request'),
    )
    const onChange = vi.fn<(awaiting: boolean) => void>()

    await expect(waitForWalletTransaction('tx-1', onChange)).rejects.toThrow(
      'User rejected the request',
    )

    expect(getTransaction).toHaveBeenCalledWith('tx-1')
    expect(onChange.mock.calls).toEqual([[true], [false]])
  })
})

describe('walletSignatureListenerFor', () => {
  const listener = () => undefined

  it('reports the wallet wait for an EOA signer', () => {
    expect(walletSignatureListenerFor('eoa', listener)).toBe(listener)
  })

  it('does not report a wallet wait for a smart-account signer', () => {
    expect(walletSignatureListenerFor('rhinestone', listener)).toBeUndefined()
  })
})
