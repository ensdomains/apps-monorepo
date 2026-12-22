import type { Address, Hash, Hex, PublicClient } from 'viem'
import { sepolia } from 'viem/chains'
import { describe, expect, it, vi } from 'vitest'
import { createActor, fromPromise, waitFor } from 'xstate'
import {
  CallsBundleTimeoutError,
  SessionRefundCapExceededError,
  TransactionSubmissionError,
  TransactionUserRejectedError,
} from '../../errors/transaction.errors'
import { transactionManager } from '../../providers/transactionManager'
import type { L2FundingSource, Signer } from '../../types/signer.types'
import type { TransactionRequest } from '../../types/transaction.types'
import type { EthFunding, PendingEthSwap } from './registration.eth.actors'
import {
  type HcaSessionEnableParams,
  L2_BRIDGE_CLAIMABLE_MS,
} from './registration.hca.actors'
import {
  REGISTRATION_TX_IDS,
  registrationMachine,
  type UnsettledL2Bridge,
} from './registration.machine'
import {
  buildRegistrationRecord,
  getResumeTarget,
} from './registration.persistence'

const HCA = '0xaaaa000000000000000000000000000000000001' as Address
const WALLET = '0x1111111111111111111111111111111111111111' as Address
const BUDGET = 15_000_000n
const RESOLVER = '0xbbbb000000000000000000000000000000000002' as Address
const COMMITMENT = `0x${'ab'.repeat(32)}` as Hash
const SECRET = `0x${'cd'.repeat(32)}` as Hex

const permit = {
  owner: WALLET,
  spender: HCA,
  value: BUDGET,
  deadline: 1_800_000_000n,
  v: 27,
  r: `0x${'11'.repeat(32)}`,
  s: `0x${'22'.repeat(32)}`,
} as const

/**
 * Stand-in for the stored session-enable proof. The owner signs the session
 * authorization once; this payload is rebuilt from storage on every run.
 */
const SESSION_ENABLE = {
  enableData: { stub: 'enable-data' },
  permissionId: `0x${'33'.repeat(32)}`,
  sessionKey: '0x2222222222222222222222222222222222222222',
  validUntil: 2_000_000_000n,
} as unknown as HcaSessionEnableParams

/**
 * Stub only the standalone-HCA actors the funding path walks through. Anything
 * further down the flow (commitment polling, reveal) never starts because the
 * assertions stop at the funding decision.
 */
const startHcaRegistration = (overrides: {
  /** HCA USDC balance per `checkingHcaFunding` visit (last value repeats). */
  balances?: bigint[]
  signFundingPermit?: ReturnType<typeof vi.fn>
  submitFundingAndCommit?: ReturnType<typeof vi.fn>
  /** Overrides the balance stub entirely (e.g. to simulate an RPC failure). */
  readHcaUsdcBalance?: ReturnType<typeof vi.fn>
  estimateHcaBudget?: ReturnType<typeof vi.fn>
  hcaBudget?: bigint
  /** The USDC wallet debit the confirm screen showed, if any. */
  displayedWalletDebit?: bigint
  /** Stored session-enable proof, as rebuilt from storage on every run. */
  hcaSessionEnable?: HcaSessionEnableParams
  pollTransactionStatus?: ReturnType<typeof vi.fn>
  validateCommitment?: ReturnType<typeof vi.fn>
  /** Orchestrator status lookup for the reveal intent. */
  fetchIntentStatus?: (intentId: bigint) => Promise<string | null>
  /** Funds the HCA from an L2 instead of with a permit. */
  l2Funding?: L2FundingSource
  displayedL2Charge?: bigint
  unsettledL2Bridge?: UnsettledL2Bridge
  submitL2Bridge?: ReturnType<typeof vi.fn>
  awaitL2Bridge?: ReturnType<typeof vi.fn>
  /** Funds the HCA with the wallet's ETH instead of with a permit. */
  ethFunding?: EthFunding
  /** An ETH swap an abandoned run sent, as read back from storage. */
  pendingEthSwap?: PendingEthSwap
  swapEthForUsdc?: ReturnType<typeof vi.fn>
  /** The USDC the run pays in, when not the deployment's. */
  paymentTokenAddress?: Address
}) => {
  const estimateHcaBudget =
    overrides.estimateHcaBudget ??
    vi.fn(async () => ({
      total: BUDGET,
      commitCost: 4_000_000n,
      registerCost: 6_000_000n,
      registrationPrice: 5_000_000n,
      // price + HCA_MAX_LEG_FEES_USDC — the ceiling the estimator accepted this
      // budget under, and the bound the permit is then checked against.
      expectedMaximum: 30_000_000n,
      source: 'quote' as const,
    }))
  const signFundingPermit =
    overrides.signFundingPermit ?? vi.fn(async () => permit)
  const submitFundingAndCommit =
    overrides.submitFundingAndCommit ??
    vi.fn(() => new Promise(() => {})) /* park: assertions stop here */

  const submitL2Bridge =
    overrides.submitL2Bridge ?? vi.fn(async () => 'tx-reg-l2-bridge')
  const awaitL2Bridge = overrides.awaitL2Bridge ?? vi.fn(async () => 'landed')
  const swapEthForUsdc =
    overrides.swapEthForUsdc ?? vi.fn(async () => 1_000_000n)

  const balances = overrides.balances ?? [0n]
  let fundingChecks = 0

  const actor = createActor(
    registrationMachine.provide({
      actors: {
        estimateHcaBudget: fromPromise(estimateHcaBudget) as never,
        readHcaUsdcBalance: fromPromise(
          overrides.readHcaUsdcBalance ??
            (async () => {
              const balance =
                balances[Math.min(fundingChecks, balances.length - 1)] ?? 0n
              fundingChecks += 1
              return balance
            }),
        ) as never,
        signFundingPermit: fromPromise(signFundingPermit) as never,
        submitFundingAndCommit: fromPromise(submitFundingAndCommit) as never,
        submitL2Bridge: fromPromise(submitL2Bridge) as never,
        awaitL2Bridge: fromPromise(awaitL2Bridge) as never,
        swapEthForUsdc: fromPromise(swapEthForUsdc) as never,
        ...(overrides.pollTransactionStatus && {
          pollTransactionStatus: fromPromise(
            overrides.pollTransactionStatus,
          ) as never,
        }),
        ...(overrides.validateCommitment && {
          validateCommitment: fromPromise(
            overrides.validateCommitment,
          ) as never,
        }),
      },
    }),
    { input: { chainId: sepolia.id } },
  )

  actor.start()
  const start = () =>
    actor.send({
      type: 'START_REGISTRATION',
      name: 'myname.eth',
      duration: 31_536_000n,
      token: 'USDC',
      price: 5_000_000n,
      signer: { type: 'rhinestone' } as unknown as Signer,
      accountAddress: HCA,
      ownerAddress: WALLET,
      publicClient: { chain: sepolia } as unknown as PublicClient,
      hcaSessionEnable: overrides.hcaSessionEnable ?? SESSION_ENABLE,
      ...(overrides.hcaBudget !== undefined
        ? { hcaBudget: overrides.hcaBudget }
        : {}),
      ...(overrides.displayedWalletDebit !== undefined
        ? { displayedWalletDebit: overrides.displayedWalletDebit }
        : {}),
      ...(overrides.fetchIntentStatus
        ? { fetchIntentStatus: overrides.fetchIntentStatus }
        : {}),
      ...(overrides.l2Funding ? { l2Funding: overrides.l2Funding } : {}),
      ...(overrides.displayedL2Charge !== undefined
        ? { displayedL2Charge: overrides.displayedL2Charge }
        : {}),
      unsettledL2Bridge: overrides.unsettledL2Bridge,
      ...(overrides.ethFunding ? { ethFunding: overrides.ethFunding } : {}),
      ...(overrides.pendingEthSwap
        ? { pendingEthSwap: overrides.pendingEthSwap }
        : {}),
      paymentTokenAddress: overrides.paymentTokenAddress,
    })
  start()

  return {
    actor,
    /** Starts another run on the same actor, as a changed label does. */
    start,
    estimateHcaBudget,
    signFundingPermit,
    submitFundingAndCommit,
    submitL2Bridge,
    awaitL2Bridge,
    swapEthForUsdc,
  }
}

const EOA_RESOLVER = '0xcccc000000000000000000000000000000000003' as Address
const EOA_COMMITMENT = {
  commitment: `0x${'44'.repeat(32)}`,
  secret: `0x${'55'.repeat(32)}`,
} as const

/**
 * Pure-EOA leg: resolver check (→ deployment) → commitment generation →
 * commit. Only the actors up to the commit are stubbed; the assertions stop
 * there.
 */
const startEoaRegistration = (overrides: {
  referrer?: `0x${string}`
  checkResolverDeployment?: ReturnType<typeof vi.fn>
  deployResolver?: ReturnType<typeof vi.fn>
  resolveResolverDeployment?: ReturnType<typeof vi.fn>
  /** The app asks for the ETH address (Explorer). */
  shouldSetEthAddress?: boolean
  submitEthAddress?: ReturnType<typeof vi.fn>
  readEthAddress?: ReturnType<typeof vi.fn>
  generateCommitment?: ReturnType<typeof vi.fn>
  submitCommitment?: ReturnType<typeof vi.fn>
  /** Stubbed only by the tests that walk past the commit. */
  submitRegistration?: ReturnType<typeof vi.fn>
  verifyRegistration?: ReturnType<typeof vi.fn>
  /** The wallet bundles atomically (EIP-5792). */
  canBatchAtomically?: boolean
  submitEoaSetupBundle?: ReturnType<typeof vi.fn>
  pollTransactionStatus?: ReturnType<typeof vi.fn>
  validateCommitment?: ReturnType<typeof vi.fn>
}) => {
  const checkResolverDeployment =
    overrides.checkResolverDeployment ??
    vi.fn(async () => ({ resolverAddress: EOA_RESOLVER, deployed: false }))
  const deployResolver =
    overrides.deployResolver ??
    vi.fn(async () => ({ txId: 'resolver-tx', salt: 1n }))
  const resolveResolverDeployment =
    overrides.resolveResolverDeployment ??
    vi.fn(async () => ({ resolverAddress: EOA_RESOLVER }))
  const submitEthAddress =
    overrides.submitEthAddress ?? vi.fn(async () => 'eth-address-tx')
  const readEthAddress = overrides.readEthAddress ?? vi.fn(async () => false)
  const generateCommitment =
    overrides.generateCommitment ?? vi.fn(async () => EOA_COMMITMENT)
  const submitCommitment =
    overrides.submitCommitment ??
    vi.fn(() => new Promise(() => {})) /* park: assertions stop here */
  const submitRegistration =
    overrides.submitRegistration ?? vi.fn(() => new Promise(() => {}))
  const verifyRegistration =
    overrides.verifyRegistration ??
    vi.fn(async () => ({ verified: false, registeredToOther: false }))
  const submitEoaSetupBundle =
    overrides.submitEoaSetupBundle ??
    vi.fn(async () => ({ txId: 'setup-bundle-tx', approvedPrice: 10n }))

  const actor = createActor(
    registrationMachine.provide({
      actors: {
        checkResolverDeployment: fromPromise(checkResolverDeployment) as never,
        deployResolver: fromPromise(deployResolver) as never,
        resolveResolverDeployment: fromPromise(
          resolveResolverDeployment,
        ) as never,
        submitEthAddress: fromPromise(submitEthAddress) as never,
        readEthAddress: fromPromise(readEthAddress) as never,
        generateCommitment: fromPromise(generateCommitment) as never,
        submitCommitment: fromPromise(submitCommitment) as never,
        submitEoaSetupBundle: fromPromise(submitEoaSetupBundle) as never,
        // The cooldown spine: nothing to assert on, so each step resolves
        // straight through to the reveal.
        pollTransactionStatus: fromPromise(
          overrides.pollTransactionStatus ?? (async () => undefined),
        ) as never,
        ...(overrides.validateCommitment && {
          validateCommitment: fromPromise(
            overrides.validateCommitment,
          ) as never,
        }),
        readMinCommitmentAge: fromPromise(async () => 0n) as never,
        readPaymentAuthorization: fromPromise(async () => ({
          allowance: 10n,
          livePrice: 10n,
        })) as never,
        waitAfterCommitment: fromPromise(async () => undefined) as never,
        submitRegistration: fromPromise(submitRegistration) as never,
        verifyRegistration: fromPromise(verifyRegistration) as never,
      },
    }),
    { input: { chainId: sepolia.id } },
  )

  actor.start()
  actor.send({
    type: 'START_REGISTRATION',
    referrer: overrides.referrer,
    name: 'myname.eth',
    duration: 31_536_000n,
    token: 'USDC',
    price: 5_000_000n,
    signer: { type: 'eoa' } as unknown as Signer,
    accountAddress: WALLET,
    ownerAddress: WALLET,
    publicClient: { chain: sepolia } as unknown as PublicClient,
    canBatchAtomically: overrides.canBatchAtomically,
    shouldSetEthAddress: overrides.shouldSetEthAddress,
  })

  return {
    actor,
    checkResolverDeployment,
    deployResolver,
    submitEthAddress,
    readEthAddress,
    generateCommitment,
    submitCommitment,
    submitEoaSetupBundle,
    submitRegistration,
    verifyRegistration,
  }
}

describe('registrationMachine — standalone-HCA funding', () => {
  it('skips the funding permit when the HCA already covers the budget', async () => {
    const { actor, signFundingPermit } = startHcaRegistration({
      balances: [BUDGET],
    })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    // Leftover budget from a prior registration ⇒ zero extra wallet prompts.
    expect(signFundingPermit).not.toHaveBeenCalled()
    expect(actor.getSnapshot().context.permit).toBeUndefined()
  })

  it('signs a funding permit for the SHORTFALL, not the whole budget', async () => {
    // The HCA keeps unspent budget from prior registrations. Permitting the
    // full budget on top of that leftover re-funds it every run and ratchets
    // the balance up, so the permit must cover only the difference.
    const balance = 1_504_912n
    const { actor, signFundingPermit } = startHcaRegistration({
      balances: [balance],
    })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    expect(signFundingPermit).toHaveBeenCalledOnce()
    expect(signFundingPermit.mock.calls[0][0].input).toMatchObject({
      wallet: WALLET,
      hca: HCA,
      value: BUDGET - balance,
    })
    expect(actor.getSnapshot().context.permit).toEqual(permit)
  })

  it('permits the full budget when the balance read fails', async () => {
    // An unreadable balance must not be guessed at: over-permitting leaves the
    // surplus in the user-owned HCA, whereas assuming funds we could not see
    // risks an under-funded reveal that reverts.
    const { actor, signFundingPermit } = startHcaRegistration({
      readHcaUsdcBalance: vi.fn(async () => {
        throw new Error('rpc down')
      }),
    })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    expect(signFundingPermit.mock.calls[0][0].input).toMatchObject({
      value: BUDGET,
    })
  })

  it('bounds the permit it asks for by the ceiling and the displayed figure', async () => {
    // `value` is derived from figures the orchestrator returned over HTTP, so
    // the actor is handed both bounds it must re-check before prompting: one
    // computed from the on-chain price, one from what the user was shown. Both
    // net off the standing balance exactly as `value` does.
    const balance = 1_000_000n
    const { actor, signFundingPermit } = startHcaRegistration({
      balances: [balance],
      displayedWalletDebit: BUDGET - balance,
    })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    expect(signFundingPermit.mock.calls[0][0].input).toMatchObject({
      value: BUDGET - balance,
      bounds: {
        expectedMaximum: 30_000_000n - balance,
        displayedValue: BUDGET - balance,
      },
    })
  })

  it('passes no consent bound when checkout had no figure to show', async () => {
    // A failed budget quote leaves the confirm screen showing the price alone.
    // There is nothing the user consented to, so only the independent ceiling
    // applies — inventing a bound here would block a legitimate registration.
    const { actor, signFundingPermit } = startHcaRegistration({
      balances: [0n],
    })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    const { bounds } = signFundingPermit.mock.calls[0][0].input
    expect(bounds.displayedValue).toBeUndefined()
    expect(bounds.expectedMaximum).toBe(30_000_000n)
  })

  it('requests no signature when the budget estimate is refused', async () => {
    // The estimator throws when the orchestrator's figures exceed the expected
    // maximum. The flow must stop there — the wallet is never reached.
    const { actor, signFundingPermit } = startHcaRegistration({
      estimateHcaBudget: vi.fn(async () => {
        throw new Error('above the expected maximum of 30 USDC')
      }),
    })

    await waitFor(actor, (s) => s.matches('error'))

    expect(signFundingPermit).not.toHaveBeenCalled()
    expect(actor.getSnapshot().context.error?.message).toMatch(
      /above the expected maximum/,
    )
    // Retryable: a transient bad quote should not strand the user.
    expect(actor.getSnapshot().context.retryTarget).toBe('computingHcaBudget')
  })

  it('honours a caller-supplied budget instead of estimating one', async () => {
    const { actor, estimateHcaBudget } = startHcaRegistration({
      hcaBudget: 42_000_000n,
      balances: [42_000_000n],
    })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    expect(estimateHcaBudget).not.toHaveBeenCalled()
    expect(actor.getSnapshot().context.hcaBudget).toBe(42_000_000n)
  })

  it('discards the signed permit on retry so an expired one is never resubmitted', async () => {
    // The EIP-2612 permit carries a 1-hour deadline; retrying with the stored
    // signature after that window reverts every attempt. The retry must go back
    // through the funding check, which either skips the permit (the HCA was
    // funded by the failed attempt) or signs a fresh one.
    const submitFundingAndCommit = vi
      .fn()
      .mockRejectedValueOnce(new Error('relayer rejected the intent'))
      .mockImplementation(() => new Promise(() => {}))

    // Second visit sees the HCA funded by the attempt that failed afterwards.
    const { actor, signFundingPermit } = startHcaRegistration({
      balances: [BUDGET - 1n, BUDGET],
      submitFundingAndCommit,
    })

    await waitFor(actor, (s) => s.matches('error'))
    expect(actor.getSnapshot().context.permit).toEqual(permit)
    expect(actor.getSnapshot().context.retryTarget).toBe(
      'submittingSetupBundle',
    )

    actor.send({ type: 'RETRY' })
    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    // Re-entering the funding check found the HCA funded, so the retry carries
    // no permit at all rather than replaying the expiring signature.
    expect(actor.getSnapshot().context.permit).toBeUndefined()
    expect(signFundingPermit).toHaveBeenCalledOnce()
    // A stale commitment is cleared too, so the reveal can't bind to it.
    expect(actor.getSnapshot().context.commitmentTxId).toBeUndefined()
  })
})

describe('registrationMachine — paid with ETH', () => {
  const ethFunding: EthFunding = { displayedCharge: 10n ** 16n }
  const SWAP: PendingEthSwap = {
    hash: `0x${'de'.repeat(32)}` as Hash,
    deadline: 1_800_000_000n,
  }

  it('buys the USDC with ETH, then funds the HCA with the usual permit', async () => {
    const balance = 1_000_000n
    const { actor, swapEthForUsdc, signFundingPermit, submitFundingAndCommit } =
      startHcaRegistration({ balances: [balance], ethFunding })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    expect(swapEthForUsdc.mock.calls[0][0].input).toMatchObject({
      permitValue: BUDGET - balance,
      funding: ethFunding,
    })
    expect(signFundingPermit.mock.calls[0][0].input.value).toBe(
      BUDGET - balance,
    )
    expect(swapEthForUsdc.mock.invocationCallOrder[0]).toBeLessThan(
      signFundingPermit.mock.invocationCallOrder[0] ?? 0,
    )
    expect(submitFundingAndCommit.mock.calls[0][0].input.permit).toBe(permit)
  })

  it('budgets, funds and commits in the token the swap buys', async () => {
    const circleUsdc: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'
    const readHcaUsdcBalance = vi.fn(async () => 0n)
    const {
      actor,
      estimateHcaBudget,
      signFundingPermit,
      submitFundingAndCommit,
    } = startHcaRegistration({
      ethFunding,
      paymentTokenAddress: circleUsdc,
      readHcaUsdcBalance,
    })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    expect(estimateHcaBudget.mock.calls[0][0].input.paymentToken).toBe(
      circleUsdc,
    )
    expect(readHcaUsdcBalance.mock.calls[0]?.[0]).toMatchObject({
      input: { token: circleUsdc },
    })
    expect(signFundingPermit.mock.calls[0][0].input.token).toMatchObject({
      address: circleUsdc,
    })
    expect(submitFundingAndCommit.mock.calls[0][0].input.paymentToken).toBe(
      circleUsdc,
    )
  })

  it('swaps nothing when the HCA already holds the budget', async () => {
    const { actor, swapEthForUsdc, signFundingPermit } = startHcaRegistration({
      balances: [BUDGET],
      ethFunding,
    })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    expect(swapEthForUsdc).not.toHaveBeenCalled()
    expect(signFundingPermit).not.toHaveBeenCalled()
  })

  it('counts a swap an abandoned run sent before buying again', async () => {
    const { actor, swapEthForUsdc } = startHcaRegistration({
      balances: [0n],
      ethFunding,
      pendingEthSwap: SWAP,
    })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    expect(swapEthForUsdc.mock.calls[0][0].input.pendingSwap).toBe(SWAP)
    expect(actor.getSnapshot().context.pendingEthSwap).toBeUndefined()
  })

  it('counts a sent swap on retry instead of swapping again', async () => {
    const { actor, swapEthForUsdc } = startHcaRegistration({
      balances: [0n],
      ethFunding,
      swapEthForUsdc: vi
        .fn()
        .mockImplementationOnce(
          async ({
            input,
          }: {
            input: { onSwapSent: (swap: PendingEthSwap) => void }
          }) => {
            input.onSwapSent(SWAP)
            throw new Error('lost track of the receipt')
          },
        )
        .mockResolvedValue(0n),
    })

    await waitFor(actor, (s) => s.matches('error'))
    expect(actor.getSnapshot().context.pendingEthSwap).toBe(SWAP)
    actor.send({ type: 'RETRY' })
    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    expect(swapEthForUsdc.mock.calls[1][0].input.pendingSwap).toBe(SWAP)
    expect(actor.getSnapshot().context.pendingEthSwap).toBeUndefined()
  })

  it('stops for a retry when the swap fails, without asking for the permit', async () => {
    const { actor, signFundingPermit } = startHcaRegistration({
      balances: [0n],
      ethFunding,
      swapEthForUsdc: vi.fn(async () => {
        throw new Error('The ETH exchange rate is too high.')
      }),
    })

    await waitFor(actor, (s) => s.matches('error'))

    expect(signFundingPermit).not.toHaveBeenCalled()
    expect(actor.getSnapshot().context.retryTarget).toBe('signingFundingPermit')
  })
})

describe('registrationMachine — paid from an L2', () => {
  const l2Funding = { chain: { id: 84532 } } as unknown as L2FundingSource

  it('bridges the shortfall in from the L2 instead of a permit, then commits as usual', async () => {
    const balance = 1_000_000n
    const { actor, signFundingPermit, submitL2Bridge, submitFundingAndCommit } =
      startHcaRegistration({
        balances: [balance],
        displayedWalletDebit: BUDGET - balance,
        l2Funding,
        pollTransactionStatus: vi.fn(async () => undefined),
      })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    expect(signFundingPermit).not.toHaveBeenCalled()
    expect(submitL2Bridge.mock.calls[0][0].input.payment).toEqual({
      source: l2Funding,
      // What the permit would have carried, bounded the same way.
      amount: BUDGET - balance,
      bounds: {
        expectedMaximum: 30_000_000n - balance,
        displayedValue: BUDGET - balance,
      },
    })
    // The Sepolia commit leg, with no permit left to carry.
    const { input } = submitFundingAndCommit.mock.calls[0][0]
    expect(input.permit).toBeUndefined()
    expect(input.sessionEnable).toBe(SESSION_ENABLE)
  })

  it('bridges in the token the run pays in', async () => {
    const circleUsdc: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'
    const { actor, submitL2Bridge } = startHcaRegistration({
      balances: [0n],
      l2Funding,
      paymentTokenAddress: circleUsdc,
      pollTransactionStatus: vi.fn(async () => undefined),
    })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    expect(submitL2Bridge.mock.calls[0][0].input.paymentToken).toBe(circleUsdc)
  })

  it('bridges nothing when the HCA already holds the budget', async () => {
    const { actor, submitL2Bridge } = startHcaRegistration({
      balances: [BUDGET],
      l2Funding,
    })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    expect(submitL2Bridge).not.toHaveBeenCalled()
  })

  it('bridges the whole budget when the balance read fails', async () => {
    const { actor, submitL2Bridge } = startHcaRegistration({
      readHcaUsdcBalance: vi.fn(async () => {
        throw new Error('rpc down')
      }),
      l2Funding,
    })

    await waitFor(actor, (s) => s.matches('bridgingFromL2'))

    expect(submitL2Bridge.mock.calls[0][0].input.payment.amount).toBe(BUDGET)
  })

  it('re-reads the balance on retry, so a bridge that landed is not paid twice', async () => {
    const { actor, submitL2Bridge } = startHcaRegistration({
      balances: [0n, BUDGET],
      l2Funding,
      pollTransactionStatus: vi.fn(async () => {
        throw new Error('lost track of the fill')
      }),
    })

    await waitFor(actor, (s) => s.matches('error'))
    actor.send({ type: 'RETRY' })
    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    expect(submitL2Bridge).toHaveBeenCalledOnce()
  })

  // The balance alone can't tell a bridge still filling from one never sent.
  const sentBridge = () =>
    vi.fn(
      async ({
        input,
      }: {
        input: { onIntentSubmitted?: (intentId: bigint) => void }
      }) => {
        input.onIntentSubmitted?.(9n)
        return 'tx-reg-l2-bridge'
      },
    )

  it('settles a sent bridge on retry instead of paying again', async () => {
    const { actor, submitL2Bridge, awaitL2Bridge } = startHcaRegistration({
      // Still filling when the retry reads the balance.
      balances: [0n, 0n],
      l2Funding,
      submitL2Bridge: sentBridge(),
      pollTransactionStatus: vi.fn(async () => {
        throw new Error('lost track of the fill')
      }),
    })

    const sentAt = Date.now()
    await waitFor(actor, (s) => s.matches('error'))
    expect(actor.getSnapshot().context.unsettledL2Bridge).toEqual({
      intentId: 9n,
      claimableUntil: expect.any(Number),
      fundsHcaTo: BUDGET,
    })
    actor.send({ type: 'RETRY' })
    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    const { input } = awaitL2Bridge.mock.calls[0][0]
    expect(input.intentId).toBe(9n)
    // Its permit may still be claimed until then, however long it stays unknown.
    expect(input.claimableUntil).toBeGreaterThanOrEqual(
      sentAt + L2_BRIDGE_CLAIMABLE_MS,
    )
    expect(submitL2Bridge).toHaveBeenCalledOnce()
    expect(actor.getSnapshot().context.unsettledL2Bridge).toBeUndefined()
  })

  it('settles a sent bridge against the escrow its route paid into', async () => {
    const escrow = {
      chainId: 8453,
      portal: '0xec000769a73b70e16f361a442292500b3bcf4a85',
      intentHash: `0x${'ab'.repeat(32)}`,
      refundableAt: 1_800_000_000_000,
    } as const
    const { actor, awaitL2Bridge } = startHcaRegistration({
      balances: [0n, 0n],
      l2Funding,
      submitL2Bridge: vi.fn(
        async ({
          input,
        }: {
          input: { onIntentSubmitted?: (id: bigint, held?: unknown) => void }
        }) => {
          input.onIntentSubmitted?.(9n, escrow)
          return 'tx-reg-l2-bridge'
        },
      ),
      pollTransactionStatus: vi.fn(async () => {
        throw new Error('lost track of the fill')
      }),
    })

    await waitFor(actor, (s) => s.matches('error'))
    actor.send({ type: 'RETRY' })
    await waitFor(actor, () => awaitL2Bridge.mock.calls.length === 1)

    expect(awaitL2Bridge.mock.calls[0][0].input.escrow).toEqual(escrow)
  })

  it('pays again once the sent bridge is dead', async () => {
    const { actor, submitL2Bridge } = startHcaRegistration({
      balances: [0n, 0n],
      l2Funding,
      submitL2Bridge: sentBridge(),
      awaitL2Bridge: vi.fn(async () => 'dead'),
      pollTransactionStatus: vi
        .fn()
        .mockRejectedValueOnce(new Error('intent failed'))
        .mockImplementation(() => new Promise(() => {})),
    })

    await waitFor(actor, (s) => s.matches('error'))
    actor.send({ type: 'RETRY' })
    await waitFor(actor, () => submitL2Bridge.mock.calls.length === 2)
  })

  // The next run must neither take a cancelled run's payment over (same tx
  // id) nor pay alongside it, as that payment was sized for the old name.
  it("waits out a cancelled run's running bridge, then bridges the rest", async () => {
    const PRICIER = BUDGET + 3_000_000n
    const reads: (bigint | undefined)[] = []
    let fill = () => {}
    const { actor, start, submitL2Bridge } = startHcaRegistration({
      estimateHcaBudget: vi
        .fn()
        .mockResolvedValueOnce({ total: BUDGET, expectedMaximum: PRICIER })
        .mockResolvedValue({ total: PRICIER, expectedMaximum: PRICIER }),
      readHcaUsdcBalance: vi.fn(
        async ({ input }: { input: { atLeast?: bigint } }) => {
          reads.push(input.atLeast)
          return reads.length === 1 ? 0n : BUDGET
        },
      ),
      l2Funding,
      pollTransactionStatus: vi
        .fn()
        .mockReturnValueOnce(new Promise(() => {}))
        .mockReturnValueOnce(
          new Promise<void>((resolve) => {
            fill = resolve
          }),
        )
        .mockReturnValue(new Promise(() => {})),
    })

    await waitFor(actor, (s) => s.matches('waitingForL2Bridge'))
    actor.send({ type: 'CANCEL' })
    start()
    await waitFor(actor, (s) => s.matches('awaitingPriorL2BridgeTx'))
    // The old payment's intent is accepted while the new run waits.
    submitL2Bridge.mock.calls[0][0].input.onIntentSubmitted(9n)
    expect(actor.getSnapshot().context).toMatchObject({
      unsettledL2Bridge: { intentId: 9n, fundsHcaTo: BUDGET },
      isL2BridgeFromPriorRun: true,
    })
    fill()
    await waitFor(actor, () => submitL2Bridge.mock.calls.length === 2)

    expect(reads).toEqual([undefined, BUDGET])
    expect(submitL2Bridge.mock.calls[1][0].input.payment.amount).toBe(
      PRICIER - BUDGET,
    )
    expect(actor.getSnapshot().context.unsettledL2Bridge).toBeUndefined()
  })

  // Resuming re-quotes the budget, which may have outgrown the run's bridge.
  it("bridges the rest when a resumed run's own bridge no longer covers it", async () => {
    const PRICIER = BUDGET + 3_000_000n
    const reads: (bigint | undefined)[] = []
    const { actor, submitL2Bridge } = startHcaRegistration({
      estimateHcaBudget: vi
        .fn()
        .mockReturnValueOnce(new Promise(() => {}))
        .mockResolvedValue({ total: PRICIER, expectedMaximum: PRICIER }),
      readHcaUsdcBalance: vi.fn(
        async ({ input }: { input: { atLeast?: bigint } }) => {
          reads.push(input.atLeast)
          return reads.length === 1 ? 0n : BUDGET
        },
      ),
      l2Funding,
    })

    actor.send({ type: 'SUSPEND' })
    actor.send({
      type: 'RESUME',
      stage: 'checkingHcaFunding',
      context: {
        chainId: sepolia.id,
        name: 'myname.eth',
        duration: 31_536_000n,
        selectedToken: 'USDC',
        tokenPrice: 5_000_000n,
        signerType: 'rhinestone',
        accountAddress: HCA,
        ownerAddress: WALLET,
        unsettledL2Bridge: {
          intentId: 9n,
          claimableUntil: 0,
          fundsHcaTo: BUDGET,
        },
        isL2BridgeFromPriorRun: false,
      },
      deps: {
        signer: { type: 'rhinestone' } as unknown as Signer,
        publicClient: { chain: sepolia } as unknown as PublicClient,
        l2Funding,
      },
    })
    await waitFor(actor, () => submitL2Bridge.mock.calls.length > 0)

    expect(reads).toEqual([undefined, BUDGET])
    expect(submitL2Bridge.mock.calls[0][0].input.payment.amount).toBe(
      PRICIER - BUDGET,
    )
  })

  // A cancelled run's bridge may still arrive, and was sized for that run.
  const cancelledRunBridge = (fundsHcaTo: bigint) => ({
    intentId: 9n,
    claimableUntil: 0,
    fundsHcaTo,
  })

  it("waits for a cancelled run's bridge, then reads the balance again", async () => {
    const reads: (bigint | undefined)[] = []
    // Short before the old bridge lands, covered after.
    const balances = [0n, BUDGET]
    const { actor, submitL2Bridge, awaitL2Bridge, submitFundingAndCommit } =
      startHcaRegistration({
        readHcaUsdcBalance: vi.fn(
          async ({ input }: { input: { atLeast?: bigint } }) => {
            reads.push(input.atLeast)
            return balances[reads.length - 1]
          },
        ),
        l2Funding,
        unsettledL2Bridge: cancelledRunBridge(BUDGET),
      })

    await waitFor(actor, () => submitFundingAndCommit.mock.calls.length > 0)

    expect(awaitL2Bridge.mock.calls[0][0].input.intentId).toBe(9n)
    // Only a read that shows the bridge decides: a lagging one would pay again.
    expect(reads).toEqual([undefined, BUDGET])
    expect(submitL2Bridge).not.toHaveBeenCalled()
    expect(actor.getSnapshot().context.unsettledL2Bridge).toBeUndefined()
    expect(actor.getSnapshot().context.hcaBalanceFloor).toBeUndefined()
  })

  // A reload mid-read must still find the bridge, or it would pay again.
  it("keeps a cancelled run's landed bridge until the read shows it", async () => {
    const { actor } = startHcaRegistration({
      readHcaUsdcBalance: vi.fn(({ input }: { input: { atLeast?: bigint } }) =>
        input.atLeast === undefined
          ? Promise.resolve(0n)
          : new Promise(() => {}),
      ),
      l2Funding,
      unsettledL2Bridge: cancelledRunBridge(BUDGET),
    })

    await waitFor(
      actor,
      () => actor.getSnapshot().context.hcaBalanceFloor !== undefined,
    )

    expect(actor.getSnapshot().value).toBe('checkingHcaFunding')
    expect(actor.getSnapshot().context.unsettledL2Bridge?.intentId).toBe(9n)
  })

  it("reads the balance plainly after a cancelled run's dead bridge", async () => {
    const reads: (bigint | undefined)[] = []
    const { actor, submitL2Bridge } = startHcaRegistration({
      readHcaUsdcBalance: vi.fn(
        async ({ input }: { input: { atLeast?: bigint } }) => {
          reads.push(input.atLeast)
          return 0n
        },
      ),
      l2Funding,
      unsettledL2Bridge: cancelledRunBridge(BUDGET),
      awaitL2Bridge: vi.fn(async () => 'dead'),
    })

    await waitFor(actor, () => submitL2Bridge.mock.calls.length > 0)

    expect(reads).toEqual([undefined, undefined])
  })

  it("bridges the rest when a cancelled run's bridge does not cover this one", async () => {
    const { actor, submitL2Bridge } = startHcaRegistration({
      balances: [0n, 1_000_000n],
      l2Funding,
      unsettledL2Bridge: cancelledRunBridge(1_000_000n),
    })

    await waitFor(actor, () => submitL2Bridge.mock.calls.length > 0)

    expect(submitL2Bridge.mock.calls[0][0].input.payment.amount).toBe(
      BUDGET - 1_000_000n,
    )
  })

  it('carries what checkout showed the L2 charging into the bridge', async () => {
    const { actor, submitL2Bridge } = startHcaRegistration({
      l2Funding,
      displayedL2Charge: 10_050_000n,
    })

    await waitFor(actor, () => submitL2Bridge.mock.calls.length > 0)

    expect(submitL2Bridge.mock.calls[0][0].input.payment.displayedCharge).toBe(
      10_050_000n,
    )
  })
})

describe('registrationMachine — pure-EOA commitment retry', () => {
  it('regenerates the commitment on retry instead of committing nothing', async () => {
    // A failed generation leaves `commitment` unset. Retrying the commit
    // directly submits `undefined`, which throws a TypeError back into `error`
    // with the same target — every further retry reproduces it, and the user
    // sees the TypeError instead of the RPC error that actually failed.
    const generateCommitment = vi
      .fn()
      .mockRejectedValueOnce(new Error('rpc hiccup on the registrar read'))
      .mockImplementation(async () => EOA_COMMITMENT)

    const { actor, submitCommitment } = startEoaRegistration({
      generateCommitment,
    })

    await waitFor(actor, (s) => s.matches('error'))
    expect(actor.getSnapshot().context.commitment).toBeUndefined()
    expect(actor.getSnapshot().context.retryTarget).toBe('preparingCommitment')

    actor.send({ type: 'RETRY' })
    await waitFor(actor, (s) => s.matches('committingTransaction'))

    expect(generateCommitment).toHaveBeenCalledTimes(2)
    expect(submitCommitment.mock.calls[0][0].input.commitment).toEqual(
      EOA_COMMITMENT,
    )
    // The resolver is already on-chain — the retry must not redeploy it.
    expect(actor.getSnapshot().context.resolverAddress).toBe(EOA_RESOLVER)
  })
})

describe('registrationMachine — pure-EOA resolver reuse', () => {
  it("deploys the wallet's resolver on its first registration", async () => {
    const { actor, deployResolver, generateCommitment } = startEoaRegistration(
      {},
    )

    await waitFor(actor, (s) => s.matches('committingTransaction'))

    expect(deployResolver).toHaveBeenCalledOnce()
    expect(generateCommitment.mock.calls[0][0].input.resolverAddress).toBe(
      EOA_RESOLVER,
    )
  })

  it('reuses the resolver an earlier registration deployed', async () => {
    const { actor, deployResolver, generateCommitment } = startEoaRegistration({
      checkResolverDeployment: vi.fn(async () => ({
        resolverAddress: EOA_RESOLVER,
        deployed: true,
      })),
    })

    await waitFor(actor, (s) => s.matches('committingTransaction'))

    expect(deployResolver).not.toHaveBeenCalled()
    expect(actor.getSnapshot().context.resolverTxId).toBeUndefined()
    expect(generateCommitment.mock.calls[0][0].input.resolverAddress).toBe(
      EOA_RESOLVER,
    )
  })

  it('checks again on retry instead of redeploying a resolver that landed', async () => {
    // The receipt wait failed, but the deploy went through. Its address is
    // fixed, so sending it again would revert.
    const checkResolverDeployment = vi
      .fn()
      .mockResolvedValueOnce({ resolverAddress: EOA_RESOLVER, deployed: false })
      .mockResolvedValue({ resolverAddress: EOA_RESOLVER, deployed: true })
    const { actor, deployResolver } = startEoaRegistration({
      checkResolverDeployment,
      resolveResolverDeployment: vi
        .fn()
        .mockRejectedValue(new Error('receipt timeout')),
    })

    await waitFor(actor, (s) => s.matches('error'))
    expect(actor.getSnapshot().context.retryTarget).toBe('checkingResolver')

    actor.send({ type: 'RETRY' })
    await waitFor(actor, (s) => s.matches('committingTransaction'))

    expect(checkResolverDeployment).toHaveBeenCalledTimes(2)
    expect(deployResolver).toHaveBeenCalledOnce()
    expect(actor.getSnapshot().context.resolverAddress).toBe(EOA_RESOLVER)
  })
})

describe('registrationMachine — pure-EOA ETH address', () => {
  const lands = (txId: string) => vi.fn(async () => txId)

  it('sets it once register lands, on a wallet that sends separate transactions', async () => {
    const { actor, submitRegistration, submitEthAddress } =
      startEoaRegistration({
        shouldSetEthAddress: true,
        submitCommitment: lands('commit-tx'),
        submitRegistration: lands('register-tx'),
      })

    await waitFor(actor, (s) => s.matches('success'))

    expect(submitRegistration.mock.calls[0][0].input.shouldSetEthAddress).toBe(
      false,
    )
    expect(submitEthAddress.mock.calls[0][0].input).toMatchObject({
      name: 'myname.eth',
      owner: WALLET,
      resolverAddress: EOA_RESOLVER,
      id: REGISTRATION_TX_IDS.setEthAddress,
    })
    // The name stays out of every transaction before register.
    expect(submitRegistration.mock.invocationCallOrder[0]).toBeLessThan(
      submitEthAddress.mock.invocationCallOrder[0],
    )
  })

  it('sends it inside the register bundle, on a wallet that bundles', async () => {
    const { actor, submitRegistration, submitEthAddress } =
      startEoaRegistration({
        shouldSetEthAddress: true,
        canBatchAtomically: true,
        submitRegistration: lands('register-tx'),
      })

    await waitFor(actor, (s) => s.matches('success'))

    expect(submitRegistration.mock.calls[0][0].input.shouldSetEthAddress).toBe(
      true,
    )
    expect(submitEthAddress).not.toHaveBeenCalled()
  })

  it('skips it unless the app asks for it', async () => {
    const { actor, submitRegistration, submitEthAddress } =
      startEoaRegistration({
        canBatchAtomically: true,
        submitRegistration: lands('register-tx'),
      })

    await waitFor(actor, (s) => s.matches('success'))

    expect(submitRegistration.mock.calls[0][0].input.shouldSetEthAddress).toBe(
      false,
    )
    expect(submitEthAddress).not.toHaveBeenCalled()
  })

  it('retries only the ETH address when it fails', async () => {
    const submitEthAddress = vi
      .fn()
      .mockRejectedValueOnce(new Error('wallet hiccup'))
      .mockResolvedValue('eth-address-tx')
    const { actor, submitRegistration } = startEoaRegistration({
      shouldSetEthAddress: true,
      submitEthAddress,
      submitCommitment: lands('commit-tx'),
      submitRegistration: lands('register-tx'),
    })

    await waitFor(actor, (s) => s.matches('error'))
    expect(actor.getSnapshot().context.retryTarget).toBe('settingEthAddress')

    actor.send({ type: 'RETRY' })
    await waitFor(actor, (s) => s.matches('success'))

    expect(submitEthAddress).toHaveBeenCalledTimes(2)
    expect(submitRegistration).toHaveBeenCalledOnce()
  })

  it.each([
    ['sets it when the resolver lacks it', false, 1],
    ['skips it when the resolver has it', true, 0],
  ])(
    'after verifying a registration it could not confirm, %s',
    async (_, isSet, sends) => {
      const { actor, readEthAddress, submitEthAddress } = startEoaRegistration({
        shouldSetEthAddress: true,
        submitCommitment: lands('commit-tx'),
        submitRegistration: lands('register-tx'),
        // The commit's receipt arrives; the register's is lost.
        pollTransactionStatus: vi
          .fn()
          .mockResolvedValueOnce(undefined)
          .mockRejectedValueOnce(new Error('receipt lost'))
          .mockResolvedValue(undefined),
        verifyRegistration: vi.fn(async () => ({
          verified: true,
          registeredToOther: false,
        })),
        readEthAddress: vi.fn(async () => isSet),
      })

      await waitFor(actor, (s) => s.matches('success'))

      expect(readEthAddress.mock.calls[0][0].input).toMatchObject({
        name: 'myname.eth',
        owner: WALLET,
        resolverAddress: EOA_RESOLVER,
      })
      expect(submitEthAddress).toHaveBeenCalledTimes(sends)
    },
  )

  it('registers alone, then sets it, once the user declines the upgrade on the register bundle', async () => {
    const upgradeDeclined = new TransactionUserRejectedError(
      {} as TransactionRequest,
      Object.assign(new Error('Upgrade rejected'), { code: 5750 }),
    )
    const { actor, submitRegistration, submitEthAddress } =
      startEoaRegistration({
        shouldSetEthAddress: true,
        canBatchAtomically: true,
        submitRegistration: lands('register-tx'),
        // The setup bundle lands; the register bundle is declined.
        pollTransactionStatus: vi
          .fn()
          .mockResolvedValueOnce(undefined)
          .mockRejectedValueOnce(upgradeDeclined)
          .mockResolvedValue(undefined),
      })

    await waitFor(actor, (s) => s.matches('error'))
    actor.send({ type: 'RETRY' })
    await waitFor(actor, (s) => s.matches('success'))

    expect(
      submitRegistration.mock.calls.map(
        ([{ input }]) => input.shouldSetEthAddress,
      ),
    ).toEqual([true, false])
    expect(submitEthAddress).toHaveBeenCalledOnce()
  })
})

describe('registrationMachine — pure-EOA setup bundle (EIP-5792)', () => {
  it('sends resolver, commit and approval as one bundle, then registers', async () => {
    const {
      actor,
      deployResolver,
      submitCommitment,
      submitEoaSetupBundle,
      submitRegistration,
    } = startEoaRegistration({ canBatchAtomically: true })

    await waitFor(actor, (s) => s.matches('registeringDomain'))

    expect(submitEoaSetupBundle).toHaveBeenCalledOnce()
    expect(submitEoaSetupBundle.mock.calls[0][0].input).toMatchObject({
      commitment: EOA_COMMITMENT,
      resolverOwner: WALLET,
      shouldDeployResolver: true,
    })
    // Nothing goes out one by one.
    expect(deployResolver).not.toHaveBeenCalled()
    expect(submitCommitment).not.toHaveBeenCalled()
    // The commitment names the resolver the bundle deploys.
    expect(submitRegistration.mock.calls[0][0].input.resolverAddress).toBe(
      EOA_RESOLVER,
    )
    expect(actor.getSnapshot().context.tokenPrice).toBe(10n)
  })

  it('leaves a resolver that is already deployed out of the bundle', async () => {
    const { actor, submitEoaSetupBundle } = startEoaRegistration({
      canBatchAtomically: true,
      checkResolverDeployment: vi.fn(async () => ({
        resolverAddress: EOA_RESOLVER,
        deployed: true,
      })),
    })

    await waitFor(actor, (s) => s.matches('registeringDomain'))

    expect(
      submitEoaSetupBundle.mock.calls[0][0].input.shouldDeployResolver,
    ).toBe(false)
  })

  it('re-reads the resolver before resending a failed bundle', async () => {
    const checkResolverDeployment = vi
      .fn()
      .mockResolvedValueOnce({ resolverAddress: EOA_RESOLVER, deployed: false })
      .mockResolvedValue({ resolverAddress: EOA_RESOLVER, deployed: true })
    const submitEoaSetupBundle = vi
      .fn()
      .mockRejectedValueOnce(new Error('wallet hiccup'))
      .mockResolvedValue({ txId: 'setup-bundle-tx', approvedPrice: null })
    const { actor } = startEoaRegistration({
      canBatchAtomically: true,
      checkResolverDeployment,
      submitEoaSetupBundle,
    })

    await waitFor(actor, (s) => s.matches('error'))
    expect(actor.getSnapshot().context.retryTarget).toBe('checkingResolver')

    actor.send({ type: 'RETRY' })
    await waitFor(actor, (s) => s.matches('registeringDomain'))

    expect(checkResolverDeployment).toHaveBeenCalledTimes(2)
    expect(
      submitEoaSetupBundle.mock.calls[1][0].input.shouldDeployResolver,
    ).toBe(false)
  })

  it('waits on a timed-out bundle again instead of resending it', async () => {
    const hasTimedOutBundle = vi
      .spyOn(transactionManager, 'hasTimedOutBundle')
      .mockReturnValue(true)
    const resumeTimedOutBundle = vi
      .spyOn(transactionManager, 'resumeTimedOutBundle')
      .mockReturnValue(true)
    const { actor, generateCommitment, submitEoaSetupBundle } =
      startEoaRegistration({
        canBatchAtomically: true,
        pollTransactionStatus: vi
          .fn()
          .mockRejectedValueOnce(new CallsBundleTimeoutError('0x01', 1))
          .mockResolvedValue(undefined),
        // Still pending, so the commitment isn't on-chain yet.
        validateCommitment: vi.fn(async () => {
          throw new Error('Commitment not found')
        }),
      })

    await waitFor(actor, (s) => s.matches('error'))
    actor.send({ type: 'RETRY' })
    await waitFor(actor, (s) => s.matches('registeringDomain'))

    expect(resumeTimedOutBundle).toHaveBeenCalledWith('setup-bundle-tx')
    expect(submitEoaSetupBundle).toHaveBeenCalledOnce()
    expect(generateCommitment).toHaveBeenCalledOnce()
    hasTimedOutBundle.mockRestore()
    resumeTimedOutBundle.mockRestore()
  })

  it('retries as separate steps once the user declines the account upgrade', async () => {
    const upgradeDeclined = new TransactionUserRejectedError(
      {} as TransactionRequest,
      Object.assign(new Error('Upgrade rejected'), { code: 5750 }),
    )
    const { actor, deployResolver, submitCommitment, submitEoaSetupBundle } =
      startEoaRegistration({
        canBatchAtomically: true,
        pollTransactionStatus: vi.fn().mockRejectedValueOnce(upgradeDeclined),
      })

    await waitFor(actor, (s) => s.matches('error'))
    actor.send({ type: 'RETRY' })
    await waitFor(actor, (s) => s.matches('committingTransaction'))

    expect(submitEoaSetupBundle).toHaveBeenCalledOnce()
    expect(deployResolver).toHaveBeenCalledOnce()
    expect(submitCommitment).toHaveBeenCalledOnce()
  })

  it('keeps the sequential steps when the wallet does not bundle', async () => {
    const { actor, deployResolver, submitEoaSetupBundle } =
      startEoaRegistration({ canBatchAtomically: false })

    await waitFor(actor, (s) => s.matches('committingTransaction'))

    expect(deployResolver).toHaveBeenCalledOnce()
    expect(submitEoaSetupBundle).not.toHaveBeenCalled()
  })

  it('never bundles for an HCA signer', () => {
    const actor = createActor(registrationMachine, {
      input: { chainId: sepolia.id },
    })
    actor.start()
    actor.send({
      type: 'START_REGISTRATION',
      name: 'myname.eth',
      duration: 31_536_000n,
      token: 'USDC',
      price: 5_000_000n,
      signer: { type: 'rhinestone' } as unknown as Signer,
      accountAddress: HCA,
      ownerAddress: WALLET,
      publicClient: { chain: sepolia } as unknown as PublicClient,
      canBatchAtomically: true,
    })

    expect(actor.getSnapshot().matches('computingHcaBudget')).toBe(true)
    actor.stop()
  })
})

describe('registrationMachine — losing a same-name race', () => {
  // Two people register the same name at once: both commits land, then the
  // loser's reveal reverts because the winner already owns the label. Retrying
  // can never succeed, so the flow has to stop instead of resubmitting — and
  // above all must not start over with a fresh (paid-for) commitment.

  const raceLostRun = () =>
    startEoaRegistration({
      submitCommitment: vi.fn(async () => 'commit-tx'),
      submitRegistration: vi
        .fn()
        .mockRejectedValue(new Error('execution reverted: name not available')),
      verifyRegistration: vi.fn(async () => ({
        verified: false,
        registeredToOther: true,
      })),
    })

  it('ends the flow when the name is already owned by another address', async () => {
    const { actor, verifyRegistration } = raceLostRun()

    await waitFor(actor, (s) => s.matches('error'))

    // The failure is decided by the chain, not by the revert string.
    expect(verifyRegistration).toHaveBeenCalledOnce()
    const { context } = actor.getSnapshot()
    expect(context.nameUnavailable).toBe(true)
    expect(context.retryTarget).toBeUndefined()
    expect(context.error?.message).toMatch(/registered by another address/i)
  })

  it('refuses RETRY instead of re-committing for a name it cannot win', async () => {
    const { actor, submitCommitment, submitRegistration } = raceLostRun()

    await waitFor(actor, (s) => s.matches('error'))
    const commitsBefore = submitCommitment.mock.calls.length
    const registersBefore = submitRegistration.mock.calls.length

    actor.send({ type: 'RETRY' })
    actor.send({ type: 'RETRY' })

    // Without the guard the catch-all RETRY branch restarts at
    // `checkingResolver`, paying for a fresh commitment on every press.
    expect(actor.getSnapshot().matches('error')).toBe(true)
    expect(submitCommitment.mock.calls.length).toBe(commitsBefore)
    expect(submitRegistration.mock.calls.length).toBe(registersBefore)
  })

  it('still offers a retry when the name is simply not registered yet', async () => {
    // A declined wallet prompt looks the same to the machine until it reads
    // the chain: nobody owns the label, so the user can try again.
    const { actor } = startEoaRegistration({
      submitCommitment: vi.fn(async () => 'commit-tx'),
      submitRegistration: vi
        .fn()
        .mockRejectedValue(new Error('User rejected the request')),
      verifyRegistration: vi.fn(async () => ({
        verified: false,
        registeredToOther: false,
        isUnregistered: true,
        reason: 'label is not REGISTERED (status 0)',
      })),
    })

    await waitFor(actor, (s) => s.matches('error'))

    const { context } = actor.getSnapshot()
    expect(context.nameUnavailable).toBeUndefined()
    expect(context.retryTarget).toBe('registeringDomain')
    // Nothing reached the chain, so the check's "not registered" says nothing:
    // the user sees why the reveal failed, not the registry read.
    expect(context.error?.message).toBe('User rejected the request')
    expect(context.revealSubmitFailed).toBeUndefined()
  })

  it('reads the chain once after a rejected reveal instead of grace-polling', async () => {
    const { actor, verifyRegistration } = startEoaRegistration({
      submitCommitment: vi.fn(async () => 'commit-tx'),
      submitRegistration: vi
        .fn()
        .mockRejectedValue(new Error('User rejected the request')),
      verifyRegistration: vi.fn(async () => ({
        verified: false,
        registeredToOther: false,
      })),
    })

    await waitFor(actor, (s) => s.matches('error'))

    // The grace window waits for a transaction to land; a rejected reveal
    // sent none, so waiting would only hold the error screen back for 30s.
    expect(verifyRegistration.mock.calls[0][0].input.graceWindowMs).toBe(0)
  })

  it('succeeds when the failed reveal actually landed on-chain', async () => {
    const { actor } = startEoaRegistration({
      submitCommitment: vi.fn(async () => 'commit-tx'),
      submitRegistration: vi.fn().mockRejectedValue(new Error('rpc timeout')),
      verifyRegistration: vi.fn(async () => ({
        verified: true,
        registeredToOther: false,
      })),
    })

    await waitFor(actor, (s) => s.matches('success'))
    expect(actor.getSnapshot().context.error).toBeUndefined()
  })
})

describe('registrationMachine — session-enable proof', () => {
  // The proof is attached to every leg: the stateless validator rejects any
  // session signature without it (`InvalidSessionData()`, surfaced by the
  // router as `UnclassifiedRevert`).

  it('attaches the enable proof whenever it funds', async () => {
    const { actor, submitFundingAndCommit } = startHcaRegistration({
      balances: [BUDGET - 1n],
    })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    const input = submitFundingAndCommit.mock.calls[0][0].input
    expect(input.permit).toEqual(permit)
    // The proof is reusable, so re-presenting it costs no wallet prompt.
    expect(input.sessionEnable).toEqual(SESSION_ENABLE)
  })

  it('still attaches the enable proof when the HCA needs no funding', async () => {
    // Regression: the proof used to be gated on "we are funding", so a commit
    // covered by leftover balance went out without it and was rejected.
    const { actor, submitFundingAndCommit } = startHcaRegistration({
      balances: [BUDGET],
    })

    await waitFor(actor, (s) => s.matches('submittingSetupBundle'))

    const input = submitFundingAndCommit.mock.calls[0][0].input
    expect(input.permit).toBeUndefined()
    expect(input.sessionEnable).toEqual(SESSION_ENABLE)
  })
})

describe('registrationMachine — failed commit send', () => {
  const sendFailed = new TransactionSubmissionError(
    {} as TransactionRequest,
    new Error('Internal JSON-RPC error.'),
  )

  const startEoaRegistration = (overrides: {
    referrer?: `0x${string}`
    generateCommitment?: ReturnType<typeof vi.fn>
    submitCommitment?: ReturnType<typeof vi.fn>
    validateCommitment?: ReturnType<typeof vi.fn>
  }) => {
    const actor = createActor(
      registrationMachine.provide({
        actors: {
          checkResolverDeployment: fromPromise(async () => ({
            resolverAddress: HCA,
            deployed: false,
          })) as never,
          deployResolver: fromPromise(async () => ({
            txId: 'deploy',
            salt: 1n,
          })) as never,
          resolveResolverDeployment: fromPromise(async () => ({
            resolverAddress: HCA,
          })) as never,
          generateCommitment: fromPromise(
            overrides.generateCommitment ?? (async () => ({})),
          ) as never,
          submitCommitment: fromPromise(
            overrides.submitCommitment ?? (async () => 'commit'),
          ) as never,
          pollTransactionStatus: fromPromise(async () => {
            throw sendFailed
          }) as never,
          validateCommitment: fromPromise(
            overrides.validateCommitment ?? (() => new Promise(() => {})),
          ) as never,
        },
      }),
      { input: { chainId: sepolia.id } },
    )
    actor.start()
    actor.send({
      type: 'START_REGISTRATION',
      name: 'myname.eth',
      duration: 31_536_000n,
      token: 'USDC',
      price: 5_000_000n,
      signer: { type: 'eoa' } as unknown as Signer,
      accountAddress: WALLET,
      publicClient: { chain: sepolia } as unknown as PublicClient,
    })
    return actor
  }

  it('fails an EOA commit the wallet could not send straight away', async () => {
    const validateCommitment = vi.fn(() => new Promise(() => {}))
    const actor = startEoaRegistration({ validateCommitment })

    await waitFor(actor, (s) => s.matches('error'))

    expect(validateCommitment).not.toHaveBeenCalled()
    expect(actor.getSnapshot().context.retryTarget).toBe('preparingCommitment')
  })

  it('retries with a fresh commitment, since the failed one may have landed', async () => {
    const generateCommitment = vi
      .fn()
      .mockResolvedValueOnce({ commitment: '0x01' })
      .mockResolvedValueOnce({ commitment: '0x02' })
    const submitCommitment = vi.fn(async () => 'commit')
    const actor = startEoaRegistration({ generateCommitment, submitCommitment })

    await waitFor(actor, (s) => s.matches('error'))
    actor.send({ type: 'RETRY' })
    await waitFor(actor, () => submitCommitment.mock.calls.length === 2)

    expect(
      submitCommitment.mock.calls.map(([{ input }]) => input.commitment),
    ).toEqual([{ commitment: '0x01' }, { commitment: '0x02' }])
  })

  it('still verifies an HCA commit on-chain, which can land after a failure', async () => {
    const { actor } = startHcaRegistration({
      balances: [BUDGET],
      submitFundingAndCommit: vi.fn(async () => ({
        resolverAddress: HCA,
        commitment: {},
        txId: 'commit',
      })),
      pollTransactionStatus: vi.fn(async () => {
        throw sendFailed
      }),
      validateCommitment: vi.fn(() => new Promise(() => {})),
    })

    await waitFor(actor, (s) => s.matches('validatingCommitment'))
  })
})

/**
 * Drive the machine to `verifyingRegistration` with a stubbed verifier, so the
 * assertions are about what the machine does with the verdict.
 */
const startVerifyingRegistration = (options: {
  signerType: 'eoa' | 'rhinestone'
  verifyRegistration: ReturnType<typeof vi.fn>
}) => {
  const actor = createActor(
    registrationMachine.provide({
      actors: {
        verifyRegistration: fromPromise(options.verifyRegistration) as never,
        validateCommitment: fromPromise(() => new Promise(() => {})) as never,
      },
    }),
    { input: { chainId: sepolia.id } },
  )

  actor.start()
  actor.send({
    type: 'RESUME',
    stage: 'waitingForRhinestoneBundle',
    context: {
      chainId: sepolia.id,
      name: 'myname.eth',
      duration: 31_536_000n,
      selectedToken: 'USDC',
      tokenPrice: 5_000_000n,
      signerType: options.signerType,
      accountAddress: HCA,
      ownerAddress: WALLET,
      resolverAddress: RESOLVER,
      commitment: { commitment: COMMITMENT, secret: SECRET },
      registrationTxId: 'tx-reg-register',
    },
    deps: {
      signer: { type: options.signerType } as unknown as Signer,
      publicClient: { chain: sepolia } as unknown as PublicClient,
    },
  })

  return actor
}

describe('registrationMachine — RESUME', () => {
  it.each([0n, 5_000_000n])(
    'keeps a validated EOA commitment without a transaction ID after checking allowance %s',
    async (allowance) => {
      const checkResolverDeployment = vi.fn(() => new Promise(() => {}))
      const actor = createActor(
        registrationMachine.provide({
          actors: {
            validateCommitment: fromPromise(async () => ({
              registerReadyTimestamp: Date.now() + 60_000,
            })) as never,
            readPaymentAuthorization: fromPromise(async () => ({
              allowance,
              livePrice: 5_000_000n,
            })) as never,
            submitApproval: fromPromise(async () => 'tx-approve') as never,
            pollTransactionStatus: fromPromise(async () => undefined) as never,
            waitAfterCommitment: fromPromise(
              () => new Promise(() => {}),
            ) as never,
            checkResolverDeployment: fromPromise(
              checkResolverDeployment,
            ) as never,
          },
        }),
        { input: { chainId: sepolia.id } },
      )
      actor.start()
      actor.send({
        type: 'RESUME',
        stage: 'commitmentCooldown',
        context: {
          chainId: sepolia.id,
          name: 'myname.eth',
          duration: 31_536_000n,
          selectedToken: 'USDC',
          tokenPrice: 5_000_000n,
          signerType: 'eoa',
          accountAddress: WALLET,
          ownerAddress: WALLET,
          resolverAddress: RESOLVER,
          commitment: { commitment: COMMITMENT, secret: SECRET },
        },
        deps: {
          approveBeforeCommit: true,
          signer: { type: 'eoa' } as unknown as Signer,
          publicClient: { chain: sepolia } as unknown as PublicClient,
        },
      })

      expect(actor.getSnapshot().context.referrer).toBe(`0x${'0'.repeat(64)}`)
      await waitFor(
        actor,
        (state) =>
          state.matches('commitmentCooldown') ||
          state.matches('checkingResolver'),
      )
      expect(actor.getSnapshot().matches('commitmentCooldown')).toBe(true)
      expect(actor.getSnapshot().context.commitment).toEqual({
        commitment: COMMITMENT,
        secret: SECRET,
      })
      expect(checkResolverDeployment).not.toHaveBeenCalled()
      actor.stop()
    },
  )

  it('pays a resumed run in the token it started with', async () => {
    const SHOWN = '0x240b0316Df57887DBBE58b586508b19e633a14aa' as Address
    const readPaymentAuthorization = vi.fn(async () => ({
      allowance: 0n,
      livePrice: 5_000_000n,
    }))
    const submitApproval = vi.fn(() => new Promise(() => {}))
    const actor = createActor(
      registrationMachine.provide({
        actors: {
          validateCommitment: fromPromise(async () => ({
            registerReadyTimestamp: Date.now() + 60_000,
          })) as never,
          readPaymentAuthorization: fromPromise(
            readPaymentAuthorization,
          ) as never,
          submitApproval: fromPromise(submitApproval) as never,
          waitAfterCommitment: fromPromise(
            () => new Promise(() => {}),
          ) as never,
        },
      }),
      { input: { chainId: sepolia.id } },
    )
    actor.start()
    actor.send({
      type: 'RESUME',
      stage: 'commitmentCooldown',
      context: {
        chainId: sepolia.id,
        name: 'myname.eth',
        duration: 31_536_000n,
        selectedToken: 'USDC',
        paymentTokenAddress: SHOWN,
        tokenPrice: 5_000_000n,
        signerType: 'eoa',
        accountAddress: WALLET,
        ownerAddress: WALLET,
        resolverAddress: RESOLVER,
        commitment: { commitment: COMMITMENT, secret: SECRET },
      },
      deps: {
        approveBeforeCommit: true,
        // The payment actors are stubbed, so neither stand-in is called.
        signer: { type: 'eoa' } as unknown as Signer,
        publicClient: { chain: sepolia } as unknown as PublicClient,
      },
    })

    await vi.waitFor(() => expect(submitApproval).toHaveBeenCalled())
    expect(readPaymentAuthorization.mock.calls[0]?.[0]).toMatchObject({
      input: { paymentTokenAddress: SHOWN },
    })
    expect(submitApproval.mock.calls[0]?.[0]).toMatchObject({
      input: { paymentTokenAddress: SHOWN },
    })
    actor.stop()
  })

  it('routes a stored commitment straight to on-chain validation', async () => {
    const validateCommitment = vi.fn(() => new Promise(() => {}))
    const submitFundingAndCommit = vi.fn(() => new Promise(() => {}))
    const actor = createActor(
      registrationMachine.provide({
        actors: {
          validateCommitment: fromPromise(validateCommitment) as never,
          submitFundingAndCommit: fromPromise(submitFundingAndCommit) as never,
        },
      }),
      { input: { chainId: sepolia.id } },
    )

    actor.start()
    actor.send({
      type: 'RESUME',
      stage: 'commitmentCooldown',
      context: {
        chainId: sepolia.id,
        name: 'myname.eth',
        duration: 31_536_000n,
        selectedToken: 'USDC',
        tokenPrice: 5_000_000n,
        signerType: 'rhinestone',
        accountAddress: HCA,
        ownerAddress: WALLET,
        resolverAddress: RESOLVER,
        commitment: { commitment: COMMITMENT, secret: SECRET },
        commitmentTxId: 'tx-reg-commit',
        registerReadyTimestamp: 1_800_000_000_000,
      },
      deps: {
        signer: { type: 'rhinestone' } as unknown as Signer,
        publicClient: { chain: sepolia } as unknown as PublicClient,
        hcaSessionEnable: SESSION_ENABLE,
      },
    })

    await waitFor(actor, (s) => s.matches('validatingCommitment'))

    // The whole point: no second commit for a commitment already on-chain.
    expect(submitFundingAndCommit).not.toHaveBeenCalled()

    // The secret and the resolver are unguessable and unrecoverable — a resume
    // that loses either has to restart and re-pay.
    const context = actor.getSnapshot().context
    expect(context.commitment).toEqual({
      commitment: COMMITMENT,
      secret: SECRET,
    })
    expect(context.resolverAddress).toBe(RESOLVER)
    expect(context.registerReadyTimestamp).toBe(1_800_000_000_000)

    // Runtime deps come from the event, never from storage.
    expect(context.signer?.type).toBe('rhinestone')
    expect(context.hcaSessionEnable).toEqual(SESSION_ENABLE)

    // A permit past its 1h deadline is worse than no permit: the states that
    // consume it treat "present" as "valid".
    expect(context.permit).toBeUndefined()
    expect(context.hcaBudget).toBeUndefined()
    actor.stop()
  })

  it('waits for a stored L2 bridge instead of paying again', async () => {
    const submitL2Bridge = vi.fn(async () => 'tx-reg-l2-bridge')
    const awaitL2Bridge = vi.fn(() => new Promise(() => {}))
    const actor = createActor(
      registrationMachine.provide({
        actors: {
          estimateHcaBudget: fromPromise(async () => ({
            total: BUDGET,
            commitCost: 4_000_000n,
            registerCost: 6_000_000n,
            registrationPrice: 5_000_000n,
            expectedMaximum: 30_000_000n,
            source: 'quote' as const,
          })) as never,
          // The bridge has not landed yet.
          readHcaUsdcBalance: fromPromise(async () => 0n) as never,
          submitL2Bridge: fromPromise(submitL2Bridge) as never,
          awaitL2Bridge: fromPromise(awaitL2Bridge) as never,
        },
      }),
      { input: { chainId: sepolia.id } },
    )

    actor.start()
    actor.send({
      type: 'RESUME',
      stage: 'waitingForL2Bridge',
      context: {
        chainId: sepolia.id,
        name: 'myname.eth',
        duration: 31_536_000n,
        selectedToken: 'USDC',
        tokenPrice: 5_000_000n,
        signerType: 'rhinestone',
        accountAddress: HCA,
        ownerAddress: WALLET,
        l2FundingChainId: 84532,
        unsettledL2Bridge: {
          intentId: 9n,
          claimableUntil: 0,
          fundsHcaTo: BUDGET,
        },
      },
      deps: {
        signer: { type: 'rhinestone' } as unknown as Signer,
        publicClient: { chain: sepolia } as unknown as PublicClient,
        hcaSessionEnable: SESSION_ENABLE,
        l2Funding: { chain: { id: 84532 } } as unknown as L2FundingSource,
      },
    })

    await waitFor(actor, (s) => s.matches('awaitingL2Bridge'))

    expect(awaitL2Bridge).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ intentId: 9n }),
      }),
    )
    expect(submitL2Bridge).not.toHaveBeenCalled()
    actor.stop()
  })

  it('waits out the commitment age in the cooldown, where it shows', async () => {
    // Stored before `fetchingCommitmentAge` ran, so the record has no ready
    // time. Validation supplies it; the cooldown, which the apps render as a
    // countdown, does the waiting.
    const readyAt = Date.now() + 42_000
    const waitAfterCommitment = vi.fn(
      (_args: { input: { targetMs: number } }) => new Promise(() => {}),
    )
    const actor = createActor(
      registrationMachine.provide({
        actors: {
          validateCommitment: fromPromise(async () => ({
            registerReadyTimestamp: readyAt,
          })) as never,
          waitAfterCommitment: fromPromise(waitAfterCommitment) as never,
        },
      }),
      { input: { chainId: sepolia.id } },
    )

    actor.start()
    actor.send({
      type: 'RESUME',
      stage: 'waitingForCommitment',
      context: {
        chainId: sepolia.id,
        name: 'myname.eth',
        duration: 31_536_000n,
        selectedToken: 'USDC',
        tokenPrice: 5_000_000n,
        signerType: 'rhinestone',
        accountAddress: HCA,
        ownerAddress: WALLET,
        resolverAddress: RESOLVER,
        commitment: { commitment: COMMITMENT, secret: SECRET },
        commitmentTxId: 'tx-reg-commit',
      },
      deps: {
        signer: { type: 'rhinestone' } as unknown as Signer,
        publicClient: { chain: sepolia } as unknown as PublicClient,
        hcaSessionEnable: SESSION_ENABLE,
      },
    })

    await waitFor(actor, (s) => s.matches('commitmentCooldown'))

    expect(actor.getSnapshot().context.registerReadyTimestamp).toBe(readyAt)
    expect(waitAfterCommitment).toHaveBeenCalledWith(
      expect.objectContaining({ input: { targetMs: readyAt } }),
    )
    actor.stop()
  })

  it('restarts a pre-commit run from setup', async () => {
    const estimateHcaBudget = vi.fn(() => new Promise(() => {}))
    const actor = createActor(
      registrationMachine.provide({
        actors: {
          estimateHcaBudget: fromPromise(estimateHcaBudget) as never,
        },
      }),
      { input: { chainId: sepolia.id } },
    )

    actor.start()
    actor.send({
      type: 'RESUME',
      stage: 'signingFundingPermit',
      context: {
        chainId: sepolia.id,
        name: 'myname.eth',
        duration: 31_536_000n,
        selectedToken: 'USDC',
        tokenPrice: 5_000_000n,
        signerType: 'rhinestone',
        accountAddress: HCA,
        ownerAddress: WALLET,
      },
      deps: {
        signer: { type: 'rhinestone' } as unknown as Signer,
        publicClient: { chain: sepolia } as unknown as PublicClient,
      },
    })

    // Never back into `signingFundingPermit`: it re-prompts the wallet for a
    // permit whose predecessor may already be inside an in-flight bundle.
    await waitFor(actor, (s) => s.matches('computingHcaBudget'))
    expect(actor.getSnapshot().value).toBe('computingHcaBudget')
    actor.stop()
  })

  it('is ignored outside idle, so a live run cannot be rewound', async () => {
    const { actor } = startHcaRegistration({
      balances: [0n],
      // Park here so the assertion is about RESUME, not about how far the
      // funding path happened to run.
      signFundingPermit: vi.fn(() => new Promise(() => {})),
    })
    await waitFor(actor, (s) => s.matches('signingFundingPermit'))

    actor.send({
      type: 'RESUME',
      stage: 'commitmentCooldown',
      context: {
        chainId: sepolia.id,
        name: 'other.eth',
        duration: 31_536_000n,
        selectedToken: 'USDC',
        tokenPrice: 5_000_000n,
        signerType: 'rhinestone',
        commitment: { commitment: COMMITMENT, secret: SECRET },
      },
      deps: {
        signer: { type: 'rhinestone' } as unknown as Signer,
        publicClient: { chain: sepolia } as unknown as PublicClient,
      },
    })

    expect(actor.getSnapshot().value).toBe('signingFundingPermit')
    expect(actor.getSnapshot().context.name).toBe('myname.eth')
    actor.stop()
  })

  it('threads the persisted intent id and status fetcher into verification', async () => {
    const verifyRegistration = vi.fn(() => new Promise(() => {}))
    const fetchIntentStatus = vi.fn(async () => 'PENDING')
    const actor = createActor(
      registrationMachine.provide({
        actors: {
          verifyRegistration: fromPromise(verifyRegistration) as never,
        },
      }),
      { input: { chainId: sepolia.id } },
    )

    actor.start()
    actor.send({
      type: 'RESUME',
      stage: 'waitingForRhinestoneBundle',
      context: {
        chainId: sepolia.id,
        name: 'myname.eth',
        duration: 31_536_000n,
        selectedToken: 'USDC',
        tokenPrice: 5_000_000n,
        signerType: 'rhinestone',
        accountAddress: HCA,
        ownerAddress: WALLET,
        resolverAddress: RESOLVER,
        commitment: { commitment: COMMITMENT, secret: SECRET },
        registrationTxId: 'tx-reg-register',
        registrationIntentId: 42n,
      },
      deps: {
        signer: { type: 'rhinestone' } as unknown as Signer,
        publicClient: { chain: sepolia } as unknown as PublicClient,
        fetchIntentStatus,
      },
    })

    await waitFor(actor, (s) => s.matches('verifyingRegistration'))

    // The whole point of persisting the id: verification can ask the
    // orchestrator about THIS intent instead of blind-polling the registry.
    expect(verifyRegistration).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          intentId: 42n,
          fetchIntentStatus,
        }),
      }),
    )
    actor.stop()
  })
})

describe('registrationMachine — retry after a resumed commit check fails', () => {
  const QUOTE = {
    total: BUDGET,
    commitCost: 4_000_000n,
    registerCost: 6_000_000n,
    registrationPrice: 5_000_000n,
    expectedMaximum: 30_000_000n,
    source: 'quote' as const,
  }

  /** Resumes a smart-account run in the cooldown whose `commitmentAt` read then fails. */
  const resumeIntoFailedCommitCheck = (overrides: {
    readonly readHcaUsdcBalance?: ReturnType<typeof vi.fn>
    readonly estimateHcaBudget?: ReturnType<typeof vi.fn>
    readonly signFundingPermit?: ReturnType<typeof vi.fn>
    readonly submitFundingAndCommit?: ReturnType<typeof vi.fn>
    readonly l2Funding?: L2FundingSource
    readonly ethFunding?: EthFunding
    readonly unsettledL2Bridge?: UnsettledL2Bridge
    readonly awaitL2Bridge?: ReturnType<typeof vi.fn>
  }) => {
    const awaitL2Bridge = overrides.awaitL2Bridge ?? vi.fn(async () => 'landed')
    const validateCommitment = vi.fn(async () => {
      throw new Error('Commitment timestamp not recorded')
    })
    const estimateHcaBudget =
      overrides.estimateHcaBudget ?? vi.fn(async () => QUOTE)
    const readHcaUsdcBalance =
      overrides.readHcaUsdcBalance ?? vi.fn(async () => 0n)
    const signFundingPermit =
      overrides.signFundingPermit ?? vi.fn(async () => permit)
    const submitFundingAndCommit =
      overrides.submitFundingAndCommit ?? vi.fn(() => new Promise(() => {}))
    const submitL2Bridge = vi.fn(() => new Promise(() => {}))
    const swapEthForUsdc = vi.fn(async () => 1_000_000n)
    const actor = createActor(
      registrationMachine.provide({
        actors: {
          validateCommitment: fromPromise(validateCommitment) as never,
          estimateHcaBudget: fromPromise(estimateHcaBudget) as never,
          readHcaUsdcBalance: fromPromise(readHcaUsdcBalance) as never,
          signFundingPermit: fromPromise(signFundingPermit) as never,
          submitFundingAndCommit: fromPromise(submitFundingAndCommit) as never,
          submitL2Bridge: fromPromise(submitL2Bridge) as never,
          awaitL2Bridge: fromPromise(awaitL2Bridge) as never,
          swapEthForUsdc: fromPromise(swapEthForUsdc) as never,
          pollTransactionStatus: fromPromise(
            () => new Promise(() => {}),
          ) as never,
        },
      }),
      { input: { chainId: sepolia.id } },
    )
    actor.start()
    actor.send({
      type: 'RESUME',
      stage: 'commitmentCooldown',
      context: {
        chainId: sepolia.id,
        name: 'myname.eth',
        duration: 31_536_000n,
        selectedToken: 'USDC',
        tokenPrice: 5_000_000n,
        signerType: 'rhinestone',
        accountAddress: HCA,
        ownerAddress: WALLET,
        resolverAddress: RESOLVER,
        commitment: { commitment: COMMITMENT, secret: SECRET },
        commitmentTxId: 'tx-old-commit',
        ...(overrides.l2Funding ? { l2FundingChainId: 84532 } : {}),
        ...(overrides.ethFunding ? { ethFunding: overrides.ethFunding } : {}),
        ...(overrides.unsettledL2Bridge
          ? { unsettledL2Bridge: overrides.unsettledL2Bridge }
          : {}),
      },
      deps: {
        signer: { type: 'rhinestone' } as Signer,
        publicClient: { chain: sepolia } as PublicClient,
        hcaSessionEnable: SESSION_ENABLE,
        l2Funding: overrides.l2Funding,
      },
    })
    return {
      actor,
      estimateHcaBudget,
      readHcaUsdcBalance,
      signFundingPermit,
      submitFundingAndCommit,
      submitL2Bridge,
      awaitL2Bridge,
      swapEthForUsdc,
    }
  }

  const failThenRetry = async (
    run: ReturnType<typeof resumeIntoFailedCommitCheck>,
  ) => {
    await waitFor(run.actor, (s) => s.matches('error'))
    const { context } = run.actor.getSnapshot()
    expect(context.retryTarget).toBe('submittingSetupBundle')
    expect(context.hcaBudget).toBeUndefined()
    run.actor.send({ type: 'RETRY' })
  }

  it.each([0n, 5_000_000n])(
    're-quotes the budget, re-reads balance %s and signs for the shortfall',
    async (balance) => {
      const run = resumeIntoFailedCommitCheck({
        readHcaUsdcBalance: vi.fn(async () => balance),
      })
      await failThenRetry(run)

      await waitFor(run.actor, (s) => s.matches('submittingSetupBundle'))

      expect(run.actor.getSnapshot().context.hcaBudget).toBe(BUDGET)
      expect(run.estimateHcaBudget).toHaveBeenCalledTimes(1)
      expect(run.estimateHcaBudget.mock.invocationCallOrder[0]).toBeLessThan(
        run.readHcaUsdcBalance.mock.invocationCallOrder[0] ?? 0,
      )
      expect(run.signFundingPermit.mock.calls[0][0].input.value).toBe(
        BUDGET - balance,
      )
      expect(run.submitFundingAndCommit.mock.calls[0][0].input.permit).toBe(
        permit,
      )
      run.actor.stop()
    },
  )

  it('settles an unsettled L2 bridge when the balance read fails on retry', async () => {
    const run = resumeIntoFailedCommitCheck({
      readHcaUsdcBalance: vi.fn(async () => {
        throw new Error('rpc down')
      }),
      l2Funding: { chain: { id: 84532 } } as L2FundingSource,
      unsettledL2Bridge: {
        intentId: 9n,
        claimableUntil: 0,
        fundsHcaTo: BUDGET,
      },
    })
    await failThenRetry(run)

    await waitFor(run.actor, (s) => s.matches('submittingSetupBundle'))

    expect(run.awaitL2Bridge.mock.calls[0][0].input.intentId).toBe(9n)
    expect(run.submitL2Bridge).not.toHaveBeenCalled()
    expect(run.signFundingPermit).not.toHaveBeenCalled()
    expect(run.actor.getSnapshot().context.unsettledL2Bridge).toBeUndefined()
    run.actor.stop()
  })

  it.each([BUDGET, BUDGET + 1n])(
    'skips the permit when the re-read balance %s covers the re-quoted budget',
    async (balance) => {
      const run = resumeIntoFailedCommitCheck({
        readHcaUsdcBalance: vi.fn(async () => balance),
      })
      await failThenRetry(run)

      await waitFor(run.actor, (s) => s.matches('submittingSetupBundle'))

      expect(run.estimateHcaBudget).toHaveBeenCalledTimes(1)
      expect(run.signFundingPermit).not.toHaveBeenCalled()
      expect(
        run.submitFundingAndCommit.mock.calls[0][0].input.permit,
      ).toBeUndefined()
      run.actor.stop()
    },
  )

  it('bridges the shortfall against the re-quoted budget when paid from an L2', async () => {
    const balance = 5_000_000n
    const run = resumeIntoFailedCommitCheck({
      readHcaUsdcBalance: vi.fn(async () => balance),
      l2Funding: { chain: { id: 84532 } } as L2FundingSource,
    })
    await failThenRetry(run)

    await waitFor(run.actor, (s) => s.matches('bridgingFromL2'))

    expect(run.estimateHcaBudget).toHaveBeenCalledTimes(1)
    expect(run.submitL2Bridge.mock.calls[0][0].input.payment.amount).toBe(
      BUDGET - balance,
    )
    expect(run.signFundingPermit).not.toHaveBeenCalled()
    run.actor.stop()
  })

  it('swaps ETH for the shortfall against the re-quoted budget when paid with ETH', async () => {
    const balance = 5_000_000n
    const run = resumeIntoFailedCommitCheck({
      readHcaUsdcBalance: vi.fn(async () => balance),
      ethFunding: { displayedCharge: 10n ** 16n },
    })
    await failThenRetry(run)

    await waitFor(run.actor, (s) => s.matches('submittingSetupBundle'))

    expect(run.swapEthForUsdc.mock.calls[0][0].input.permitValue).toBe(
      BUDGET - balance,
    )
    expect(run.signFundingPermit.mock.calls[0][0].input.value).toBe(
      BUDGET - balance,
    )
    run.actor.stop()
  })

  const reloadRecord = (
    run: ReturnType<typeof resumeIntoFailedCommitCheck>,
  ) => {
    const snapshot = run.actor.getSnapshot()
    return buildRegistrationRecord(
      String(snapshot.value),
      snapshot.context,
      Date.now(),
    )
  }

  it.each([
    [
      'it quotes the budget',
      'computingHcaBudget',
      { estimateHcaBudget: vi.fn(() => new Promise(() => {})) },
    ],
    [
      'it awaits the permit',
      'signingFundingPermit',
      { signFundingPermit: vi.fn(() => new Promise(() => {})) },
    ],
    ['it sends the new commit', 'submittingSetupBundle', {}],
    [
      'the new commit fails',
      'error',
      {
        submitFundingAndCommit: vi.fn(async () => {
          throw new Error('send failed')
        }),
      },
    ],
  ] as const)(
    'keeps the confirmed commitment resumable when %s',
    async (_step, state, overrides) => {
      const run = resumeIntoFailedCommitCheck(overrides)
      await failThenRetry(run)

      await waitFor(run.actor, (s) => s.matches(state))

      const record = reloadRecord(run)
      expect(record.context.commitment).toEqual({
        commitment: COMMITMENT,
        secret: SECRET,
      })
      expect(record.context.resolverAddress).toBe(RESOLVER)
      expect(getResumeTarget(record)).toBe('validatingCommitment')
      run.actor.stop()
    },
  )

  // The Manager reads a commit transaction id as "this run's commit is sent".
  it('drops the old commit transaction id until the new commit is sent', async () => {
    const run = resumeIntoFailedCommitCheck({})
    await failThenRetry(run)

    await waitFor(run.actor, (s) => s.matches('submittingSetupBundle'))

    expect(reloadRecord(run).context.commitmentTxId).toBeUndefined()
    run.actor.stop()
  })

  it('drops a commitment whose send was declined, so a reload restarts', async () => {
    const declined = new TransactionUserRejectedError({} as TransactionRequest)
    const { actor } = startHcaRegistration({
      submitFundingAndCommit: vi.fn(async () => ({
        commitment: { commitment: COMMITMENT, secret: SECRET },
        txId: 'tx-reg-commit',
        resolverAddress: RESOLVER,
      })),
      pollTransactionStatus: vi.fn(async () => {
        throw declined
      }),
      signFundingPermit: vi
        .fn()
        .mockResolvedValueOnce(permit)
        .mockImplementation(() => new Promise(() => {})),
    })
    const record = () => {
      const snapshot = actor.getSnapshot()
      return buildRegistrationRecord(
        String(snapshot.value),
        snapshot.context,
        Date.now(),
      )
    }

    await waitFor(actor, (s) => s.matches('error'))
    expect(actor.getSnapshot().context.retryTarget).toBe(
      'submittingSetupBundle',
    )
    expect(getResumeTarget(record())).toBe('settingUpRegistration')

    actor.send({ type: 'RETRY' })
    await waitFor(actor, (s) => s.matches('signingFundingPermit'))

    expect(record().context.commitment).toBeUndefined()
    expect(getResumeTarget(record())).toBe('settingUpRegistration')
    actor.stop()
  })

  it('replaces the old commitment once the new commit is sent', async () => {
    const replacement = {
      commitment: `0x${'ef'.repeat(32)}`,
      secret: `0x${'12'.repeat(32)}`,
    } as const
    const run = resumeIntoFailedCommitCheck({
      submitFundingAndCommit: vi.fn(async () => ({
        commitment: replacement,
        txId: 'tx-reg-commit',
        resolverAddress: RESOLVER,
      })),
    })
    await failThenRetry(run)

    await waitFor(run.actor, (s) => s.matches('waitingForCommitment'))

    expect(reloadRecord(run).context.commitment).toEqual(replacement)
    run.actor.stop()
  })

  it('stops in error with Retry when the balance read fails, then re-reads', async () => {
    const balance = 5_000_000n
    const run = resumeIntoFailedCommitCheck({
      readHcaUsdcBalance: vi
        .fn()
        .mockRejectedValueOnce(new Error('503'))
        .mockResolvedValue(balance),
    })
    await failThenRetry(run)

    await waitFor(run.actor, (s) => s.matches('error'))

    expect(run.actor.getSnapshot().status).toBe('active')
    expect(run.actor.getSnapshot().context.retryTarget).toBe(
      'signingFundingPermit',
    )
    expect(run.signFundingPermit).not.toHaveBeenCalled()

    run.actor.send({ type: 'RETRY' })
    await waitFor(run.actor, (s) => s.matches('submittingSetupBundle'))

    expect(run.readHcaUsdcBalance).toHaveBeenCalledTimes(2)
    expect(run.signFundingPermit.mock.calls[0][0].input.value).toBe(
      BUDGET - balance,
    )
    run.actor.stop()
  })

  it.each([
    [
      'estimating the budget',
      'estimateHcaBudget',
      'computingHcaBudget',
      'computingHcaBudget',
    ],
    [
      'signing the permit',
      'signFundingPermit',
      'signingFundingPermit',
      'checkingHcaFunding',
    ],
    [
      'sending the commit',
      'submitFundingAndCommit',
      'submittingSetupBundle',
      'checkingHcaFunding',
    ],
  ] as const)(
    'lands in error with Retry available when %s fails',
    async (_step, failing, retryTarget, retriesInto) => {
      const run = resumeIntoFailedCommitCheck({
        [failing]: vi.fn(async () => {
          throw new Error(`${failing} failed`)
        }),
      })
      await failThenRetry(run)

      await waitFor(
        run.actor,
        (s) =>
          s.matches('error') &&
          s.context.error?.message === `${failing} failed`,
      )

      expect(run.actor.getSnapshot().status).toBe('active')
      expect(run.actor.getSnapshot().context.retryTarget).toBe(retryTarget)
      run.actor.send({ type: 'RETRY' })
      expect(run.actor.getSnapshot().matches(retriesInto)).toBe(true)
      run.actor.stop()
    },
  )
})

describe('registrationMachine — SUSPEND', () => {
  it('stops a live run and leaves it ready to RESUME', async () => {
    const { actor } = startHcaRegistration({
      balances: [0n],
      signFundingPermit: vi.fn(() => new Promise(() => {})),
    })
    await waitFor(actor, (s) => s.matches('signingFundingPermit'))

    actor.send({ type: 'SUSPEND' })

    expect(actor.getSnapshot().value).toBe('idle')
    expect(actor.getSnapshot().context.suspended).toBe(true)

    // The owner reconnecting later resumes the same run from idle.
    actor.send({
      type: 'RESUME',
      stage: 'signingFundingPermit',
      context: {
        chainId: sepolia.id,
        name: 'myname.eth',
        duration: 31_536_000n,
        selectedToken: 'USDC',
        tokenPrice: 5_000_000n,
        signerType: 'rhinestone',
        accountAddress: HCA,
        ownerAddress: WALLET,
      },
      deps: {
        signer: { type: 'rhinestone' } as unknown as Signer,
        publicClient: { chain: sepolia } as unknown as PublicClient,
      },
    })

    expect(actor.getSnapshot().value).not.toBe('idle')
    expect(actor.getSnapshot().context.suspended).toBeUndefined()
    actor.stop()
  })
})

describe('registrationMachine — commit receipt failure', () => {
  /** Walk the EOA path up to the commit receipt, which fails with `pollError`. */
  const startEoaCommit = (pollError: Error) => {
    const validateCommitment = vi.fn(() => new Promise(() => {}))
    const actor = createActor(
      registrationMachine.provide({
        actors: {
          // The wallet registered before, so its resolver is already there.
          checkResolverDeployment: fromPromise(async () => ({
            resolverAddress: RESOLVER,
            deployed: true,
          })) as never,
          generateCommitment: fromPromise(async () => ({
            commitment: COMMITMENT,
            secret: SECRET,
          })) as never,
          submitCommitment: fromPromise(async () => 'tx-reg-commit') as never,
          pollTransactionStatus: fromPromise(async () => {
            throw pollError
          }) as never,
          validateCommitment: fromPromise(validateCommitment) as never,
        },
      }),
      { input: { chainId: sepolia.id } },
    )

    actor.start()
    actor.send({
      type: 'START_REGISTRATION',
      name: 'myname.eth',
      duration: 31_536_000n,
      token: 'USDC',
      price: 5_000_000n,
      signer: { type: 'eoa' } as unknown as Signer,
      accountAddress: WALLET,
      ownerAddress: WALLET,
      publicClient: { chain: sepolia } as unknown as PublicClient,
    })

    return { actor, validateCommitment }
  }

  it('goes straight to error when the user declined the commit', async () => {
    const declined = new TransactionUserRejectedError({} as TransactionRequest)
    const { actor, validateCommitment } = startEoaCommit(declined)

    await waitFor(actor, (s) => s.matches('error'))

    // Nothing reached the chain, so there is nothing to wait out retries for.
    expect(validateCommitment).not.toHaveBeenCalled()
    // Kept rather than replaced by "commitment not found": it is how
    // persistence tells a declined run from an interrupted one.
    expect(actor.getSnapshot().context.error).toBe(declined)
    // Retry re-enters through commitment generation (fresh secret) — the one
    // EOA commit-retry path, whether or not the declined commit was sent.
    expect(actor.getSnapshot().context.retryTarget).toBe('preparingCommitment')
    actor.stop()
  })

  it('still verifies on-chain when the receipt poll merely failed', async () => {
    // The commit may have landed; resubmitting it would be rejected by the
    // registrar and strand the user.
    const { actor, validateCommitment } = startEoaCommit(
      new Error('receipt timeout'),
    )

    await waitFor(actor, (s) => s.matches('validatingCommitment'))

    expect(validateCommitment).toHaveBeenCalledOnce()
    actor.stop()
  })
})

describe('registrationMachine — intent id capture', () => {
  it('captures the id the transport reports mid-flight, from any state', () => {
    // `onIntentSubmitted` fires from the transport once the orchestrator
    // accepts the reveal intent — usually after the submitting state has
    // already moved on, which is why the handler lives at the machine root.
    const actor = createActor(registrationMachine, {
      input: { chainId: sepolia.id },
    })

    actor.start()
    actor.send({ type: 'INTENT_SUBMITTED', intentId: 987n })

    expect(actor.getSnapshot().context.registrationIntentId).toBe(987n)
    actor.stop()
  })

  it('clears the dead intent id when retrying the reveal', async () => {
    // Retrying leaves the OLD intent definitively dead. Until the new submit
    // reports its own id via INTENT_SUBMITTED, verification (and the persisted
    // record) must not be able to ask the orchestrator about the old one — a
    // FAILED answer there would skip the grace poll and declare the retried
    // registration dead while its intent is still filling.
    const actor = createActor(
      registrationMachine.provide({
        actors: {
          verifyRegistration: fromPromise(async () => ({
            verified: false,
          })) as never,
          submitRevealBatch: fromPromise(
            () => new Promise(() => {}),
          ) as never /* park: the assertion is about entry context */,
        },
      }),
      { input: { chainId: sepolia.id } },
    )

    actor.start()
    actor.send({
      type: 'RESUME',
      stage: 'waitingForRhinestoneBundle',
      context: {
        chainId: sepolia.id,
        name: 'myname.eth',
        duration: 31_536_000n,
        selectedToken: 'USDC',
        tokenPrice: 5_000_000n,
        signerType: 'rhinestone',
        accountAddress: HCA,
        ownerAddress: WALLET,
        resolverAddress: RESOLVER,
        commitment: { commitment: COMMITMENT, secret: SECRET },
        registrationTxId: 'tx-reg-register',
        registrationIntentId: 42n,
      },
      deps: {
        signer: { type: 'rhinestone' } as unknown as Signer,
        publicClient: { chain: sepolia } as unknown as PublicClient,
      },
    })

    await waitFor(actor, (s) => s.matches('error'))
    expect(actor.getSnapshot().context.retryTarget).toBe(
      'submittingRhinestoneBundle',
    )

    actor.send({ type: 'RETRY' })
    await waitFor(actor, (s) => s.matches('submittingRhinestoneBundle'))

    expect(actor.getSnapshot().context.registrationIntentId).toBeUndefined()
    actor.stop()
  })

  // QA hit this: the orchestrator rejected the reveal, and the screen reported
  // "label is not REGISTERED (status 0)" — true, but it names no cause, and it
  // reads as if the name were the problem rather than the rejected intent.
  it('keeps the orchestrator reason when the reveal never landed', async () => {
    const rejected = new Error(
      'Failed to submit transaction: Intent failed (errorType=Unknown)',
    )
    const actor = createActor(
      registrationMachine.provide({
        actors: {
          validateCommitment: fromPromise(async () => ({
            registerReadyTimestamp: 1_800_000_000_000,
          })) as never,
          waitAfterCommitment: fromPromise(async () => undefined) as never,
          submitRevealBatch: fromPromise(
            async () => 'tx-reg-register',
          ) as never,
          pollTransactionStatus: fromPromise(async () => {
            throw rejected
          }) as never,
          verifyRegistration: fromPromise(async () => ({
            verified: false,
            registeredToOther: false,
            isUnregistered: true,
            reason: 'label is not REGISTERED (status 0)',
          })) as never,
        },
      }),
      { input: { chainId: sepolia.id } },
    )

    actor.start()
    actor.send({
      type: 'RESUME',
      stage: 'commitmentCooldown',
      context: {
        chainId: sepolia.id,
        name: 'malak.eth',
        duration: 31_536_000n,
        selectedToken: 'USDC',
        tokenPrice: 5_000_000n,
        signerType: 'rhinestone',
        accountAddress: HCA,
        ownerAddress: WALLET,
        resolverAddress: RESOLVER,
        commitment: { commitment: COMMITMENT, secret: SECRET },
        commitmentTxId: 'tx-reg-commit',
        registerReadyTimestamp: 1_800_000_000_000,
      },
      deps: {
        signer: { type: 'rhinestone' } as unknown as Signer,
        publicClient: { chain: sepolia } as unknown as PublicClient,
        hcaSessionEnable: SESSION_ENABLE,
      },
    })

    await waitFor(actor, (s) => s.matches('error'))

    const { context } = actor.getSnapshot()
    expect(context.error).toBe(rejected)
    expect(context.error?.message).not.toContain('not REGISTERED')
    // Still retryable: the name is free, the intent just has to go again.
    expect(context.nameUnavailable).toBeUndefined()
    actor.stop()
  })

  // The other half of that: when the label IS registered, the check has
  // something to say (wrong resolver, short expiry, a consumed commitment) and
  // that beats whatever made the poll give up.
  it('keeps the registry reason when the label is registered', async () => {
    const actor = createActor(
      registrationMachine.provide({
        actors: {
          validateCommitment: fromPromise(async () => ({
            registerReadyTimestamp: 1_800_000_000_000,
          })) as never,
          waitAfterCommitment: fromPromise(async () => undefined) as never,
          submitRevealBatch: fromPromise(
            async () => 'tx-reg-register',
          ) as never,
          pollTransactionStatus: fromPromise(async () => {
            throw new Error('receipt timeout')
          }) as never,
          verifyRegistration: fromPromise(async () => ({
            verified: false,
            registeredToOther: false,
            isUnregistered: false,
            reason: 'resolver is 0xdead, expected the HCA resolver 0xbeef',
          })) as never,
        },
      }),
      { input: { chainId: sepolia.id } },
    )

    actor.start()
    actor.send({
      type: 'RESUME',
      stage: 'commitmentCooldown',
      context: {
        chainId: sepolia.id,
        name: 'malak.eth',
        duration: 31_536_000n,
        selectedToken: 'USDC',
        tokenPrice: 5_000_000n,
        signerType: 'rhinestone',
        accountAddress: HCA,
        ownerAddress: WALLET,
        resolverAddress: RESOLVER,
        commitment: { commitment: COMMITMENT, secret: SECRET },
        commitmentTxId: 'tx-reg-commit',
        registerReadyTimestamp: 1_800_000_000_000,
      },
      deps: {
        signer: { type: 'rhinestone' } as unknown as Signer,
        publicClient: { chain: sepolia } as unknown as PublicClient,
        hcaSessionEnable: SESSION_ENABLE,
      },
    })

    await waitFor(actor, (s) => s.matches('error'))

    expect(actor.getSnapshot().context.error?.message).toContain(
      'resolver is 0xdead',
    )
    actor.stop()
  })

  it('stores the status fetcher on a live run, not just on resume', () => {
    // A live run whose reveal intent dies should fail verification in one
    // orchestrator read, same as a resumed one — not sit out the blind poll.
    const fetchIntentStatus = vi.fn(async () => 'PENDING')
    const { actor } = startHcaRegistration({ fetchIntentStatus })

    expect(actor.getSnapshot().context.fetchRegistrationIntentStatus).toBe(
      fetchIntentStatus,
    )
    actor.stop()
  })
})

describe('registrationMachine — verification retry target (WEB-1209)', () => {
  it('sends a rhinestone run back to the reveal batch, not a bare register', async () => {
    // A bare `register` on the HCA path fails: there is no permit in hand, so
    // the allowance is 0. The reveal batch re-reads the price and re-approves.
    const actor = startVerifyingRegistration({
      signerType: 'rhinestone',
      verifyRegistration: vi.fn(async () => ({ verified: false })),
    })

    await waitFor(actor, (s) => s.matches('error'))
    expect(actor.getSnapshot().context.retryTarget).toBe(
      'submittingRhinestoneBundle',
    )
    actor.stop()
  })

  it('sends an EOA run back to register', async () => {
    const actor = startVerifyingRegistration({
      signerType: 'eoa',
      verifyRegistration: vi.fn(async () => ({ verified: false })),
    })

    await waitFor(actor, (s) => s.matches('error'))
    expect(actor.getSnapshot().context.retryTarget).toBe('registeringDomain')
    actor.stop()
  })

  it('is signer-aware when the verification read itself fails', async () => {
    const actor = startVerifyingRegistration({
      signerType: 'rhinestone',
      verifyRegistration: vi.fn(async () => {
        throw new Error('rpc down')
      }),
    })

    await waitFor(actor, (s) => s.matches('error'))
    expect(actor.getSnapshot().context.retryTarget).toBe(
      'submittingRhinestoneBundle',
    )
    actor.stop()
  })

  it('reaches success when the name is on-chain', async () => {
    const actor = startVerifyingRegistration({
      signerType: 'rhinestone',
      verifyRegistration: vi.fn(async () => ({ verified: true })),
    })

    await waitFor(actor, (s) => s.matches('success'))
    expect(actor.getSnapshot().context.error).toBeUndefined()
    actor.stop()
  })
})

describe('registrationMachine — session refund caps', () => {
  /** The 2.97M overhead Sepolia quoted against a 500k session cap. */
  const overheadOutgrown = new SessionRefundCapExceededError(
    {} as TransactionRequest,
    [{ field: 'gasOverhead', quoted: 2_972_344n, cap: 500_000n }],
  )
  const amountOutgrown = new SessionRefundCapExceededError(
    {} as TransactionRequest,
    [{ field: 'refundAmount', quoted: 200_000_000n, cap: 100_000_000n }],
  )

  const NEW_SIGNER = { type: 'rhinestone', id: 'new' } as unknown as Signer
  const NEW_SESSION_ENABLE = {
    ...SESSION_ENABLE,
    permissionId: `0x${'44'.repeat(32)}`,
  } as unknown as HcaSessionEnableParams

  const reauthorizing = () =>
    vi.fn(async () => ({
      signer: NEW_SIGNER,
      hcaSessionEnable: NEW_SESSION_ENABLE,
    }))

  /** Fails the first poll with `error`, then parks every later one. */
  const failFirstPollWith = (error: Error) => {
    let polls = 0
    return vi.fn(() => {
      polls += 1
      return polls === 1 ? Promise.reject(error) : new Promise(() => {})
    })
  }

  const startCommit = (options: {
    readonly pollTransactionStatus: ReturnType<typeof vi.fn>
    readonly reauthorizeSession?: ReturnType<typeof vi.fn>
    readonly signFundingPermit?: ReturnType<typeof vi.fn>
  }) => {
    const signFundingPermit =
      options.signFundingPermit ?? vi.fn(async () => permit)
    const submitFundingAndCommit = vi.fn(async () => ({
      resolverAddress: RESOLVER,
      commitment: { commitment: COMMITMENT, secret: SECRET },
      txId: 'tx-reg-commit',
    }))
    const validateCommitment = vi.fn(() => new Promise(() => {}))
    const actor = createActor(
      registrationMachine.provide({
        actors: {
          estimateHcaBudget: fromPromise(async () => ({
            total: BUDGET,
            commitCost: 4_000_000n,
            registerCost: 6_000_000n,
            registrationPrice: 5_000_000n,
            expectedMaximum: 30_000_000n,
            source: 'quote' as const,
          })) as never,
          readHcaUsdcBalance: fromPromise(async () => 0n) as never,
          signFundingPermit: fromPromise(signFundingPermit) as never,
          submitFundingAndCommit: fromPromise(submitFundingAndCommit) as never,
          pollTransactionStatus: fromPromise(
            options.pollTransactionStatus,
          ) as never,
          validateCommitment: fromPromise(validateCommitment) as never,
        },
      }),
      { input: { chainId: sepolia.id } },
    )
    actor.start()
    actor.send({
      type: 'START_REGISTRATION',
      name: 'myname.eth',
      duration: 31_536_000n,
      token: 'USDC',
      price: 5_000_000n,
      signer: { type: 'rhinestone' } as unknown as Signer,
      accountAddress: HCA,
      ownerAddress: WALLET,
      publicClient: { chain: sepolia } as unknown as PublicClient,
      hcaSessionEnable: SESSION_ENABLE,
      ...(options.reauthorizeSession
        ? { reauthorizeSession: options.reauthorizeSession }
        : {}),
    })
    return {
      actor,
      signFundingPermit,
      submitFundingAndCommit,
      validateCommitment,
    }
  }

  const startReveal = (options: {
    readonly pollTransactionStatus: ReturnType<typeof vi.fn>
    readonly reauthorizeSession?: ReturnType<typeof vi.fn>
  }) => {
    const submitRevealBatch = vi.fn(async () => 'tx-reg-register')
    const verifyRegistration = vi.fn(() => new Promise(() => {}))
    const actor = createActor(
      registrationMachine.provide({
        actors: {
          validateCommitment: fromPromise(async () => ({
            registerReadyTimestamp: 1_800_000_000_000,
          })) as never,
          waitAfterCommitment: fromPromise(async () => undefined) as never,
          submitRevealBatch: fromPromise(submitRevealBatch) as never,
          pollTransactionStatus: fromPromise(
            options.pollTransactionStatus,
          ) as never,
          verifyRegistration: fromPromise(verifyRegistration) as never,
        },
      }),
      { input: { chainId: sepolia.id } },
    )
    actor.start()
    actor.send({
      type: 'RESUME',
      stage: 'commitmentCooldown',
      context: {
        chainId: sepolia.id,
        name: 'myname.eth',
        duration: 31_536_000n,
        selectedToken: 'USDC',
        tokenPrice: 5_000_000n,
        signerType: 'rhinestone',
        accountAddress: HCA,
        ownerAddress: WALLET,
        resolverAddress: RESOLVER,
        commitment: { commitment: COMMITMENT, secret: SECRET },
        commitmentTxId: 'tx-reg-commit',
        registerReadyTimestamp: 1_800_000_000_000,
      },
      deps: {
        signer: { type: 'rhinestone' } as unknown as Signer,
        publicClient: { chain: sepolia } as unknown as PublicClient,
        hcaSessionEnable: SESSION_ENABLE,
        ...(options.reauthorizeSession
          ? { reauthorizeSession: options.reauthorizeSession }
          : {}),
      },
    })
    return { actor, submitRevealBatch, verifyRegistration }
  }

  it('re-authorizes and resends the commit under the new session, keeping the permit', async () => {
    const reauthorizeSession = reauthorizing()
    const { actor, signFundingPermit, submitFundingAndCommit } = startCommit({
      pollTransactionStatus: failFirstPollWith(overheadOutgrown),
      reauthorizeSession,
    })

    await waitFor(actor, () => submitFundingAndCommit.mock.calls.length === 2)

    expect(reauthorizeSession).toHaveBeenCalledWith({
      minGasOverhead: 2_972_344n,
    })
    const retried = submitFundingAndCommit.mock.calls[1][0].input
    expect(retried.signer).toBe(NEW_SIGNER)
    expect(retried.sessionEnable).toBe(NEW_SESSION_ENABLE)
    // The permit rode an intent that was never signed, so it is still good.
    expect(retried.permit).toEqual(permit)
    expect(signFundingPermit).toHaveBeenCalledOnce()
    actor.stop()
  })

  it('re-signs a permit that expires before the re-authorized commit could fill', async () => {
    // Signed long enough ago that it is within minutes of its deadline.
    const expiring = {
      ...permit,
      deadline: BigInt(Math.floor(Date.now() / 1000) + 60),
    }
    const fresh = { ...permit, deadline: 1_800_000_000n }
    const signFundingPermit = vi
      .fn()
      .mockResolvedValueOnce(expiring)
      .mockResolvedValueOnce(fresh)
    const { actor, submitFundingAndCommit } = startCommit({
      pollTransactionStatus: failFirstPollWith(overheadOutgrown),
      reauthorizeSession: reauthorizing(),
      signFundingPermit,
    })

    await waitFor(actor, () => submitFundingAndCommit.mock.calls.length === 2)

    expect(signFundingPermit).toHaveBeenCalledTimes(2)
    const retried = submitFundingAndCommit.mock.calls[1][0].input
    expect(retried.permit).toEqual(fresh)
    expect(retried.signer).toBe(NEW_SIGNER)
    actor.stop()
  })

  it('forgets the commitment that never reached the chain while re-authorizing', async () => {
    const { actor } = startCommit({
      pollTransactionStatus: failFirstPollWith(overheadOutgrown),
      reauthorizeSession: vi.fn(() => new Promise(() => {})),
    })

    await waitFor(actor, (s) => s.matches('reauthorizingSession'))

    expect(actor.getSnapshot().context.commitment).toBeUndefined()
    expect(actor.getSnapshot().context.commitmentTxId).toBeUndefined()
    actor.stop()
  })

  it('offers the re-authorization again when the owner declines it', async () => {
    const declined = new TransactionUserRejectedError({} as TransactionRequest)
    const reauthorizeSession = vi
      .fn()
      .mockRejectedValueOnce(declined)
      .mockReturnValue(new Promise(() => {}))
    const { actor } = startCommit({
      pollTransactionStatus: failFirstPollWith(overheadOutgrown),
      reauthorizeSession,
    })

    await waitFor(actor, (s) => s.matches('error'))
    expect(actor.getSnapshot().context.retryTarget).toBe('reauthorizingSession')

    actor.send({ type: 'RETRY' })
    await waitFor(actor, () => reauthorizeSession.mock.calls.length === 2)
    expect(actor.getSnapshot().matches('reauthorizingSession')).toBe(true)
    actor.stop()
  })

  it('fails the commit outright without a way to re-authorize', async () => {
    const { actor, validateCommitment } = startCommit({
      pollTransactionStatus: failFirstPollWith(overheadOutgrown),
    })

    await waitFor(actor, (s) => s.matches('error'))

    // Refused before signing: nothing on-chain to validate.
    expect(validateCommitment).not.toHaveBeenCalled()
    expect(actor.getSnapshot().context.error).toBe(overheadOutgrown)
    expect(actor.getSnapshot().context.retryTarget).toBe(
      'submittingSetupBundle',
    )
    actor.stop()
  })

  it('stops asking once fees outrun two re-authorizations', async () => {
    const reauthorizeSession = reauthorizing()
    const { actor, submitFundingAndCommit } = startCommit({
      pollTransactionStatus: vi.fn(async () => {
        throw overheadOutgrown
      }),
      reauthorizeSession,
    })

    await waitFor(actor, (s) => s.matches('error'))

    expect(reauthorizeSession).toHaveBeenCalledTimes(2)
    expect(submitFundingAndCommit).toHaveBeenCalledTimes(3)
    actor.stop()
  })

  it('re-authorizes and resends the reveal without verifying a reveal that never went out', async () => {
    const reauthorizeSession = reauthorizing()
    const { actor, submitRevealBatch, verifyRegistration } = startReveal({
      pollTransactionStatus: failFirstPollWith(overheadOutgrown),
      reauthorizeSession,
    })

    await waitFor(actor, () => submitRevealBatch.mock.calls.length === 2)

    const retried = submitRevealBatch.mock.calls[1][0].input
    expect(retried.signer).toBe(NEW_SIGNER)
    expect(retried.sessionEnable).toBe(NEW_SESSION_ENABLE)
    expect(verifyRegistration).not.toHaveBeenCalled()
    actor.stop()
  })

  it('clears the reveal id while re-authorizing, so a resume does not verify it', async () => {
    const { actor } = startReveal({
      pollTransactionStatus: failFirstPollWith(overheadOutgrown),
      reauthorizeSession: vi.fn(() => new Promise(() => {})),
    })

    await waitFor(actor, (s) => s.matches('reauthorizingSession'))

    expect(actor.getSnapshot().context.registrationTxId).toBeUndefined()
    actor.stop()
  })

  it('fails a reveal over a fixed cap without the grace poll', async () => {
    const reauthorizeSession = reauthorizing()
    const { actor, verifyRegistration } = startReveal({
      pollTransactionStatus: failFirstPollWith(amountOutgrown),
      reauthorizeSession,
    })

    await waitFor(actor, (s) => s.matches('error'))

    expect(reauthorizeSession).not.toHaveBeenCalled()
    expect(verifyRegistration).not.toHaveBeenCalled()
    expect(actor.getSnapshot().context.error).toBe(amountOutgrown)
    expect(actor.getSnapshot().context.retryTarget).toBe(
      'submittingRhinestoneBundle',
    )
    actor.stop()
  })
})

it('keeps the confirmed referrer from commitment through EOA reveal', async () => {
  const { actor, generateCommitment, submitRegistration } =
    startEoaRegistration({
      referrer: '0x1234',
      submitCommitment: vi.fn(async () => 'commit-tx'),
    })
  await waitFor(actor, (snapshot) => snapshot.matches('registeringDomain'))
  const expected = `0x${'0'.repeat(60)}1234`
  expect(generateCommitment.mock.calls[0][0].input.referrer).toBe(expected)
  expect(submitRegistration.mock.calls[0][0].input.referrer).toBe(expected)
  actor.stop()
})
