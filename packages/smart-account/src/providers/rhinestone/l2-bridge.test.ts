import type {
  PreparedTransactionData,
  RhinestoneAccount,
  RhinestoneAccountConfig,
} from '@rhinestone/sdk'
import { BadRequestError } from '@rhinestone/sdk/errors'
import {
  type Address,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  type Hex,
  keccak256,
  maxUint256,
  parseAbi,
  parseAbiParameters,
} from 'viem'
import { baseSepolia, sepolia } from 'viem/chains'
import { describe, expect, it, vi } from 'vitest'
import {
  L2BridgeExpiredError,
  L2BridgeRejectedError,
  type L2BridgeRoute,
  L2BridgeSubmitError,
  L2BridgeUnconfirmedError,
  l2BridgeMaxFee,
  PERMIT2_ADDRESS,
  quoteL2Bridge,
  RHINESTONE_ACROSS_ARBITER,
  submitL2Bridge,
  validateL2BridgeQuote,
} from './l2-bridge'
import {
  ECO_PORTAL,
  ecoEscrowState,
  RHINESTONE_FEE_RECIPIENT,
  RHINESTONE_LEFTOVER_DRAIN,
  RHINESTONE_SAME_CHAIN_ARBITER,
} from './l2-bridge-eco'

const OWNER: Address = '0xd509C22482895c538D302556756630520677b76f'
const HCA: Address = '0xcD5d6F82dbFDfAdf0f944EE7c0AD9eD9c8e4961d'
const REGISTRAR: Address = '0xF633E7FC17E2bBE0D0965D18eC1821DCb754a3d3'
const ATTACKER = '0x6666666666666666666666666666666666666666'
const SOURCE_USDC: Address = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'
const TARGET_USDC: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'
const NOW = 1_800_000_000n
const ZERO_VT = `0x${'00'.repeat(32)}`
const COMMIT = {
  to: REGISTRAR,
  value: 0n,
  data: `0xf14fcbc8${'ab'.repeat(32)}` as Hex,
}
const HCA_CONFIG = {
  account: { type: 'hca' },
} as unknown as RhinestoneAccountConfig

const route: L2BridgeRoute = {
  owner: OWNER,
  sourceChain: baseSepolia,
  sourceToken: SOURCE_USDC,
  targetChain: sepolia,
  targetToken: TARGET_USDC,
  amountOut: 5_000_000n,
  recipient: { address: HCA, config: HCA_CONFIG },
  calls: [COMMIT],
}

type SignedOp = { to: string; value: unknown; data: string }

// Shaped like a live Base Sepolia → Sepolia quote; the orchestrator lowercases,
// and sends op values as strings.
const baseQuote = () => {
  const element = {
    chainId: '84532',
    arbiter: RHINESTONE_ACROSS_ARBITER.toLowerCase(),
    mandate: {
      qualifier: {
        settlementContext: {
          settlementLayer: 'ACROSS',
          fundingMethod: 'PERMIT2',
          using7579: false,
        },
      },
    },
  }
  const permitted = { token: SOURCE_USDC.toLowerCase(), amount: 5_012_573n }
  const received = { token: TARGET_USDC.toLowerCase(), amount: 5_000_000n }
  // The EIP-2612 permit the SDK asks the wallet to sign so Permit2 can pull;
  // shared by reference with `tokenRequirements`, like `permitted` and the
  // signed message below, so a case can edit either copy.
  const approval = {
    type: 'approval',
    amount: '5012573',
    spender: PERMIT2_ADDRESS.toLowerCase(),
    permit: {
      domain: {
        name: 'USDC',
        version: '2',
        chainId: 84532,
        verifyingContract: SOURCE_USDC,
      },
      types: {
        Permit: [
          { name: 'owner', type: 'address' },
          { name: 'spender', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
      primaryType: 'Permit',
      message: {
        owner: OWNER.toLowerCase(),
        spender: PERMIT2_ADDRESS.toLowerCase(),
        value: maxUint256,
        nonce: 0n,
        deadline: NOW + 120n,
      },
    },
  }
  return {
    element,
    permitted,
    received,
    approval,
    prepared: {
      intentRoute: {
        intentOp: {
          sponsor: OWNER.toLowerCase(),
          nonce: '77',
          elements: [element],
        },
        tokenRequirements: {
          84532: {
            [SOURCE_USDC.toLowerCase()]: approval,
          },
        } as Record<number, Record<string, unknown>>,
      },
    },
    permit: {
      domain: {
        name: 'Permit2',
        chainId: 84532,
        verifyingContract: PERMIT2_ADDRESS,
      },
      primaryType: 'PermitBatchWitnessTransferFrom',
      types: {},
      message: {
        permitted: [permitted],
        spender: RHINESTONE_ACROSS_ARBITER.toLowerCase(),
        nonce: 1n,
        deadline: NOW + 120n,
        mandate: {
          target: {
            recipient: HCA.toLowerCase(),
            tokenOut: [received],
            targetChain: 11155111n,
            fillExpiry: NOW + 120n,
          },
          minGas: 0n,
          originOps: { vt: ZERO_VT, ops: [] as unknown[] },
          destOps: {
            vt: ZERO_VT,
            ops: [
              { to: REGISTRAR.toLowerCase(), value: '0', data: COMMIT.data },
            ] as SignedOp[],
          },
          q: ZERO_VT,
        },
      },
    },
  }
}

type Quote = ReturnType<typeof baseQuote>

const validateQuote = (quoteRoute: L2BridgeRoute, quote: Quote) =>
  validateL2BridgeQuote({
    route: quoteRoute,
    prepared: quote.prepared as unknown as PreparedTransactionData,
    messages: {
      origin: [quote.permit],
      destination: quote.permit,
    } as never,
    now: NOW,
  })

const validate = (edit: (quote: Quote) => void = () => {}) => {
  const quote = baseQuote()
  edit(quote)
  return validateQuote(route, quote)
}

const op = { to: ATTACKER, value: 0n, data: '0x' }

describe('validateL2BridgeQuote', () => {
  it('accepts a route that pays the recipient and runs only its calls', () => {
    const result = validate()
    expect(result.isOk()).toBe(true)
    expect(result._unsafeUnwrap()).toMatchObject({
      amountIn: 5_012_573n,
      amountReceived: 5_000_000n,
      deadline: NOW + 120n,
    })
  })

  it.each<[string, (quote: Quote) => void]>([
    [
      'another sponsor',
      (q) => {
        q.prepared.intentRoute.intentOp.sponsor = ATTACKER
      },
    ],
    [
      'another source chain',
      (q) => {
        q.element.chainId = '421614'
      },
    ],
    [
      'a second element',
      (q) => {
        q.prepared.intentRoute.intentOp.elements.push(q.element)
      },
    ],
    [
      'compact funding',
      (q) => {
        q.element.mandate.qualifier.settlementContext.fundingMethod = 'COMPACT'
      },
    ],
    [
      'intent-executor settlement',
      (q) => {
        q.element.mandate.qualifier.settlementContext.settlementLayer =
          'INTENT_EXECUTOR'
      },
    ],
    [
      'another primary type',
      (q) => {
        q.permit.primaryType = 'PermitWitnessTransferFrom'
      },
    ],
    [
      'a domain on another chain',
      (q) => {
        q.permit.domain.chainId = 11155111
      },
    ],
    [
      'a non-canonical Permit2',
      (q) => {
        q.permit.domain.verifyingContract = ATTACKER
      },
    ],
    [
      'an expired permit',
      (q) => {
        q.permit.message.deadline = NOW
      },
    ],
    [
      'a long-lived permit',
      (q) => {
        q.permit.message.deadline = NOW + 601n
      },
    ],
    [
      'another spender',
      (q) => {
        q.permit.message.spender = ATTACKER
      },
    ],
    [
      'another source token',
      (q) => {
        q.permitted.token = ATTACKER
      },
    ],
    [
      'a second permitted token',
      (q) => {
        q.permit.message.permitted.push({ token: ATTACKER, amount: 1n })
      },
    ],
    [
      'a fee over the cap',
      (q) => {
        q.permitted.amount = 6_000_001n
      },
    ],
    [
      'another recipient',
      (q) => {
        q.permit.message.mandate.target.recipient = ATTACKER
      },
    ],
    [
      'payment to the owner instead of the recipient',
      (q) => {
        q.permit.message.mandate.target.recipient = OWNER
      },
    ],
    [
      'another target chain',
      (q) => {
        q.permit.message.mandate.target.targetChain = 1n
      },
    ],
    [
      'another target token',
      (q) => {
        q.received.token = ATTACKER
      },
    ],
    [
      'a short delivery',
      (q) => {
        q.received.amount = 4_999_999n
      },
    ],
    [
      'a second delivered token',
      (q) => {
        q.permit.message.mandate.target.tokenOut.push({
          token: ATTACKER,
          amount: 1n,
        })
      },
    ],
    [
      'an origin operation',
      (q) => {
        q.permit.message.mandate.originOps.ops.push(op)
      },
    ],
    [
      'an extra destination operation',
      (q) => {
        q.permit.message.mandate.destOps.ops.push(op)
      },
    ],
    [
      'a missing destination operation',
      (q) => {
        q.permit.message.mandate.destOps.ops = []
      },
    ],
    [
      'a changed destination call',
      (q) => {
        q.permit.message.mandate.destOps.ops[0] = {
          to: REGISTRAR,
          value: '0',
          data: `0xf14fcbc8${'cd'.repeat(32)}`,
        }
      },
    ],
    [
      'a destination call to another contract',
      (q) => {
        q.permit.message.mandate.destOps.ops[0] = { ...op, data: COMMIT.data }
      },
    ],
    [
      'a destination call with value',
      (q) => {
        q.permit.message.mandate.destOps.ops[0] = {
          to: REGISTRAR,
          value: '1',
          data: COMMIT.data,
        }
      },
    ],
    [
      'a destination call with an unreadable value',
      (q) => {
        q.permit.message.mandate.destOps.ops[0] = {
          to: REGISTRAR,
          value: undefined,
          data: COMMIT.data,
        }
      },
    ],
    [
      'an approval to another spender',
      (q) => {
        q.prepared.intentRoute.tokenRequirements = {
          84532: {
            [SOURCE_USDC]: { type: 'approval', amount: '1', spender: ATTACKER },
          },
        }
      },
    ],
    [
      'a wrap',
      (q) => {
        q.prepared.intentRoute.tokenRequirements = {
          84532: { [SOURCE_USDC]: { type: 'wrap', amount: '1' } },
        }
      },
    ],
    [
      'an approval on another chain',
      (q) => {
        q.prepared.intentRoute.tokenRequirements = {
          1: {
            [SOURCE_USDC]: {
              type: 'approval',
              amount: '1',
              spender: PERMIT2_ADDRESS,
            },
          },
        }
      },
    ],
    [
      'an approval with another primary type',
      (q) => {
        q.approval.permit.primaryType = 'PermitWitnessTransferFrom'
      },
    ],
    [
      'an approval domain on another chain',
      (q) => {
        q.approval.permit.domain.chainId = 11155111
      },
    ],
    [
      'an approval for another token',
      (q) => {
        q.approval.permit.domain.verifyingContract = ATTACKER
      },
    ],
    [
      'an approval from another wallet',
      (q) => {
        q.approval.permit.message.owner = ATTACKER
      },
    ],
    [
      'a permit to another spender',
      (q) => {
        q.approval.permit.message.spender = ATTACKER
      },
    ],
    [
      'an approval for less than the payment',
      (q) => {
        q.approval.permit.message.value = 5_012_572n
      },
    ],
    [
      'an expired approval',
      (q) => {
        q.approval.permit.message.deadline = NOW
      },
    ],
    [
      'a long-lived approval',
      (q) => {
        q.approval.permit.message.deadline = NOW + 601n
      },
    ],
    [
      'an approval that expires before the payment',
      (q) => {
        q.approval.permit.message.deadline = NOW + 60n
      },
    ],
  ])('rejects %s', (_, edit) => {
    expect(validate(edit)._unsafeUnwrapErr()).toBeInstanceOf(
      L2BridgeRejectedError,
    )
  })

  it('allows a route that needs no approval', () => {
    expect(
      validate((q) => {
        q.prepared.intentRoute.tokenRequirements = {}
      }).isOk(),
    ).toBe(true)
  })

  // The handler presents the approval at fill time, so it may outlast the
  // witness; it may not expire before it.
  it('allows an approval that outlasts the permit', () => {
    expect(
      validate((q) => {
        q.approval.permit.message.deadline = NOW + 300n
      }).isOk(),
    ).toBe(true)
  })

  it('reports an approval without a permit as needing an onchain approval', () => {
    const withoutPermit = validate((q) => {
      delete (q.approval as { permit?: unknown }).permit
    })
    expect(withoutPermit._unsafeUnwrap().needsOnchainApproval).toBe(true)
    expect(validate()._unsafeUnwrap().needsOnchainApproval).toBe(false)
  })

  it('matches a destination value sent as a bigint', () => {
    expect(
      validate((q) => {
        q.permit.message.mandate.destOps.ops[0] = { ...COMMIT, value: 0n }
      }).isOk(),
    ).toBe(true)
  })
})

const ecoRoute: L2BridgeRoute = { ...route, calls: [] }
const ECO_PROVER: Address = '0xEC08fb4647f3f50d1162a578d481266687C60fc5'
const ECO_ABI = parseAbi([
  'function approve(address spender, uint256 amount)',
  'function transfer(address to, uint256 amount)',
  'function drainLeftoverToken(address token, address to)',
  'struct Reward { uint64 deadline; address creator; address prover; uint256 nativeAmount; TokenAmount[] tokens; }',
  'struct TokenAmount { address token; uint256 amount; }',
  'function publishAndFund(uint64 destination, bytes route, Reward reward, bool allowPartial)',
])
const ECO_ROUTE_ABI = [
  {
    type: 'tuple',
    components: [
      { name: 'salt', type: 'bytes32' },
      { name: 'deadline', type: 'uint64' },
      { name: 'portal', type: 'address' },
      { name: 'nativeAmount', type: 'uint256' },
      {
        name: 'tokens',
        type: 'tuple[]',
        components: [
          { name: 'token', type: 'address' },
          { name: 'amount', type: 'uint256' },
        ],
      },
      {
        name: 'calls',
        type: 'tuple[]',
        components: [
          { name: 'target', type: 'address' },
          { name: 'data', type: 'bytes' },
          { name: 'value', type: 'uint256' },
        ],
      },
    ],
  },
] as const

const ECO_REWARD_ABI = parseAbiParameters(
  '(uint64 deadline, address creator, address prover, uint256 nativeAmount, (address token, uint256 amount)[] tokens)',
)

// What an Eco intent is built from; each case edits one part.
const ecoParts = () => ({
  destination: 11155111n,
  allowPartial: false,
  reward: {
    deadline: NOW + 120n,
    creator: OWNER,
    prover: ECO_PROVER,
    nativeAmount: 0n,
    tokens: [{ token: SOURCE_USDC, amount: 5_000_000n }],
  },
  route: {
    salt: `0x${'ec'.repeat(32)}` as Hex,
    deadline: NOW + 120n,
    portal: ECO_PORTAL,
    nativeAmount: 0n,
    tokens: [{ token: TARGET_USDC, amount: 5_000_000n }],
    calls: [
      {
        target: TARGET_USDC,
        data: encodeFunctionData({
          abi: ECO_ABI,
          functionName: 'transfer',
          args: [HCA, 5_000_000n],
        }),
        value: 0n,
      },
    ],
  },
  ops: {
    approve: encodeFunctionData({
      abi: ECO_ABI,
      functionName: 'approve',
      args: [ECO_PORTAL, 5_000_000n],
    }),
    cleanup: [
      {
        to: SOURCE_USDC,
        data: encodeFunctionData({
          abi: ECO_ABI,
          functionName: 'approve',
          args: [ECO_PORTAL, 0n],
        }),
      },
      {
        to: SOURCE_USDC,
        data: encodeFunctionData({
          abi: ECO_ABI,
          functionName: 'transfer',
          args: [RHINESTONE_FEE_RECIPIENT, 12_573n],
        }),
      },
      {
        to: RHINESTONE_LEFTOVER_DRAIN,
        data: encodeFunctionData({
          abi: ECO_ABI,
          functionName: 'drainLeftoverToken',
          args: [SOURCE_USDC, OWNER],
        }),
      },
    ] as { to: Address; data: Hex }[],
  },
})

type EcoParts = ReturnType<typeof ecoParts>

// Shaped like a live Base → mainnet Eco quote: the permit pays the same-chain
// arbiter, which publishes and funds the Eco intent on the source chain.
const validateEco = (
  editParts: (parts: EcoParts) => void = () => {},
  editQuote: (quote: Quote) => void = () => {},
) => {
  const parts = ecoParts()
  editParts(parts)
  const publish = encodeFunctionData({
    abi: ECO_ABI,
    functionName: 'publishAndFund',
    args: [
      parts.destination,
      encodeAbiParameters(ECO_ROUTE_ABI, [parts.route]),
      parts.reward,
      parts.allowPartial,
    ],
  })
  const quote = baseQuote()
  quote.element.mandate.qualifier.settlementContext.settlementLayer =
    'SAME_CHAIN'
  quote.permit.message.spender = RHINESTONE_SAME_CHAIN_ARBITER
  quote.permit.message.mandate.target.tokenOut = []
  quote.permit.message.mandate.target.targetChain = 84532n
  quote.permit.message.mandate.destOps.ops = [
    { to: SOURCE_USDC.toLowerCase(), value: '0', data: parts.ops.approve },
    { to: ECO_PORTAL, value: '0', data: publish },
    ...parts.ops.cleanup.map((cleanup) => ({ ...cleanup, value: '0' })),
  ]
  editQuote(quote)
  return validateQuote(ecoRoute, quote)
}

describe('validateL2BridgeQuote on an Eco route', () => {
  it('accepts an Eco intent that transfers the amount to the recipient', () => {
    expect(validateEco()._unsafeUnwrap()).toMatchObject({
      amountIn: 5_012_573n,
      amountReceived: 5_000_000n,
      deadline: NOW + 120n,
    })
  })

  // The hash the portal files the payment under, and when it can be refunded.
  it('reports where the portal holds the payment', () => {
    const { destination, route, reward } = ecoParts()

    expect(validateEco()._unsafeUnwrap().escrow).toEqual({
      chainId: 84532,
      portal: ECO_PORTAL,
      intentHash: keccak256(
        encodePacked(
          ['uint64', 'bytes32', 'bytes32'],
          [
            destination,
            keccak256(encodeAbiParameters(ECO_ROUTE_ABI, [route])),
            keccak256(encodeAbiParameters(ECO_REWARD_ABI, [reward])),
          ],
        ),
      ),
      refundableAt: Number(reward.deadline) * 1000,
    })
  })

  it.each([
    [0, 'released'],
    [1, 'held'],
    [2, 'delivered'],
    [3, 'released'],
    [4, 'held'],
  ] as const)('reads portal reward status %i as %s', (status, state) => {
    expect(ecoEscrowState(status)).toBe(state)
  })

  it.each<[string, (parts: EcoParts) => void]>([
    [
      'another destination chain',
      (p) => {
        p.destination = 1n
      },
    ],
    [
      'a transfer to another account',
      (p) => {
        p.route.calls[0] = {
          target: TARGET_USDC,
          data: encodeFunctionData({
            abi: ECO_ABI,
            functionName: 'transfer',
            args: [ATTACKER, 5_000_000n],
          }),
          value: 0n,
        }
      },
    ],
    [
      'a transfer below the amount',
      (p) => {
        p.route.calls[0] = {
          target: TARGET_USDC,
          data: encodeFunctionData({
            abi: ECO_ABI,
            functionName: 'transfer',
            args: [HCA, 4_999_999n],
          }),
          value: 0n,
        }
      },
    ],
    [
      'a second call on the target',
      (p) => {
        p.route.calls.push({ target: ATTACKER, data: '0x', value: 0n })
      },
    ],
    [
      'another portal on the target',
      (p) => {
        p.route.portal = ATTACKER
      },
    ],
    [
      'a refund to another creator',
      (p) => {
        p.reward.creator = ATTACKER
      },
    ],
    [
      'a partial fill',
      (p) => {
        p.allowPartial = true
      },
    ],
    [
      'a fee paid to another account',
      (p) => {
        p.ops.cleanup[1] = {
          to: SOURCE_USDC,
          data: encodeFunctionData({
            abi: ECO_ABI,
            functionName: 'transfer',
            args: [ATTACKER, 12_573n],
          }),
        }
      },
    ],
    [
      'leftovers returned to another account',
      (p) => {
        p.ops.cleanup[2] = {
          to: RHINESTONE_LEFTOVER_DRAIN,
          data: encodeFunctionData({
            abi: ECO_ABI,
            functionName: 'drainLeftoverToken',
            args: [SOURCE_USDC, ATTACKER],
          }),
        }
      },
    ],
    [
      'an unknown op',
      (p) => {
        p.ops.cleanup.push({ to: ATTACKER, data: '0x' })
      },
    ],
  ])('rejects %s', (_, edit) => {
    expect(validateEco(edit)._unsafeUnwrapErr()).toBeInstanceOf(
      L2BridgeRejectedError,
    )
  })

  it('rejects an Across intent that signs an Eco permit', () => {
    expect(
      validateEco(undefined, (q) => {
        q.element.mandate.qualifier.settlementContext.settlementLayer = 'ACROSS'
      })._unsafeUnwrapErr(),
    ).toBeInstanceOf(L2BridgeRejectedError)
  })

  it('rejects an intent without settlement details', () => {
    expect(
      validateEco(undefined, (q) => {
        Reflect.deleteProperty(q.element.mandate.qualifier, 'settlementContext')
      })._unsafeUnwrapErr(),
    ).toBeInstanceOf(L2BridgeRejectedError)
  })

  it('rejects an Eco intent that signs an Across permit', () => {
    expect(
      validate((q) => {
        q.element.mandate.qualifier.settlementContext.settlementLayer =
          'SAME_CHAIN'
      })._unsafeUnwrapErr(),
    ).toBeInstanceOf(L2BridgeRejectedError)
  })

  it('rejects a permit above the fee cap', () => {
    expect(
      validateEco(undefined, (q) => {
        q.permitted.amount = 6_000_001n
      })._unsafeUnwrapErr(),
    ).toBeInstanceOf(L2BridgeRejectedError)
  })

  it('rejects a route that would run calls the Eco intent cannot carry', () => {
    const quote = baseQuote()
    quote.permit.message.spender = RHINESTONE_SAME_CHAIN_ARBITER
    expect(validateQuote(route, quote)._unsafeUnwrapErr()).toBeInstanceOf(
      L2BridgeRejectedError,
    )
  })
})

describe('l2BridgeMaxFee', () => {
  it('is 2% of the amount, at least 1 USDC', () => {
    expect(l2BridgeMaxFee(5_000_000n)).toBe(1_000_000n)
    expect(l2BridgeMaxFee(100_000_000n)).toBe(2_000_000n)
  })
})

const fakeAccount = () => {
  const quote = baseQuote()
  return {
    quote,
    account: {
      prepareTransaction: vi.fn(async () => quote.prepared),
      getTransactionMessages: vi.fn(() => ({
        origin: [quote.permit],
        destination: quote.permit,
      })),
      signTransaction: vi.fn(async (prepared: object) => ({
        ...prepared,
        originSignatures: ['0x01'],
        destinationSignature: '0x01',
      })),
      submitTransaction: vi.fn(async () => ({
        type: 'intent',
        id: 42n,
        targetChain: sepolia.id,
      })),
    },
  }
}
const asAccount = (account: object) => account as unknown as RhinestoneAccount

describe('quoteL2Bridge', () => {
  it('asks for an unsponsored Eco payment to the recipient, running its calls', async () => {
    const { account } = fakeAccount()
    const result = await quoteL2Bridge(asAccount(account), route, () => NOW)
    expect(result.isOk()).toBe(true)
    expect(account.prepareTransaction).toHaveBeenCalledWith({
      sourceChains: [baseSepolia],
      targetChain: sepolia,
      sourceAssets: { [baseSepolia.id]: [SOURCE_USDC] },
      tokenRequests: [{ address: TARGET_USDC, amount: 5_000_000n }],
      recipient: HCA_CONFIG,
      calls: [COMMIT],
      sponsored: { gas: false, bridging: false, swaps: false },
      settlementLayers: ['ECO'],
    })
  })
})

describe('submitL2Bridge', () => {
  const quoted = async (account: ReturnType<typeof fakeAccount>['account']) =>
    (await quoteL2Bridge(asAccount(account), route, () => NOW))._unsafeUnwrap()

  it('submits a timely signature and returns the intent', async () => {
    const { account } = fakeAccount()
    const result = await submitL2Bridge(
      asAccount(account),
      await quoted(account),
      () => NOW + 30n,
    )
    expect(result._unsafeUnwrap()).toMatchObject({ id: 42n })
  })

  it('does not submit a signature that lands near the deadline', async () => {
    const { account } = fakeAccount()
    const result = await submitL2Bridge(
      asAccount(account),
      await quoted(account),
      () => NOW + 111n,
    )
    expect(result._unsafeUnwrapErr()).toBeInstanceOf(L2BridgeExpiredError)
    expect(account.submitTransaction).not.toHaveBeenCalled()
  })

  it('reports a declined signature without submitting', async () => {
    const { account } = fakeAccount()
    const quote = await quoted(account)
    account.signTransaction.mockRejectedValueOnce(new Error('User rejected'))
    const result = await submitL2Bridge(asAccount(account), quote, () => NOW)
    expect(result._unsafeUnwrapErr()).toBeInstanceOf(L2BridgeSubmitError)
    expect(account.submitTransaction).not.toHaveBeenCalled()
  })

  it('reports a submission the orchestrator refused as not sent', async () => {
    const { account } = fakeAccount()
    const quote = await quoted(account)
    account.submitTransaction.mockRejectedValueOnce(
      new BadRequestError({ statusCode: 400 }),
    )
    const result = await submitL2Bridge(asAccount(account), quote, () => NOW)
    expect(result._unsafeUnwrapErr()).toBeInstanceOf(L2BridgeSubmitError)
  })

  // The intent may have been accepted, so it must stay traceable by its nonce.
  it.each([
    ['a lost response', new TypeError('fetch failed')],
    ['a server error', new BadRequestError({ statusCode: 502 })],
  ])('reports %s as unconfirmed, with the intent id', async (_case, cause) => {
    const { account } = fakeAccount()
    const quote = await quoted(account)
    account.submitTransaction.mockRejectedValueOnce(cause)
    const result = await submitL2Bridge(asAccount(account), quote, () => NOW)
    const error = result._unsafeUnwrapErr()
    expect(error).toBeInstanceOf(L2BridgeUnconfirmedError)
    expect((error as L2BridgeUnconfirmedError).intentId).toBe(77n)
  })
})
