/**
 * Warp Transport Actor Tests
 *
 * Tests for submitWarpTransaction — the Warp intent-based transport.
 */

import {
  buildHcaSessionConfig,
  getDestinationContracts,
  type L2BridgeQuote,
  L2BridgeRejectedError,
  L2BridgeSubmitError,
  L2BridgeUnconfirmedError,
  quoteL2Bridge,
  sizeRefundCaps,
  submitL2Bridge,
} from '@ens-apps/smart-account'
import type {
  RhinestoneAccount,
  RhinestoneAccountConfig,
  TransactionResult,
} from '@rhinestone/sdk'
import { errAsync, okAsync } from 'neverthrow'
import type { Address, Hash, Hex, PublicClient } from 'viem'
import { zeroHash } from 'viem'
import { baseSepolia, mainnet, sepolia } from 'viem/chains'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ChainIdMismatchError,
  L2PaymentNotSentError,
  SessionRefundCapExceededError,
  TransactionSubmissionError,
} from '../errors/transaction.errors'
import { waitForTransaction } from '../helpers/waitForTransaction'
import { transactionManager } from '../providers/transactionManager'
import type { L2FundingSource, RhinestoneSigner } from '../types/signer.types'
import type {
  EOATransactionRequest,
  RhinestoneTransactionRequest,
} from '../types/transaction.types'
import { submitWarpTransaction } from './warp-transport.actor'

// The route rules are `validateL2BridgeQuote`'s, tested in smart-account.
vi.mock('@ens-apps/smart-account', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ens-apps/smart-account')>()),
  quoteL2Bridge: vi.fn(),
  submitL2Bridge: vi.fn(),
}))

// ── Fixtures ───────────────────────────────────────────────────────────

const MOCK_TX_HASH =
  '0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890' as Hash

const MOCK_CALLS = [
  {
    to: '0xTarget12345678901234567890123456789012345678' as Address,
    data: '0xdeadbeef' as Hex,
    value: 0n,
  },
]

/** Scoped SmartSession object the SDK signs Intents with. */
const MOCK_SESSION = {
  owners: {
    type: 'ecdsa',
    accounts: [{ address: '0x5555555555555555555555555555555555555555' }],
  },
} as unknown as NonNullable<RhinestoneSigner['session']>['session']

function createMockSigner(): RhinestoneSigner {
  return {
    type: 'rhinestone',
    account: {
      prepareTransaction: vi.fn().mockResolvedValue('mock-prepared'),
      signTransaction: vi.fn().mockResolvedValue('mock-signed'),
      submitTransaction: vi.fn().mockResolvedValue('mock-intent-id'),
      sendUserOperation: vi.fn().mockResolvedValue('mock-userop-result'),
      waitForExecution: vi.fn().mockImplementation((result: unknown) => {
        // Return different shapes based on which method was called
        if (result === 'mock-userop-result') {
          return { receipt: { transactionHash: MOCK_TX_HASH } }
        }
        return { fill: { hash: MOCK_TX_HASH } }
      }),
    } as unknown as RhinestoneAccount,
    config: {
      rhinestoneApiKey: 'test-key',
      chain: sepolia,
      defaultInfra: 'warp',
    },
  }
}

function createRhinestoneRequest(
  overrides: Partial<RhinestoneTransactionRequest> = {},
): RhinestoneTransactionRequest {
  return {
    type: 'rhinestone-intent',
    from: '0xFrom1234567890123456789012345678901234' as Address,
    chainId: 11155111,
    rhinestoneParams: {
      calls: MOCK_CALLS,
    },
    ...overrides,
  }
}

// ── Tests ──────────────────────────────────────────────────────────────

describe('submitWarpTransaction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns error for non-rhinestone-intent request type', async () => {
    const signer = createMockSigner()
    const request: EOATransactionRequest = {
      type: 'eoa',
      from: '0xFrom1234567890123456789012345678901234' as Address,
      to: '0xTo12345678901234567890123456789012345678' as Address,
      chainId: 11155111,
    }

    const result = await submitWarpTransaction({ request, signer })

    expect(result.isErr()).toBe(true)
    expect(result._unsafeUnwrapErr()).toBeInstanceOf(TransactionSubmissionError)
    expect(result._unsafeUnwrapErr().message).toContain(
      'Warp transport requires rhinestone-intent request',
    )
  })

  it('returns ChainIdMismatchError when the signer chain is not the request chain', async () => {
    const signer = createMockSigner()
    signer.config.chain = mainnet

    const result = await submitWarpTransaction({
      request: createRhinestoneRequest(),
      signer,
    })

    expect(result.isErr()).toBe(true)
    const error = result._unsafeUnwrapErr()
    expect(error).toBeInstanceOf(ChainIdMismatchError)
    expect((error as ChainIdMismatchError).expected).toBe(sepolia.id)
    expect((error as ChainIdMismatchError).actual).toBe(mainnet.id)
    expect(signer.account.prepareTransaction).not.toHaveBeenCalled()
  })

  it('returns ChainIdMismatchError instead of defaulting when the signer has no chain', async () => {
    // Previously `config.chain || sepolia` silently routed the intent to
    // Sepolia regardless of what the request asked for.
    const signer = createMockSigner()
    signer.config.chain = undefined

    const result = await submitWarpTransaction({
      request: createRhinestoneRequest(),
      signer,
    })

    expect(result.isErr()).toBe(true)
    const error = result._unsafeUnwrapErr()
    expect(error).toBeInstanceOf(ChainIdMismatchError)
    expect((error as ChainIdMismatchError).actual).toBeUndefined()
    expect(signer.account.prepareTransaction).not.toHaveBeenCalled()
  })

  it('returns error for empty calls array', async () => {
    const signer = createMockSigner()
    const request = createRhinestoneRequest({
      rhinestoneParams: { calls: [] },
    })

    const result = await submitWarpTransaction({ request, signer })

    expect(result.isErr()).toBe(true)
    expect(result._unsafeUnwrapErr()).toBeInstanceOf(TransactionSubmissionError)
    expect(result._unsafeUnwrapErr().message).toContain(
      'calls is required and must not be empty',
    )
  })

  it('owner-signed (no session): omits `signers` so the SDK uses the owner validator', async () => {
    const signer = createMockSigner()
    const request = createRhinestoneRequest()

    await submitWarpTransaction({ request, signer })

    expect(signer.account.prepareTransaction).toHaveBeenCalledWith({
      sourceChains: [sepolia],
      targetChain: sepolia,
      calls: MOCK_CALLS,
      sponsored: { gas: false, bridging: false, swaps: false },
      feeAsset: 'USDC',
      tokenRequests: [],
    })
    // No active session → `signers` must not be passed.
    expect(signer.account.prepareTransaction).not.toHaveBeenCalledWith(
      expect.objectContaining({ signers: expect.anything() }),
    )
  })

  it('session attached: signs with the scoped session and its own enableData', async () => {
    const signer = createMockSigner()
    const enableData = { mode: 'session' } as never
    signer.session = { session: MOCK_SESSION, enableData }
    const request = createRhinestoneRequest()

    await submitWarpTransaction({ request, signer })

    expect(signer.account.prepareTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        signers: {
          type: 'experimental_session',
          session: MOCK_SESSION,
          enableData,
          verifyExecutions: true,
        },
      }),
    )
  })

  // The standalone validator only accepts session signatures that carry the
  // owner's authorization; without it the fill reverts InvalidSessionData().
  it('refuses a session-signed intent with no enableData anywhere', async () => {
    const signer = createMockSigner()
    signer.session = { session: MOCK_SESSION }
    const request = createRhinestoneRequest()

    const result = await submitWarpTransaction({ request, signer })

    expect(result._unsafeUnwrapErr()).toBeInstanceOf(TransactionSubmissionError)
    expect(result._unsafeUnwrapErr().message).toContain(
      'needs the session enable data',
    )
    expect(signer.account.prepareTransaction).not.toHaveBeenCalled()
  })

  it("prefers the request's enableData over the session's", async () => {
    const signer = createMockSigner()
    signer.session = {
      session: MOCK_SESSION,
      enableData: { mode: 'session' } as never,
    }
    const sessionEnableData = { mode: 'enable' } as never
    const request = createRhinestoneRequest({
      rhinestoneParams: {
        calls: MOCK_CALLS,
        feeAsset: 'USDC',
        sessionEnableData,
      },
    })

    await submitWarpTransaction({ request, signer })

    expect(signer.account.prepareTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        signers: {
          type: 'experimental_session',
          session: MOCK_SESSION,
          enableData: sessionEnableData,
          verifyExecutions: true,
        },
        // User-paid standalone-HCA route: no sponsorship, fees in USDC.
        sponsored: { gas: false, bridging: false, swaps: false },
        feeAsset: 'USDC',
      }),
    )
  })

  it('rejects enableData without an active session (it can only ride a session signer)', async () => {
    const signer = createMockSigner()
    const request = createRhinestoneRequest({
      rhinestoneParams: {
        calls: MOCK_CALLS,
        sessionEnableData: { mode: 'enable' } as never,
      },
    })

    const result = await submitWarpTransaction({ request, signer })

    expect(result._unsafeUnwrapErr()).toBeInstanceOf(TransactionSubmissionError)
    expect(result._unsafeUnwrapErr().message).toContain(
      'requires a signer with an active session',
    )
    expect(signer.account.prepareTransaction).not.toHaveBeenCalled()
  })

  it('routes through prepare, sign, submit', async () => {
    const signer = createMockSigner()
    const request = createRhinestoneRequest()

    await submitWarpTransaction({ request, signer })

    expect(signer.account.signTransaction).toHaveBeenCalledWith('mock-prepared')
    expect(signer.account.submitTransaction).toHaveBeenCalledWith('mock-signed')
  })

  it('forwards auxiliaryFunds to prepareTransaction (sendTransaction drops them)', async () => {
    const signer = createMockSigner()
    const usdc = '0x768F42455A2D082E23ceeF7d51e5787C82d67a39' as Address
    const auxiliaryFunds = { 11155111: { [usdc]: 21_468_136n } }
    const request = createRhinestoneRequest({
      rhinestoneParams: { calls: MOCK_CALLS, auxiliaryFunds },
    })

    await submitWarpTransaction({ request, signer })

    expect(signer.account.prepareTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ auxiliaryFunds }),
    )
  })

  it('lets the orchestrator spend only the payment token when one is named', async () => {
    const signer = createMockSigner()
    const usdc = '0x240b0316Df57887DBBE58b586508b19e633a14aa' as Address

    await submitWarpTransaction({
      request: createRhinestoneRequest({
        rhinestoneParams: { calls: MOCK_CALLS, paymentToken: usdc },
      }),
      signer,
    })
    await submitWarpTransaction({ request: createRhinestoneRequest(), signer })

    const [pinned, unpinned] = vi
      .mocked(signer.account.prepareTransaction)
      .mock.calls.map(([params]) => params)
    expect(pinned).toEqual(expect.objectContaining({ sourceAssets: [usdc] }))
    expect(unpinned).not.toHaveProperty('sourceAssets')
  })

  it('calls waitForExecution and returns receipt.fill.hash', async () => {
    const signer = createMockSigner()
    const request = createRhinestoneRequest()

    const result = await submitWarpTransaction({ request, signer })

    expect(signer.account.waitForExecution).toHaveBeenCalledWith(
      'mock-intent-id',
      false,
    )
    expect(result.isOk()).toBe(true)
    expect(result._unsafeUnwrap()).toBe(MOCK_TX_HASH)
  })

  it('always sends the user-paid shape — sponsorship is not requestable', async () => {
    // Gas sponsorship does not exist on this deployment, and there is no
    // caller-facing knob or env flag to turn it on. This used to default to
    // `true` whenever `sponsored` was omitted, so every new call site
    // silently asked for a subsidy no relayer here offers.
    const signer = createMockSigner()
    const request = createRhinestoneRequest({
      rhinestoneParams: { calls: MOCK_CALLS },
    })

    await submitWarpTransaction({ request, signer })

    expect(signer.account.prepareTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        sponsored: { gas: false, bridging: false, swaps: false },
        feeAsset: 'USDC',
      }),
    )
  })

  it('returns TransactionSubmissionError on SDK failure', async () => {
    const signer = createMockSigner()
    ;(
      signer.account.prepareTransaction as ReturnType<typeof vi.fn>
    ).mockRejectedValue(new Error('Network error'))
    const request = createRhinestoneRequest()

    const result = await submitWarpTransaction({ request, signer })

    expect(result.isErr()).toBe(true)
    expect(result._unsafeUnwrapErr()).toBeInstanceOf(TransactionSubmissionError)
  })

  it('returns error when no hash in execution receipt', async () => {
    const signer = createMockSigner()
    ;(
      signer.account.waitForExecution as ReturnType<typeof vi.fn>
    ).mockResolvedValue({
      fill: { hash: undefined },
    })
    const request = createRhinestoneRequest()

    const result = await submitWarpTransaction({ request, signer })

    expect(result.isErr()).toBe(true)
    expect(result._unsafeUnwrapErr()).toBeInstanceOf(TransactionSubmissionError)
    expect(result._unsafeUnwrapErr().message).toContain(
      'No transaction hash returned',
    )
  })
})

describe('submitWarpTransaction — session refund caps', () => {
  const USDC = getDestinationContracts(sepolia.id).usdc

  /** A session's proof, carrying the caps it was authorized with. */
  const enableDataWithCaps = (quotedOverhead?: bigint) =>
    ({
      userSignature: '0x',
      hashesAndChainIds: [],
      sessionToEnableIndex: 0,
      hcaSessionNonce: 0n,
      hcaSessionConfig: buildHcaSessionConfig({
        chainId: sepolia.id,
        sessionKey: '0x5555555555555555555555555555555555555555',
        validUntil: 1_800_000_000n,
        resolver: '0x3333333333333333333333333333333333333333',
        refundCaps: sizeRefundCaps(quotedOverhead),
      }),
    }) as never

  /** A prepared intent quoting `gasOverhead` and `refundAmount`. */
  const preparedQuoting = (gasOverhead: bigint, refundAmount = 20_660n) => ({
    intentRoute: {
      intentOp: {
        elements: [
          {
            mandate: {
              qualifier: {
                settlementContext: {
                  gasRefund: {
                    token: USDC,
                    exchangeRate: '2568073614',
                    overhead: ((refundAmount << 128n) | gasOverhead).toString(),
                  },
                },
              },
            },
          },
        ],
      },
    },
  })

  function sessionSignerPreparing(prepared: unknown, quotedOverhead?: bigint) {
    const signer = createMockSigner()
    signer.session = {
      session: MOCK_SESSION,
      enableData: enableDataWithCaps(quotedOverhead),
    }
    ;(
      signer.account.prepareTransaction as ReturnType<typeof vi.fn>
    ).mockResolvedValue(prepared)
    return signer
  }

  it('refuses to sign a quote whose overhead outgrew the session, as fixable', async () => {
    // Legacy session (500k cap) against the 2.97M overhead Sepolia quoted.
    const signer = sessionSignerPreparing(preparedQuoting(2_972_344n))

    const result = await submitWarpTransaction({
      request: createRhinestoneRequest(),
      signer,
    })

    const error = result._unsafeUnwrapErr()
    expect(error).toBeInstanceOf(SessionRefundCapExceededError)
    const capError = error as SessionRefundCapExceededError
    expect(capError.isFixableByNewSession).toBe(true)
    expect(capError.requiredGasOverhead).toBe(2_972_344n)
    expect(signer.account.signTransaction).not.toHaveBeenCalled()
    expect(signer.account.submitTransaction).not.toHaveBeenCalled()
  })

  it('signs a quote within the caps the session was sized with', async () => {
    const signer = sessionSignerPreparing(
      preparedQuoting(2_972_344n),
      2_972_344n,
    )

    const result = await submitWarpTransaction({
      request: createRhinestoneRequest(),
      signer,
    })

    expect(result.isOk()).toBe(true)
    expect(signer.account.signTransaction).toHaveBeenCalled()
  })

  it('reports a refund amount over its fixed cap as not fixable', async () => {
    const signer = sessionSignerPreparing(
      preparedQuoting(100_000n, 200_000_000n),
    )

    const result = await submitWarpTransaction({
      request: createRhinestoneRequest(),
      signer,
    })

    const error = result._unsafeUnwrapErr() as SessionRefundCapExceededError
    expect(error).toBeInstanceOf(SessionRefundCapExceededError)
    expect(error.isFixableByNewSession).toBe(false)
    expect(error.message).toContain('fee ceiling (200 USDC)')
    expect(signer.account.signTransaction).not.toHaveBeenCalled()
  })

  it('does not check owner-signed intents, which carry no session caps', async () => {
    const signer = createMockSigner()
    ;(
      signer.account.prepareTransaction as ReturnType<typeof vi.fn>
    ).mockResolvedValue(preparedQuoting(2_972_344n))

    const result = await submitWarpTransaction({
      request: createRhinestoneRequest(),
      signer,
    })

    expect(result.isOk()).toBe(true)
  })
})

describe('submitWarpTransaction — constrained owner setup', () => {
  const HCA = '0x1111111111111111111111111111111111111111' as const
  const USDC = getDestinationContracts(mainnet.id).usdc
  const calls = [
    { to: USDC, data: '0xdeadbeef', value: 0n },
    {
      to: '0x2222222222222222222222222222222222222222',
      data: '0xabcdef01',
      value: 0n,
    },
  ] as const
  const request = {
    type: 'rhinestone-intent',
    from: HCA,
    chainId: 1,
    rhinestoneParams: {
      calls,
      ownerIntentLimits: {
        refundToken: USDC,
        refundCaps: {
          maxRefundExchangeRate: 3_000_000_000n,
          maxRefundGasOverhead: 500_000n,
          maxRefundAmount: 1_000_000n,
        },
      },
    },
  } as const
  const setup = (
    ops: readonly (typeof calls)[number][] = calls,
    overhead = 100_000n,
  ) => {
    const signer = { ...createMockSigner(), config: { chain: mainnet } }
    const prepared = {
      intentRoute: {
        intentOp: {
          sponsor: HCA,
          elements: [
            {
              chainId: '1',
              idsAndAmounts: [],
              spendTokens: [],
              mandate: {
                recipient: HCA,
                destinationChainId: '1',
                tokenOut: [],
                preClaimOps: { vt: zeroHash, ops: [] },
                destinationOps: { vt: `0x0201${'00'.repeat(30)}`, ops },
                qualifier: {
                  settlementContext: {
                    settlementLayer: 'INTENT_EXECUTOR',
                    fundingMethod: 'NO_FUNDING',
                    using7579: true,
                    gasRefund: {
                      token: USDC,
                      exchangeRate: '2568073614',
                      overhead: ((20_660n << 128n) | overhead).toString(),
                    },
                  },
                },
              },
            },
          ],
        },
      },
    }
    vi.mocked(signer.account.prepareTransaction).mockResolvedValue(
      prepared as never,
    )
    return { signer, prepared }
  }

  it('rejects an owner setup fee above its independent cap before signing', async () => {
    const { signer } = setup(calls, 500_001n)
    const result = await submitWarpTransaction({ request, signer })
    expect(result._unsafeUnwrapErr().message).toContain('refund')
    expect(signer.account.signTransaction).not.toHaveBeenCalled()
    expect(signer.account.submitTransaction).not.toHaveBeenCalled()
  })

  it('rejects substituted owner operations before signing', async () => {
    const { signer } = setup([calls[1], calls[0]])
    const result = await submitWarpTransaction({ request, signer })
    expect(result._unsafeUnwrapErr().message).toContain('calls')
    expect(signer.account.signTransaction).not.toHaveBeenCalled()
    expect(signer.account.submitTransaction).not.toHaveBeenCalled()
  })

  it('signs the exact owner calls below the retained caps without an unsupported planner filter', async () => {
    const { signer, prepared } = setup()
    expect(
      (await submitWarpTransaction({ request, signer }))._unsafeUnwrap(),
    ).toBe(MOCK_TX_HASH)
    expect(signer.account.prepareTransaction).not.toHaveBeenCalledWith(
      expect.objectContaining({ settlementLayers: expect.anything() }),
    )
    expect(signer.account.signTransaction).toHaveBeenCalledWith(prepared)
  })
})

describe('submitWarpTransaction — paid from an L2', () => {
  const OWNER = '0xd509C22482895c538D302556756630520677b76f' as Address
  const HCA = '0xcD5d6F82dbFDfAdf0f944EE7c0AD9eD9c8e4961d' as Address
  const BASE_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e' as Address
  const USDC = getDestinationContracts(sepolia.id).usdc
  const HCA_CONFIG = { account: { type: 'hca' } } as RhinestoneAccountConfig
  const QUOTE = { amountIn: 5_012_000n } as L2BridgeQuote
  const UNAPPROVED_QUOTE = { ...QUOTE, needsOnchainApproval: true }
  const INTENT = {
    type: 'intent',
    id: 7n,
    targetChain: sepolia.id,
  } satisfies TransactionResult

  const setup = () => {
    const wallet = {
      getAddress: () => OWNER,
      waitForExecution: vi.fn(async () => ({ fill: { hash: MOCK_TX_HASH } })),
    }
    const source = {
      chain: baseSepolia,
      token: BASE_USDC,
      getAccount: vi.fn(() => okAsync(wallet as unknown as RhinestoneAccount)),
      ensureAllowance: vi.fn(async () => {}),
    } satisfies L2FundingSource
    const signer = createMockSigner()
    Object.assign(signer.account, { getAddress: () => HCA, config: HCA_CONFIG })
    const onIntentSubmitted = vi.fn()
    const request = createRhinestoneRequest({
      rhinestoneParams: {
        calls: MOCK_CALLS,
        tokenRequests: [{ address: USDC, amount: 5_000_000n }],
        onIntentSubmitted,
      },
    })
    return {
      wallet,
      source,
      request,
      onIntentSubmitted,
      signer: { ...signer, l2Funding: source },
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(quoteL2Bridge).mockReturnValue(okAsync(QUOTE))
    vi.mocked(submitL2Bridge).mockReturnValue(okAsync(INTENT))
  })

  it('quotes the HCA calls from the L2 and waits for the fill, without an approval', async () => {
    const { wallet, source, request, onIntentSubmitted, signer } = setup()

    const result = await submitWarpTransaction({ request, signer })

    expect(result._unsafeUnwrap()).toBe(MOCK_TX_HASH)
    expect(source.ensureAllowance).not.toHaveBeenCalled()
    expect(quoteL2Bridge).toHaveBeenCalledWith(wallet, {
      owner: OWNER,
      sourceChain: baseSepolia,
      sourceToken: BASE_USDC,
      targetChain: sepolia,
      targetToken: USDC,
      amountOut: 5_000_000n,
      recipient: { address: HCA, config: HCA_CONFIG },
      calls: MOCK_CALLS,
    })
    expect(submitL2Bridge).toHaveBeenCalledWith(wallet, QUOTE)
    expect(onIntentSubmitted).toHaveBeenCalledWith(7n)
    expect(wallet.waitForExecution).toHaveBeenCalledWith(INTENT, false)
    // Nothing goes through the HCA's own session path.
    expect(signer.account.prepareTransaction).not.toHaveBeenCalled()
  })

  it('reports where the route holds the payment, along with its id', async () => {
    const { request, onIntentSubmitted, signer } = setup()
    const escrow = {
      chainId: baseSepolia.id,
      portal: '0xec000769a73b70e16f361a442292500b3bcf4a85',
      intentHash: `0x${'ab'.repeat(32)}`,
      refundableAt: 1_800_000_000_000,
    } as const
    vi.mocked(quoteL2Bridge).mockReturnValue(okAsync({ ...QUOTE, escrow }))

    await submitWarpTransaction({ request, signer })

    expect(onIntentSubmitted).toHaveBeenCalledWith(7n, escrow)
  })

  it('pays one that only delivers, with nothing to run on the target', async () => {
    const { wallet, request, signer } = setup()
    const bridge = {
      ...request,
      rhinestoneParams: { ...request.rhinestoneParams, calls: [] },
    }

    const result = await submitWarpTransaction({ request: bridge, signer })

    expect(result._unsafeUnwrap()).toBe(MOCK_TX_HASH)
    expect(quoteL2Bridge).toHaveBeenCalledWith(
      wallet,
      expect.objectContaining({ amountOut: 5_000_000n, calls: [] }),
    )
  })

  // The fee cap bounds the quote alone; checkout's figure is the consent.
  it('refuses a charge above what checkout showed, before signing', async () => {
    const { request, signer } = setup()

    const result = await submitWarpTransaction({
      request,
      signer: { ...signer, l2DisplayedCharge: 4_000_000n },
    })

    const error = result._unsafeUnwrapErr()
    expect(error).toBeInstanceOf(L2PaymentNotSentError)
    expect(error.message).toContain('5.012 USDC')
    expect(submitL2Bridge).not.toHaveBeenCalled()
  })

  it('refuses a charge above what checkout showed, before approving', async () => {
    const { source, request, signer } = setup()
    vi.mocked(quoteL2Bridge).mockReturnValue(okAsync(UNAPPROVED_QUOTE))

    const result = await submitWarpTransaction({
      request,
      signer: { ...signer, l2DisplayedCharge: 4_000_000n },
    })

    expect(result._unsafeUnwrapErr()).toBeInstanceOf(L2PaymentNotSentError)
    expect(source.ensureAllowance).not.toHaveBeenCalled()
  })

  it('signs a charge within drift of what checkout showed', async () => {
    const { request, signer } = setup()

    const result = await submitWarpTransaction({
      request,
      signer: { ...signer, l2DisplayedCharge: QUOTE.amountIn },
    })

    expect(result._unsafeUnwrap()).toBe(MOCK_TX_HASH)
    expect(submitL2Bridge).toHaveBeenCalled()
  })

  // The orchestrator may have it, so the id must reach whoever settles it.
  it('reports an unconfirmed submission as sent, with its id', async () => {
    const { request, onIntentSubmitted, signer } = setup()
    vi.mocked(submitL2Bridge).mockReturnValue(
      errAsync(
        new L2BridgeUnconfirmedError({
          message: 'The payment was sent, but not confirmed.',
          intentId: 77n,
        }),
      ),
    )

    const result = await submitWarpTransaction({ request, signer })

    const error = result._unsafeUnwrapErr()
    expect(error).toBeInstanceOf(TransactionSubmissionError)
    expect(error).not.toBeInstanceOf(L2PaymentNotSentError)
    expect(onIntentSubmitted).toHaveBeenCalledWith(77n)
  })

  it('needs exactly one token request', async () => {
    const { source, signer } = setup()

    const result = await submitWarpTransaction({
      request: createRhinestoneRequest(),
      signer,
    })

    expect(result._unsafeUnwrapErr()).toBeInstanceOf(L2PaymentNotSentError)
    expect(source.ensureAllowance).not.toHaveBeenCalled()
  })

  it('does not ask for a signature when the quote is refused', async () => {
    const { request, signer } = setup()
    const refusal = new L2BridgeRejectedError({ message: 'Refused' })
    vi.mocked(quoteL2Bridge).mockReturnValue(errAsync(refusal))

    const result = await submitWarpTransaction({ request, signer })

    const error = result._unsafeUnwrapErr()
    expect(error).toBeInstanceOf(L2PaymentNotSentError)
    expect((error.cause as Error).cause).toBe(refusal)
    expect(submitL2Bridge).not.toHaveBeenCalled()
  })

  // A wallet can reject with a bare object, which says nothing as a cause.
  it('names the step and the reason in what it reports', async () => {
    const { source, request, signer } = setup()
    source.getAccount.mockReturnValueOnce(
      errAsync(
        new Error('The wallet did not respond.', {
          cause: { code: -32603, message: 'nope' },
        }),
      ),
    )

    const error = (
      await submitWarpTransaction({ request, signer })
    )._unsafeUnwrapErr()

    expect(error).toBeInstanceOf(L2PaymentNotSentError)
    expect(error.message).toBe(
      'Failed to submit transaction: Could not reach the wallet on Base Sepolia: The wallet did not respond. nope',
    )
  })

  // Wallets reject with bare, sometimes circular, objects that have no message.
  it('reports a reason that has no message', async () => {
    const { request, signer } = setup()
    const reason: Record<string, unknown> = { code: 4100 }
    reason.self = reason
    vi.mocked(submitL2Bridge).mockReturnValue(
      errAsync(
        new L2BridgeSubmitError({
          message: 'The payment was not signed.',
          cause: reason,
        }),
      ),
    )

    const error = (
      await submitWarpTransaction({ request, signer })
    )._unsafeUnwrapErr()

    expect(error.message).toBe(
      'Failed to submit transaction: Could not sign the payment on Base Sepolia: The payment was not signed. {"code":4100}',
    )
  })

  it('says so when the wallet gives no reason at all', async () => {
    const { source, request, signer } = setup()
    const reason: Record<string, unknown> = {}
    reason.self = reason
    source.getAccount.mockReturnValueOnce(errAsync(reason as never))

    const error = (
      await submitWarpTransaction({ request, signer })
    )._unsafeUnwrapErr()

    expect(error.message).toBe(
      'Failed to submit transaction: Could not reach the wallet on Base Sepolia: no reason was given',
    )
  })

  it("reports the wallet's own reason under a refused signature", async () => {
    const { request, signer } = setup()
    vi.mocked(submitL2Bridge).mockReturnValue(
      errAsync(
        new L2BridgeSubmitError({
          message: 'The payment was not signed.',
          cause: new Error('Chain 84532 is not added to the wallet'),
        }),
      ),
    )

    const error = (
      await submitWarpTransaction({ request, signer })
    )._unsafeUnwrapErr()

    expect(error.message).toBe(
      'Failed to submit transaction: Could not sign the payment on Base Sepolia: The payment was not signed. Chain 84532 is not added to the wallet',
    )
  })

  it('approves Permit2 when the quote has no permit, then signs a fresh quote', async () => {
    const { wallet, source, request, signer } = setup()
    const fresh = { ...QUOTE, amountIn: 5_013_000n }
    vi.mocked(quoteL2Bridge)
      .mockReturnValueOnce(okAsync(UNAPPROVED_QUOTE))
      .mockReturnValueOnce(okAsync(fresh))

    const result = await submitWarpTransaction({ request, signer })

    expect(result._unsafeUnwrap()).toBe(MOCK_TX_HASH)
    // The fee cap's worth on top, so any route the validator accepts is allowed.
    expect(source.ensureAllowance).toHaveBeenCalledWith(6_000_000n)
    expect(submitL2Bridge).toHaveBeenCalledWith(wallet, fresh)
  })

  // The orchestrator's node may not see the approval yet; that intent would fail at claim.
  it('refuses a fresh quote that still asks for the approval, without signing', async () => {
    const { source, request, signer } = setup()
    vi.mocked(quoteL2Bridge).mockReturnValue(okAsync(UNAPPROVED_QUOTE))

    const result = await submitWarpTransaction({ request, signer })

    expect(result._unsafeUnwrapErr()).toBeInstanceOf(L2PaymentNotSentError)
    expect(source.ensureAllowance).toHaveBeenCalledOnce()
    expect(submitL2Bridge).not.toHaveBeenCalled()
  })

  it('reports a failed approval as never sent, without signing', async () => {
    const { source, request, signer } = setup()
    vi.mocked(quoteL2Bridge).mockReturnValue(okAsync(UNAPPROVED_QUOTE))
    source.ensureAllowance.mockRejectedValueOnce(
      new Error('insufficient funds for gas'),
    )

    const result = await submitWarpTransaction({ request, signer })

    expect(result._unsafeUnwrapErr()).toBeInstanceOf(L2PaymentNotSentError)
    expect(submitL2Bridge).not.toHaveBeenCalled()
  })

  // Submitted, so it may still fill: the caller checks the chain instead.
  it('reports a fill it lost track of as sent', async () => {
    const { wallet, request, signer } = setup()
    wallet.waitForExecution.mockRejectedValueOnce(new Error('timed out'))

    const error = (
      await submitWarpTransaction({ request, signer })
    )._unsafeUnwrapErr()

    expect(error).toBeInstanceOf(TransactionSubmissionError)
    expect(error).not.toBeInstanceOf(L2PaymentNotSentError)
  })
})

describe('warp intents through the transaction machine', () => {
  afterEach(() => {
    transactionManager.clear()
  })

  const publicClient = {
    waitForTransactionReceipt: async ({ hash }: { hash: Hash }) => ({
      status: 'success',
      transactionHash: hash,
      blockNumber: 1n,
    }),
  } as unknown as PublicClient

  // The relayer's gas price rose after the quote: the orchestrator refuses the
  // fill and marks it non-retryable, though a fresh quote prices it again.
  it('re-quotes an intent whose gas refund the gas price outgrew', async () => {
    const signer = createMockSigner()
    const account = vi.mocked(signer.account)
    account.submitTransaction.mockRejectedValueOnce(
      Object.assign(new Error('Simulation failed: ExcessiveGasRefund()'), {
        errorType: 'Bad Request',
        statusCode: 400,
        context: {
          category: 'EXECUTION_FAILED',
          errorName: 'ExcessiveGasRefund()',
          retryable: false,
        },
      }),
    )

    const txId = transactionManager.startTransaction(
      { type: 'custom', request: createRhinestoneRequest() },
      signer,
      { id: 'tx-warp-requote', publicClient, retryDelay: 1 },
    )

    await expect(waitForTransaction(txId)).resolves.toMatchObject({
      hash: MOCK_TX_HASH,
    })
    expect(account.prepareTransaction).toHaveBeenCalledTimes(2)
  })
})
