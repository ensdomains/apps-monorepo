// biome-ignore-all lint/suspicious/noExplicitAny: test fixtures use loose typing
import { HcaFundingDeclinedError } from '@ens-apps/transaction-manager'
import { CallsBundleTimeoutError } from '@ens-apps/transaction-manager/errors/transaction.errors'
import { act, renderHook } from '@testing-library/react'
import { errAsync, okAsync, ResultAsync } from 'neverthrow'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { envConfig, l2Sources } from '@/config'
import type { RenewItem } from '../types'

// Mocked transaction-manager actors, the renew intent service, and app
// singletons. Declared via vi.hoisted so the vi.mock factories below can
// reference them.
const mocks = vi.hoisted(() => ({
  pollTransactionStatusActor: vi.fn(),
  readPaymentTokenAllowanceActor: vi.fn(),
  submitApprovalActor: vi.fn(),
  submitRenewBatchActor: vi.fn(),
  submitHcaRenewal: vi.fn(),
  fundHcaRenewalsFromL2: vi.fn(),
  fundHcaRenewalsWithEth: vi.fn(),
  getExpiry: vi.fn(),
  useSmartAccountContext: vi.fn(),
  useRenewalSigner: vi.fn(),
  useHcaFundingPrompt: vi.fn(),
  invalidateQueries: vi.fn(),
  capture: vi.fn(),
}))

// The hook imports the decline error from the package root, whose barrel pulls
// in the registration machine. Stub just that binding so the harness doesn't
// have to load the whole package for a `instanceof` check.
vi.mock('@ens-apps/transaction-manager', () => ({
  HcaFundingDeclinedError: class HcaFundingDeclinedError extends Error {
    constructor() {
      super('Funding was not approved, so no signature was requested.')
      this.name = 'HcaFundingDeclinedError'
    }
  },
}))

vi.mock(
  '@ens-apps/transaction-manager/machines/registration/registration.actors',
  () => ({
    pollTransactionStatusActor: mocks.pollTransactionStatusActor,
    readPaymentTokenAllowanceActor: mocks.readPaymentTokenAllowanceActor,
    submitApprovalActor: mocks.submitApprovalActor,
    submitRenewBatchActor: mocks.submitRenewBatchActor,
  }),
)
// The intent service is the smart-account route's whole I/O surface: it quotes,
// funds and submits, and resolves once the fill has landed.
vi.mock('@/features/renew/service/hcaRenewal', () => ({
  HCA_RENEWAL_INTENT_MAX_ITEMS: 25,
  fundHcaRenewalsFromL2: mocks.fundHcaRenewalsFromL2,
  fundHcaRenewalsWithEth: mocks.fundHcaRenewalsWithEth,
  submitHcaRenewal: mocks.submitHcaRenewal,
}))
vi.mock('@/features/profile/service/profileExpiry', () => ({
  getExpiry: mocks.getExpiry,
}))
vi.mock('@/lib/wagmi', () => ({ publicClient: {} }))
vi.mock('@/lib/posthog/events', () => ({
  track: mocks.capture,
  startAnalyticsOperation: () => ({ capture: mocks.capture }),
}))
vi.mock('@/utils/router/root-context', () => ({
  getQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
}))
vi.mock('@/lib/smart-account', () => ({
  useSmartAccountContext: mocks.useSmartAccountContext,
  useHcaFundingPrompt: mocks.useHcaFundingPrompt,
}))
vi.mock('@/features/renew/hooks/useRenewalSigner', () => ({
  useRenewalSigner: mocks.useRenewalSigner,
}))

import {
  ACCOUNT_LOADING_MESSAGE,
  RENEWED_CHECK_FAILED_MESSAGE,
  useBulkRenewSubmit,
  WALLET_REQUIRED_MESSAGE,
} from './useBulkRenewSubmit'

const EOA = '0x2222222222222222222222222222222222222222' as const
const HCA = '0x1111111111111111111111111111111111111111' as const

const walletClient = { account: { address: EOA } }

/** Smart-account mode: the renewal runs as an owner-signed intent on the HCA. */
const hcaAccount = {
  signer: { type: 'rhinestone' },
  ownerAddress: EOA,
  accountAddress: HCA,
  walletClient,
} as any
/** EOA-only mode: no HCA, so the wallet route submits and pays. */
const eoaAccount = {
  signer: { type: 'eoa', walletClient },
  ownerAddress: EOA,
  accountAddress: EOA,
  walletClient,
} as any
const disconnected = {
  signer: null,
  ownerAddress: null,
  accountAddress: null,
  walletClient: null,
} as any

const CURRENT_EXPIRY = 1_800_000_000n

const items = (labels: string[]): RenewItem[] =>
  labels.map((label) => ({
    label,
    duration: 31_557_600n,
    currentExpiry: CURRENT_EXPIRY,
  }))

/** What the chain reports for every name's expiry. */
const expiryOnChain = (expiry: bigint) =>
  okAsync({ expiry, isNonExpiring: false, protocol: 'v2' })

const args = {
  items: items(['one', 'two', 'three']),
  token: 'USDC' as const,
  sumPriceRaw: 3_000_000n,
  // What the sheet showed the wallet paying; every batch is checked against it.
  displayedDebit: { usdc: 4_000_000n, token: 0n },
}

/** Labels in each `renewBatch` the wallet route sent, in order. */
const batchLabels = () =>
  mocks.submitRenewBatchActor.mock.calls.map((call) =>
    call[0].renewals.map((renewal: RenewItem) => renewal.label),
  )

/** Labels passed to each intent the hook submitted, in order. */
const intentLabels = () =>
  mocks.submitHcaRenewal.mock.calls.map((call) =>
    call[0].items.map((item: RenewItem) => item.label),
  )

beforeEach(() => {
  vi.clearAllMocks()
  mocks.pollTransactionStatusActor.mockReturnValue(okAsync(undefined))
  mocks.readPaymentTokenAllowanceActor.mockReturnValue(okAsync(0n))
  mocks.submitApprovalActor.mockReturnValue(okAsync('approval-tx'))
  mocks.submitRenewBatchActor.mockReturnValue(okAsync('renew-tx'))
  mocks.submitHcaRenewal.mockResolvedValue({
    txId: 'intent-tx',
    quotedFeeUsdc: 1_000_000n,
  })
  mocks.getExpiry.mockReturnValue(expiryOnChain(CURRENT_EXPIRY))
  mocks.useSmartAccountContext.mockReturnValue(hcaAccount)
  // Any wallet but a Safe renews with the account's own signer.
  mocks.useRenewalSigner.mockImplementation(
    () => mocks.useSmartAccountContext().signer,
  )
  mocks.useHcaFundingPrompt.mockReturnValue({
    prompt: null,
    confirmFunding: vi.fn(),
    confirmApproval: vi.fn(),
    approvalState: { kind: 'idle' },
    onApprovalState: vi.fn(),
    approve: vi.fn(),
    decline: vi.fn(),
  })
})

describe('useBulkRenewSubmit (smart account)', () => {
  it('keeps retry available without counting an unobserved fill as failed', async () => {
    const timeout = new CallsBundleTimeoutError('renew-bundle', 120_000)
    mocks.submitHcaRenewal.mockRejectedValueOnce(timeout)
    const { result } = renderHook(() => useBulkRenewSubmit())
    await act(async () => {
      await result.current.submit(args)
    })
    expect(result.current.phase).toBe('error')
    expect(result.current.errorMessage).toBe(timeout.message)
    expect(mocks.capture).not.toHaveBeenCalledWith(
      'renewal:stage_fail',
      expect.anything(),
    )
  })

  it('fails fast when no wallet is connected', async () => {
    mocks.useSmartAccountContext.mockReturnValue(disconnected)
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit(args)
    })

    expect(result.current.phase).toBe('error')
    expect(result.current.errorMessage).toBe(WALLET_REQUIRED_MESSAGE)
    expect(mocks.capture).not.toHaveBeenCalled()
    expect(mocks.submitHcaRenewal).not.toHaveBeenCalled()
    expect(mocks.submitRenewBatchActor).not.toHaveBeenCalled()
  })

  it('never falls back to the gas-paying wallet route while the HCA initializes', async () => {
    // The wallet is connected, but the rhinestone signer isn't built yet.
    mocks.useSmartAccountContext.mockReturnValue({
      ...hcaAccount,
      signer: null,
    })
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit(args)
    })

    expect(result.current.phase).toBe('error')
    expect(result.current.errorMessage).toBe(ACCOUNT_LOADING_MESSAGE)
    expect(mocks.capture).not.toHaveBeenCalled()
    expect(mocks.submitHcaRenewal).not.toHaveBeenCalled()
    expect(mocks.submitApprovalActor).not.toHaveBeenCalled()
    expect(mocks.submitRenewBatchActor).not.toHaveBeenCalled()
  })

  it('renews the whole selection in one intent, with no approve transaction', async () => {
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit(args)
    })

    expect(result.current.phase).toBe('success')
    expect(intentLabels()).toEqual([['one', 'two', 'three']])
    // The intent funds its own price (permit/transferFrom inside the batch), so
    // nothing goes through the wallet-route actors.
    expect(mocks.readPaymentTokenAllowanceActor).not.toHaveBeenCalled()
    expect(mocks.submitApprovalActor).not.toHaveBeenCalled()
    expect(mocks.submitRenewBatchActor).not.toHaveBeenCalled()
    expect(result.current.statuses).toEqual({
      one: 'done',
      two: 'done',
      three: 'done',
    })
    expect(mocks.invalidateQueries).toHaveBeenCalled()
    // Nothing has failed yet, so nothing needs re-reading.
    expect(mocks.getExpiry).not.toHaveBeenCalled()
  })

  it('renews against the canonical v2 registrar with the connected owner', async () => {
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit(args)
    })

    const input = mocks.submitHcaRenewal.mock.calls[0]?.[0]
    expect(input.renewerAddress).toBe(
      envConfig.chain.contracts.ensEthRegistrar.address,
    )
    expect(input.protocol).toBe('v2')
    expect(input.ownerAddress).toBe(EOA)
    expect(input.signer.type).toBe('rhinestone')
    // The configured network, never a fallback chain.
    expect(input.chainId).toBe(envConfig.chain.id)
  })

  it('does not charge again for a chunk that renewed but failed its wait', async () => {
    // The fill landed but the wait errored, so the run never recorded it.
    mocks.submitHcaRenewal.mockRejectedValueOnce(
      new Error('Timed out waiting for the intent'),
    )
    const { result } = renderHook(() => useBulkRenewSubmit())
    await act(async () => {
      await result.current.submit(args)
    })
    expect(result.current.phase).toBe('error')

    mocks.getExpiry.mockReturnValue(expiryOnChain(CURRENT_EXPIRY + 31_557_600n))
    await act(async () => {
      await result.current.submit(args)
    })

    expect(result.current.phase).toBe('success')
    expect(mocks.submitHcaRenewal).toHaveBeenCalledOnce()
    expect(result.current.statuses).toEqual({
      one: 'done',
      two: 'done',
      three: 'done',
    })
  })

  it('renews again on retry a name whose expiry stayed below the paid target', async () => {
    mocks.submitHcaRenewal.mockRejectedValueOnce(
      new Error('The intent could not be filled'),
    )
    const { result } = renderHook(() => useBulkRenewSubmit())
    await act(async () => {
      await result.current.submit(args)
    })
    expect(result.current.phase).toBe('error')

    mocks.getExpiry.mockReturnValue(expiryOnChain(CURRENT_EXPIRY + 1n))
    await act(async () => {
      await result.current.submit(args)
    })

    expect(result.current.phase).toBe('success')
    expect(intentLabels()).toEqual([
      ['one', 'two', 'three'],
      ['one', 'two', 'three'],
    ])
  })

  it('refuses to retry when it cannot tell what already renewed', async () => {
    mocks.submitHcaRenewal.mockRejectedValueOnce(
      new Error('Timed out waiting for the intent'),
    )
    const { result } = renderHook(() => useBulkRenewSubmit())
    await act(async () => {
      await result.current.submit(args)
    })

    mocks.getExpiry.mockReturnValue(errAsync(new Error('rpc down')))
    await act(async () => {
      await result.current.submit(args)
    })

    expect(result.current.phase).toBe('error')
    expect(result.current.errorMessage).toBe(RENEWED_CHECK_FAILED_MESSAGE)
    expect(mocks.submitHcaRenewal).toHaveBeenCalledOnce()
  })

  it('splits a large selection into one intent per chunk', async () => {
    const many = items(Array.from({ length: 26 }, (_, i) => `name${i}`))
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit({ ...args, items: many })
    })

    expect(result.current.phase).toBe('success')
    expect(intentLabels().map((labels) => labels.length)).toEqual([25, 1])
  })

  it('pays a whole selection from an L2 with one bridge, then renews each chunk from the account', async () => {
    mocks.fundHcaRenewalsFromL2.mockResolvedValue(undefined)
    const chainId = l2Sources[0]?.chain.id ?? 0
    const many = items(Array.from({ length: 26 }, (_, i) => `name${i}`))
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit({
        ...args,
        items: many,
        l2Payment: { chainId, displayedCharge: 30_000_000n },
      })
    })

    expect(result.current.phase).toBe('success')
    expect(mocks.fundHcaRenewalsFromL2).toHaveBeenCalledOnce()
    const funding = mocks.fundHcaRenewalsFromL2.mock.calls[0]?.[0]
    expect(funding.batches.map((batch: unknown[]) => batch.length)).toEqual([
      25, 1,
    ])
    expect(funding.l2Funding).toMatchObject({
      source: { chain: { id: chainId } },
      displayedCharge: 30_000_000n,
    })
    // The bridge funded the account, so no chunk pays from the L2 again.
    expect(intentLabels().map((labels) => labels.length)).toEqual([25, 1])
    // Every chunk pays in the USDC the bridge delivered: Circle's, on Sepolia.
    const circleUsdc = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'
    expect(funding.paymentToken).toBe(circleUsdc)
    for (const [input] of mocks.submitHcaRenewal.mock.calls) {
      expect(input).not.toHaveProperty('l2Funding')
      expect(input.paymentToken).toBe(circleUsdc)
    }
  })

  // Say a retry once the bridge landed: the chosen L2 has nothing left to send.
  it('renews a chosen L2 with nothing to bridge in the Circle USDC the account holds', async () => {
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit({ ...args, isCirclePayment: true })
    })

    expect(result.current.phase).toBe('success')
    expect(mocks.fundHcaRenewalsFromL2).not.toHaveBeenCalled()
    expect(mocks.submitHcaRenewal).toHaveBeenCalled()
    for (const [input] of mocks.submitHcaRenewal.mock.calls) {
      expect(input.paymentToken).toBe(
        '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
      )
    }
  })

  it('pays a whole selection with ETH through one swap, then renews each chunk with the usual permit', async () => {
    mocks.fundHcaRenewalsWithEth.mockImplementation(async () => {
      expect(mocks.submitHcaRenewal).not.toHaveBeenCalled()
    })
    const many = items(Array.from({ length: 26 }, (_, i) => `name${i}`))
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit({
        ...args,
        items: many,
        ethPayment: { displayedCharge: 10n ** 16n },
      })
    })

    expect(result.current.phase).toBe('success')
    expect(mocks.fundHcaRenewalsWithEth).toHaveBeenCalledOnce()
    const funding = mocks.fundHcaRenewalsWithEth.mock.calls[0]?.[0]
    expect(funding.batches.map((batch: unknown[]) => batch.length)).toEqual([
      25, 1,
    ])
    expect(funding.ethFunding).toEqual({ displayedCharge: 10n ** 16n })
    expect(intentLabels().map((labels) => labels.length)).toEqual([25, 1])
    // Every chunk pays in the USDC the swap bought: Circle's, on Sepolia.
    const circleUsdc = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'
    expect(funding.paymentToken).toBe(circleUsdc)
    for (const [input] of mocks.submitHcaRenewal.mock.calls) {
      expect(input).not.toHaveProperty('ethFunding')
      expect(input.paymentToken).toBe(circleUsdc)
    }
  })

  it('renews nothing when the ETH swap fails', async () => {
    mocks.fundHcaRenewalsWithEth.mockRejectedValue(
      new Error('The ETH swap failed on-chain.'),
    )
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit({
        ...args,
        ethPayment: { displayedCharge: 10n ** 16n },
      })
    })

    expect(result.current.phase).toBe('error')
    expect(mocks.submitHcaRenewal).not.toHaveBeenCalled()
  })

  it('checks each chunk against what is left of the amount shown, without asking', async () => {
    mocks.submitHcaRenewal
      .mockResolvedValueOnce({
        txId: 'intent-1',
        quotedFeeUsdc: 1_000_000n,
        incomingUsdc: 3_000_000n,
      })
      .mockResolvedValueOnce({ txId: 'intent-2', quotedFeeUsdc: 1_000_000n })
    const many = items(Array.from({ length: 26 }, (_, i) => `name${i}`))
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit({ ...args, items: many })
    })

    expect(result.current.phase).toBe('success')
    const inputs = mocks.submitHcaRenewal.mock.calls.map(([input]) => input)
    expect(inputs.map((input) => input.displayedDebit)).toEqual([
      { usdc: 4_000_000n, token: 0n },
      { usdc: 1_000_000n, token: 0n },
    ])
    for (const input of inputs)
      expect(input).not.toHaveProperty('confirmFunding')
  })

  it('shows the wallet nothing to pay once an L2 has paid', async () => {
    mocks.fundHcaRenewalsFromL2.mockResolvedValue(undefined)
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit({
        ...args,
        l2Payment: { chainId: l2Sources[0]?.chain.id ?? 0 },
      })
    })

    expect(mocks.submitHcaRenewal.mock.calls[0]?.[0].displayedDebit).toEqual({
      usdc: 0n,
      token: 0n,
    })
  })

  it('never starts without the amount the sheet showed', async () => {
    const { displayedDebit: _shown, ...unshown } = args
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit(unshown)
    })

    expect(result.current.phase).toBe('error')
    expect(mocks.submitHcaRenewal).not.toHaveBeenCalled()
  })

  it('surfaces a failed intent and resumes after the chunks that landed', async () => {
    const many = items(Array.from({ length: 26 }, (_, i) => `name${i}`))
    mocks.submitHcaRenewal
      .mockResolvedValueOnce({ txId: 'intent-1', quotedFeeUsdc: 1_000_000n })
      .mockRejectedValueOnce(new Error('The intent could not be filled'))
      .mockResolvedValueOnce({ txId: 'intent-3', quotedFeeUsdc: 1_000_000n })

    const { result } = renderHook(() => useBulkRenewSubmit())
    await act(async () => {
      await result.current.submit({ ...args, items: many })
    })

    expect(result.current.phase).toBe('error')
    expect(result.current.errorMessage).toBe('The intent could not be filled')
    // The first chunk really did renew on-chain, so its names are done and the
    // failed chunk's names are marked.
    expect(result.current.statuses.name0).toBe('done')
    expect(result.current.statuses.name25).toBe('error')

    await act(async () => {
      await result.current.submit({ ...args, items: many })
    })

    expect(result.current.phase).toBe('success')
    // Chunk 1 is NOT paid for a second time.
    expect(intentLabels().map((labels) => labels.length)).toEqual([25, 1, 1])
  })

  it('returns to idle when the funding prompt is declined', async () => {
    mocks.submitHcaRenewal.mockRejectedValue(new HcaFundingDeclinedError())
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit(args)
    })

    // Nothing was signed and nothing was spent: no error, and the names are
    // still pending rather than failed.
    expect(result.current.phase).toBe('idle')
    expect(result.current.errorMessage).toBeUndefined()
    expect(result.current.statuses).toEqual({
      one: 'pending',
      two: 'pending',
      three: 'pending',
    })
  })

  it('ignores a stale submission after the dialog is reset mid-flight', async () => {
    // Gate the intent so we can reset while it is in-flight.
    let releaseIntent: () => void = () => {}
    mocks.submitHcaRenewal.mockReturnValue(
      new Promise((resolve) => {
        releaseIntent = () =>
          resolve({ txId: 'intent-tx', quotedFeeUsdc: 1_000_000n })
      }),
    )
    const { result } = renderHook(() => useBulkRenewSubmit())

    let submitPromise!: Promise<void>
    await act(async () => {
      submitPromise = result.current.submit(args)
      // Flush pre-intent microtasks so we park on the gated submission.
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(result.current.phase).toBe('renewing')

    act(() => {
      result.current.reset()
    })
    expect(result.current.phase).toBe('idle')

    await act(async () => {
      releaseIntent()
      await submitPromise
    })
    expect(result.current.phase).toBe('idle')
  })

  it('reset() clears status and returns to idle', async () => {
    const { result } = renderHook(() => useBulkRenewSubmit())
    await act(async () => {
      await result.current.submit(args)
    })

    act(() => {
      result.current.reset()
    })

    expect(result.current.phase).toBe('idle')
    expect(result.current.statuses).toEqual({})
  })
})

describe('useBulkRenewSubmit (Safe{Wallet})', () => {
  it('renews from the Safe with its connector, never through the HCA it cannot sign for', async () => {
    // The account context still builds an HCA signer for a Safe owner.
    const safeSigner = {
      type: 'eoa',
      walletClient,
      connector: { id: 'walletConnect' },
    }
    mocks.useRenewalSigner.mockReturnValue(safeSigner)
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit(args)
    })

    expect(result.current.phase).toBe('success')
    expect(mocks.submitHcaRenewal).not.toHaveBeenCalled()
    expect(mocks.submitApprovalActor.mock.calls[0]?.[0]?.signer).toBe(
      safeSigner,
    )
    expect(
      mocks.submitRenewBatchActor.mock.calls.map((call) => call[0]?.signer),
    ).toEqual([safeSigner])
  })
})

describe('useBulkRenewSubmit (EOA only)', () => {
  beforeEach(() => {
    mocks.useSmartAccountContext.mockReturnValue(eoaAccount)
  })

  it('approves the summed price once, then renews the selection in one renewBatch', async () => {
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit(args)
    })

    expect(result.current.phase).toBe('success')
    // One approve for the whole selection; the batch pulls from it.
    expect(mocks.submitApprovalActor).toHaveBeenCalledTimes(1)
    expect(mocks.submitApprovalActor.mock.calls[0]?.[0]?.tokenPrice).toBe(
      3_000_000n,
    )
    expect(batchLabels()).toEqual([['one', 'two', 'three']])
    expect(mocks.submitHcaRenewal).not.toHaveBeenCalled()
    expect(mocks.invalidateQueries).toHaveBeenCalled()
  })

  it('renews from the connected wallet, never through the HCA', async () => {
    // Without an HCA there is no intent route: `AbstractETHRegistrar.renew`
    // charges `msg.sender`, so the EOA must be both the sender and the payer.
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit(args)
    })

    for (const call of mocks.submitRenewBatchActor.mock.calls) {
      expect(call[0]?.signer?.type).toBe('eoa')
    }
    expect(mocks.submitApprovalActor.mock.calls[0]?.[0]?.signer?.type).toBe(
      'eoa',
    )
  })

  it('authorizes against the canonical registrar, not a separate deployment', async () => {
    // Regression guard, inverted from what it used to assert: renewal must leave
    // the registrar and token to the actors' own canonical defaults. Overriding
    // them with the standalone-HCA deployment approved -- and renewed on -- a
    // registrar that had never registered the name, which reverts
    // `NameNotRenewable(label)`.
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit(args)
    })

    for (const mock of [
      mocks.readPaymentTokenAllowanceActor,
      mocks.submitApprovalActor,
    ]) {
      const arg = mock.mock.calls[0]?.[0]
      expect(arg?.registrarAddress).toBeUndefined()
      expect(arg?.paymentTokenAddress).toBeUndefined()
    }
  })

  it('reads the allowance for the connected wallet, not the HCA', async () => {
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit(args)
    })

    expect(mocks.readPaymentTokenAllowanceActor.mock.calls[0]?.[0]?.owner).toBe(
      EOA,
    )
  })

  it('skips approval when the allowance already covers the batch', async () => {
    mocks.readPaymentTokenAllowanceActor.mockReturnValue(okAsync(9_999_999n))
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit(args)
    })

    expect(mocks.submitApprovalActor).not.toHaveBeenCalled()
    expect(batchLabels()).toEqual([['one', 'two', 'three']])
  })

  it('resumes after the chunks that landed instead of re-paying for them', async () => {
    // Each chunk is one atomic renewBatch, but chunks are separate transactions:
    // the chunks before the failure really did renew, so a retry skips them.
    const many = items(Array.from({ length: 26 }, (_, i) => `name${i}`))
    mocks.readPaymentTokenAllowanceActor.mockReturnValue(okAsync(9_999_999n))
    mocks.submitRenewBatchActor
      .mockReturnValueOnce(okAsync('renew-1'))
      .mockReturnValueOnce(errAsync(new Error('boom')))
    const { result } = renderHook(() => useBulkRenewSubmit())

    await act(async () => {
      await result.current.submit({ ...args, items: many })
    })
    expect(result.current.phase).toBe('error')
    expect(result.current.statuses.name0).toBe('done')
    expect(result.current.statuses.name25).toBe('error')

    await act(async () => {
      await result.current.submit({ ...args, items: many })
    })
    expect(result.current.phase).toBe('success')
    // The first chunk is not renewed (or paid for) a second time.
    expect(batchLabels().map((labels) => labels.length)).toEqual([25, 1, 1])
  })

  it('ignores a stale submission after the dialog is reset mid-flight', async () => {
    mocks.readPaymentTokenAllowanceActor.mockReturnValue(okAsync(9_999_999n))
    // Gate the first renewal's confirmation so we can reset while it's in-flight.
    let releaseRenew: () => void = () => {}
    mocks.pollTransactionStatusActor.mockReturnValue(
      ResultAsync.fromSafePromise(
        new Promise<void>((resolve) => {
          releaseRenew = resolve
        }),
      ),
    )
    const { result } = renderHook(() => useBulkRenewSubmit())

    let submitPromise!: Promise<void>
    await act(async () => {
      submitPromise = result.current.submit(args)
      // Flush pre-renew microtasks so we park at the gated confirmation.
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
    expect(result.current.phase).toBe('renewing')

    // User closes and reopens the dialog — its effect calls reset().
    act(() => {
      result.current.reset()
    })
    expect(result.current.phase).toBe('idle')

    // The in-flight renewal now confirms; it must NOT flip the reset dialog to
    // 'success' — the run is stale.
    await act(async () => {
      releaseRenew()
      await submitPromise
    })
    expect(result.current.phase).toBe('idle')
  })

  it('reset() clears status and returns to idle', async () => {
    const { result } = renderHook(() => useBulkRenewSubmit())
    await act(async () => {
      await result.current.submit(args)
    })

    act(() => {
      result.current.reset()
    })

    expect(result.current.phase).toBe('idle')
    expect(result.current.statuses).toEqual({})
  })
})

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useSearch: () => ({ referrer: '0x1234' }),
}))

it.each(['eoa', 'hca'] as const)(
  'passes URL attribution into each %s bulk renewal',
  async (mode) => {
    mocks.useSmartAccountContext.mockReturnValue(
      mode === 'eoa' ? eoaAccount : hcaAccount,
    )
    const { result } = renderHook(() => useBulkRenewSubmit())
    await act(async () => {
      await result.current.submit(args)
    })
    const expected = `0x${'0'.repeat(60)}1234`
    if (mode === 'eoa') {
      expect(mocks.submitRenewBatchActor).toHaveBeenCalledOnce()
      expect(mocks.submitRenewBatchActor.mock.calls[0]?.[0].renewals).toEqual(
        args.items.map((item) => ({ ...item, referrer: expected })),
      )
    } else {
      expect(mocks.submitHcaRenewal).toHaveBeenCalledOnce()
      expect(mocks.submitHcaRenewal.mock.calls[0]?.[0].items).toEqual(
        args.items.map((item) => ({ ...item, referrer: expected })),
      )
    }
  },
)

it('cancels a detached bulk funding run before another chunk can submit', async () => {
  let release: (value: {
    readonly txId: string
    readonly quotedFeeUsdc: bigint
  }) => void = () => undefined
  const pending = new Promise<{
    readonly txId: string
    readonly quotedFeeUsdc: bigint
  }>((resolve) => {
    release = resolve
  })
  mocks.submitHcaRenewal.mockReturnValueOnce(pending)
  const { result, unmount } = renderHook(() => useBulkRenewSubmit())
  const many = Array.from({ length: 26 }, (_, index) => ({
    duration: 31_557_600n,
    currentExpiry: CURRENT_EXPIRY,
    label: `detached-${index}`,
  }))
  let running: Promise<void> = Promise.resolve()
  await act(async () => {
    running = result.current.submit({ ...args, items: many })
    for (let index = 0; index < 10; index += 1) await Promise.resolve()
  })
  const signal = mocks.submitHcaRenewal.mock.calls[0]?.[0].signal
  expect(signal.aborted).toBe(false)
  unmount()
  expect(signal.aborted).toBe(true)
  release({ txId: 'finished-first-chunk', quotedFeeUsdc: 1n })
  await act(async () => await running)
  expect(mocks.submitHcaRenewal).toHaveBeenCalledOnce()
  expect(
    mocks.capture.mock.calls.filter(
      ([event]) => event === 'renewal:flow_complete',
    ),
  ).toEqual([])
})

it.each(['eoa', 'hca'] as const)(
  'captures a completed %s bulk run after dashboard unmount without paying another chunk',
  async (mode) => {
    mocks.useSmartAccountContext.mockReturnValue(
      mode === 'eoa' ? eoaAccount : hcaAccount,
    )
    mocks.readPaymentTokenAllowanceActor.mockReturnValue(okAsync(9_999_999n))
    let confirm: () => void = () => undefined
    const pending = new Promise<void>((resolve) => {
      confirm = resolve
    })
    mocks.pollTransactionStatusActor.mockReturnValue(
      ResultAsync.fromSafePromise(pending),
    )
    mocks.submitHcaRenewal.mockImplementation(() =>
      pending.then(() => ({ txId: 'confirmed', quotedFeeUsdc: 1n })),
    )
    const { result, unmount } = renderHook(() => useBulkRenewSubmit())
    let running = Promise.resolve()
    await act(async () => {
      running = result.current.submit(args)
      for (let index = 0; index < 10; index += 1) await Promise.resolve()
    })
    const started = mocks.capture.mock.calls.find(
      ([event]) => event === 'renewal:flow_start',
    )?.[1]
    unmount()
    confirm()
    await act(async () => await running)
    expect(mocks.capture).toHaveBeenCalledWith('renewal:flow_complete', {
      flow_id: started.flow_id,
      is_bulk: true,
      protocol_version: 'v2',
      v1_item_count: 0,
      v2_item_count: 3,
      item_count: 3,
    })
    expect(
      mocks.capture.mock.calls.filter(
        ([event]) => event === 'renewal:flow_complete',
      ),
    ).toHaveLength(1)
  },
)
