/**
 * Move the wallet's USDC on an L2 to a smart account on the target chain: the
 * wallet signs one Permit2 witness transfer on the L2, and Eco (or Across)
 * delivers it. Any calls run from the bridge's handler on the target, not from
 * the recipient, so the recipient's own calls must follow as its own intents;
 * an Eco route carries none.
 */

import { ResultFn, TaggedError } from '@ens-apps/utils/neverthrow'
import type {
  IntentRoute,
  PreparedTransactionData,
  RhinestoneAccount,
  RhinestoneAccountConfig,
} from '@rhinestone/sdk'
import { OrchestratorError } from '@rhinestone/sdk/errors'
import {
  err,
  fromPromise,
  fromThrowable,
  ok,
  type Result,
  type ResultAsync,
} from 'neverthrow'
import {
  type Account,
  type Address,
  type Chain,
  decodeAbiParameters,
  decodeFunctionData,
  type Hex,
  isAddress,
  isAddressEqual,
  isHex,
  parseAbi,
  type TypedDataDefinition,
} from 'viem'
import type { RhinestoneAuth } from './auth'
import type { Call } from './registration-calls'
import { createRhinestoneSdk } from './sdk'

/** Canonical Permit2, the only spender a source token is approved for. */
export const PERMIT2_ADDRESS: Address =
  '0x000000000022D473030F116dDEE9F6B43aC78BA3'

/**
 * Rhinestone's Across arbiter, at this address on every L2 source. Permit2 lets
 * the spender pick where the tokens go, so a permit for any other is refused.
 */
export const RHINESTONE_ACROSS_ARBITER: Address =
  '0xA162fabb9a0EeF2736485A587aAAB3d015e14224'

/** Rhinestone's same-chain arbiter, the permit's spender on an Eco route. */
export const RHINESTONE_SAME_CHAIN_ARBITER: Address =
  '0x000000000006e2569caf8ff021810790e0a0d740'

/** Eco's portal, at this address on the source and the target chain. */
export const ECO_PORTAL: Address = '0xec000769a73b70e16f361a442292500b3bcf4a85'

/** Where Rhinestone's same-chain arbiter sends its fee on an Eco route. */
export const RHINESTONE_FEE_RECIPIENT: Address =
  '0xfeebabe17996b3346cf80f04a1f072102a90cf09'

/** Rhinestone's helper that returns what is left of a token to the wallet. */
export const RHINESTONE_LEFTOVER_DRAIN: Address =
  '0x200fab4dea0388ff9056b3b61f82f981b1de0244'

const ECO_ABI = parseAbi([
  'function drainLeftoverToken(address token, address to)',
  'function approve(address spender, uint256 amount)',
  'function transfer(address to, uint256 amount)',
  'struct Reward { uint64 deadline; address creator; address prover; uint256 nativeAmount; TokenAmount[] tokens; }',
  'struct TokenAmount { address token; uint256 amount; }',
  'function publishAndFund(uint64 destination, bytes route, Reward reward, bool allowPartial)',
])

const ECO_ROUTE = [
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

// Quotes are issued for two minutes; one signable for longer is refused.
export const L2_BRIDGE_MAX_PERMIT_LIFETIME_S = 600n
// A signature this close to the deadline is not worth submitting.
const SUBMIT_MARGIN_S = 10n

const unixNow = (): bigint => BigInt(Math.floor(Date.now() / 1000))

/** The most a route may charge over what it delivers: 2%, at least 1 USDC. */
export function l2BridgeMaxFee(amountOut: bigint): bigint {
  const twoPercent = amountOut / 50n
  return twoPercent > 1_000_000n ? twoPercent : 1_000_000n
}

export type L2BridgeRoute = Readonly<{
  /** The wallet paying on the source chain. */
  owner: Address
  sourceChain: Chain
  sourceToken: Address
  targetChain: Chain
  targetToken: Address
  /** What must arrive on the target chain. */
  amountOut: bigint
  /** The smart account paid on the target; its config lets the SDK deploy it. */
  recipient: Readonly<{ address: Address; config: RhinestoneAccountConfig }>
  /** Run on the target by Across's handler, before `recipient` is paid. Eco takes none. */
  calls: readonly Call[]
}>

export type L2BridgeQuote = Readonly<{
  route: L2BridgeRoute
  prepared: PreparedTransactionData
  /** What the permit lets the arbiter take on the source chain. */
  amountIn: bigint
  /** What arrives on the target chain, at least `route.amountOut`. */
  amountReceived: bigint
  /** Unix seconds after which the permit is void. */
  deadline: bigint
  /** The Permit2 allowance comes with no permit to sign, so it takes an approve. */
  needsOnchainApproval: boolean
}>

/** The orchestrator could not quote the route. */
export class L2BridgeUnavailableError extends TaggedError(
  'L2BridgeUnavailableError',
)<{ message: string; cause?: unknown }> {}

/** The quoted route breaks a rule in `validateL2BridgeQuote`; nothing was signed. */
export class L2BridgeRejectedError extends TaggedError(
  'L2BridgeRejectedError',
)<{ message: string }> {}

/** The permit was signed too close to its deadline to submit. */
export class L2BridgeExpiredError extends TaggedError('L2BridgeExpiredError')<{
  message: string
}> {}

/** Signing or submitting failed, including a declined signature. */
export class L2BridgeSubmitError extends TaggedError('L2BridgeSubmitError')<{
  message: string
  cause?: unknown
}> {}

/**
 * The signed intent was submitted but no answer said whether it was accepted,
 * so it may still fill. `intentId` is its nonce, which the orchestrator also
 * looks intents up by.
 */
export class L2BridgeUnconfirmedError extends TaggedError(
  'L2BridgeUnconfirmedError',
)<{ message: string; cause?: unknown; intentId: bigint }> {}

// A 4xx is the orchestrator refusing it; anything else may have been accepted.
const isRefusal = (error: unknown) =>
  error instanceof OrchestratorError &&
  error.statusCode !== undefined &&
  error.statusCode < 500

/** An SDK account for the wallet itself, paying from `eoa` on the source chain. */
export function createL2BridgeAccount(params: {
  readonly eoa: Account
  readonly auth: RhinestoneAuth
  readonly endpointUrl?: string
  readonly rpcUrls: Readonly<Record<number, string>>
}): ResultAsync<RhinestoneAccount, L2BridgeUnavailableError> {
  return fromPromise(
    createRhinestoneSdk(params).createAccount({
      account: { type: 'eoa' },
      eoa: params.eoa,
    }),
    (cause) =>
      new L2BridgeUnavailableError({
        message: 'Could not set up the payment.',
        cause,
      }),
  )
}

/** Quote `route`, returning it only if every rule in `validateL2BridgeQuote` holds. */
export const quoteL2Bridge = ResultFn(async function* (
  account: RhinestoneAccount,
  route: L2BridgeRoute,
  now: () => bigint = unixNow,
) {
  const prepared = yield* fromPromise(
    account.prepareTransaction({
      sourceChains: [route.sourceChain],
      targetChain: route.targetChain,
      sourceAssets: { [route.sourceChain.id]: [route.sourceToken] },
      tokenRequests: [{ address: route.targetToken, amount: route.amountOut }],
      recipient: route.recipient.config,
      calls: [...route.calls],
      sponsored: { gas: false, bridging: false, swaps: false },
      // Only an Eco route passes `validateL2BridgeQuote`, so ask for one.
      settlementLayers: ['ECO'],
    }),
    (cause) =>
      new L2BridgeUnavailableError({
        message: `No route from ${route.sourceChain.name} is available.`,
        cause,
      }),
  )
  const messages = yield* fromThrowable(
    () => account.getTransactionMessages(prepared),
    () => new L2BridgeRejectedError({ message: 'Unreadable route.' }),
  )()
  return validateL2BridgeQuote({ route, prepared, messages, now: now() })
})

type TransactionMessages = ReturnType<
  RhinestoneAccount['getTransactionMessages']
>

type SignedOp = {
  readonly to: string
  readonly value: unknown
  readonly data: string
}

/** The Permit2 batch-witness transfer the SDK builds for an Across route. */
type BridgePermit = {
  readonly permitted: readonly {
    readonly token: string
    readonly amount: bigint
  }[]
  readonly spender: string
  readonly deadline: bigint
  readonly mandate: {
    readonly target: {
      readonly recipient: string
      readonly tokenOut: readonly {
        readonly token: string
        readonly amount: bigint
      }[]
      readonly targetChain: bigint
    }
    readonly originOps: { readonly ops: readonly unknown[] }
    readonly destOps: { readonly ops: readonly SignedOp[] }
  }
}

const sameAddress = (value: unknown, expected: Address): boolean =>
  typeof value === 'string' &&
  isAddress(value, { strict: false }) &&
  isAddressEqual(value, expected)

// Ops and permits come from the orchestrator's JSON, so a number may be a
// decimal string; anything else is unreadable rather than zero.
const toBigInt = (value: unknown): bigint | undefined => {
  if (
    typeof value !== 'bigint' &&
    typeof value !== 'string' &&
    typeof value !== 'number'
  ) {
    return undefined
  }
  try {
    return BigInt(value)
  } catch {
    return undefined
  }
}

const sameValue = (value: unknown, expected: bigint): boolean =>
  toBigInt(value) === expected

const atLeast = (value: unknown, minimum: bigint): boolean => {
  const amount = toBigInt(value)
  return amount !== undefined && amount >= minimum
}

const sameOp = (op: SignedOp | undefined, call: Call): boolean =>
  !!op &&
  sameAddress(op.to, call.to) &&
  sameValue(op.value, call.value) &&
  isHex(op.data) &&
  op.data.toLowerCase() === call.data.toLowerCase()

/**
 * Accept a prepared route only if what the wallet would sign moves the quoted
 * USDC from the owner on the source chain to the recipient on the target,
 * through Rhinestone's arbiter, running exactly the route's calls there:
 *
 * 1. the intent is the owner's;
 * 2. it has one element, on the source chain, funded from Permit2;
 * 3. the wallet signs one Permit2 batch-witness transfer on the source chain's
 *    canonical Permit2, open now and for at most 10 minutes;
 * 4. its spender is Rhinestone's Across arbiter (or its same-chain arbiter,
 *    for an Eco route, checked by `readEcoPermit`);
 * 5. it permits only the source token, at most `amountOut` plus the fee cap;
 * 6. it pays the recipient on the target chain;
 * 7. it delivers only the target token, at least `amountOut`;
 * 8. it runs nothing on the source chain, and only `calls`, in order, on the
 *    target;
 * 9. the only setup it asks for is a Permit2 allowance on the source token. If
 *    it comes with an EIP-2612 permit for the wallet to sign, that permit is
 *    the owner's, covers the transfer and stays open for as long as the
 *    transfer can fill.
 */
export function validateL2BridgeQuote(params: {
  readonly route: L2BridgeRoute
  readonly prepared: PreparedTransactionData
  readonly messages: TransactionMessages
  readonly now: bigint
}): Result<L2BridgeQuote, L2BridgeRejectedError> {
  const { route, prepared, messages, now } = params
  const rejection = rejectIntent(route, prepared.intentRoute)
  const terms: Result<PermitTerms, string> =
    rejection === undefined
      ? readPermit(
          route,
          messages,
          now,
          // `rejectIntent` has checked the element and its settlement context.
          prepared.intentRoute.intentOp.elements[0]?.mandate.qualifier
            .settlementContext.settlementLayer,
        )
      : err(rejection)
  return terms
    .andThen((accepted) =>
      readApproval(
        route,
        prepared.intentRoute.tokenRequirements,
        accepted,
        now,
      ).map((needsOnchainApproval) => ({ ...accepted, needsOnchainApproval })),
    )
    .map((accepted) => ({ route, prepared, ...accepted }))
    .mapErr((message) => new L2BridgeRejectedError({ message }))
}

type PermitTerms = Pick<
  L2BridgeQuote,
  'amountIn' | 'amountReceived' | 'deadline'
>

/** Rules 1 and 2, on the intent itself. */
function rejectIntent(
  route: L2BridgeRoute,
  { intentOp }: IntentRoute,
): string | undefined {
  if (!sameAddress(intentOp.sponsor, route.owner)) {
    return 'The route pays from another wallet.'
  }

  const [element, ...otherElements] = intentOp.elements
  const settlement = element?.mandate.qualifier.settlementContext
  if (
    !element ||
    otherElements.length > 0 ||
    Number(element.chainId) !== route.sourceChain.id ||
    settlement?.fundingMethod !== 'PERMIT2' ||
    // SAME_CHAIN is an Eco fill; `readPermit` checks it by its arbiter.
    (settlement.settlementLayer !== 'ACROSS' &&
      settlement.settlementLayer !== 'SAME_CHAIN')
  ) {
    return 'The route does not pay from the chosen chain.'
  }
  return undefined
}

/** Rules 3 to 8, on the permit the wallet would sign. */
function readPermit(
  route: L2BridgeRoute,
  messages: TransactionMessages,
  now: bigint,
  /** The intent's settlement layer, which must match the permit's arbiter. */
  layer: string | undefined,
): Result<PermitTerms, string> {
  const [signed, ...otherSigned] = messages.origin
  if (
    !signed ||
    otherSigned.length > 0 ||
    signed.primaryType !== 'PermitBatchWitnessTransferFrom' ||
    signed.domain?.name !== 'Permit2' ||
    Number(signed.domain.chainId) !== route.sourceChain.id ||
    !sameAddress(signed.domain.verifyingContract, PERMIT2_ADDRESS)
  ) {
    return err('The route asks for an unexpected signature.')
  }
  const permit = signed.message as unknown as BridgePermit
  if (
    permit.deadline <= now ||
    permit.deadline > now + L2_BRIDGE_MAX_PERMIT_LIFETIME_S
  ) {
    return err('The quote has expired.')
  }

  if (
    layer === 'SAME_CHAIN' &&
    sameAddress(permit.spender, RHINESTONE_SAME_CHAIN_ARBITER)
  ) {
    return readEcoPermit(route, permit)
  }
  if (
    layer !== 'ACROSS' ||
    !sameAddress(permit.spender, RHINESTONE_ACROSS_ARBITER)
  ) {
    return err('The route does not settle through Rhinestone.')
  }

  const [permitted, ...otherPermitted] = permit.permitted
  if (
    !permitted ||
    otherPermitted.length > 0 ||
    !sameAddress(permitted.token, route.sourceToken) ||
    permitted.amount > route.amountOut + l2BridgeMaxFee(route.amountOut)
  ) {
    return err('The route costs more than allowed.')
  }

  const { target, originOps, destOps } = permit.mandate
  if (
    !sameAddress(target.recipient, route.recipient.address) ||
    target.targetChain !== BigInt(route.targetChain.id)
  ) {
    return err('The route pays another account or chain.')
  }

  const [received, ...otherReceived] = target.tokenOut
  if (
    !received ||
    otherReceived.length > 0 ||
    !sameAddress(received.token, route.targetToken) ||
    received.amount < route.amountOut
  ) {
    return err('The route delivers less than requested.')
  }

  if (
    originOps.ops.length > 0 ||
    destOps.ops.length !== route.calls.length ||
    !route.calls.every((call, index) => sameOp(destOps.ops[index], call))
  ) {
    return err('The route runs other operations than requested.')
  }

  return ok({
    amountIn: permitted.amount,
    amountReceived: received.amount,
    deadline: permit.deadline,
  })
}

/**
 * Rules 4 to 8 for an Eco route. The permit pays Rhinestone's same-chain
 * arbiter, which runs two ops on the source chain: approve Eco's portal, then
 * publish and fund an Eco intent. That intent's only call on the target is a
 * transfer of the target token to the recipient; the wallet is its creator, so
 * an unfilled intent refunds the wallet.
 */
function readEcoPermit(
  route: L2BridgeRoute,
  permit: BridgePermit,
): Result<PermitTerms, string> {
  const maxIn = route.amountOut + l2BridgeMaxFee(route.amountOut)
  const [permitted, ...otherPermitted] = permit.permitted
  if (
    !permitted ||
    otherPermitted.length > 0 ||
    !sameAddress(permitted.token, route.sourceToken) ||
    permitted.amount > maxIn
  ) {
    return err('The route costs more than allowed.')
  }
  const { target, originOps, destOps } = permit.mandate
  if (
    route.calls.length > 0 ||
    originOps.ops.length > 0 ||
    target.tokenOut.length > 0 ||
    target.targetChain !== BigInt(route.sourceChain.id) ||
    !sameAddress(target.recipient, route.recipient.address)
  ) {
    return err('The route runs other operations than requested.')
  }
  const [approveOp, publishOp, ...cleanupOps] = destOps.ops
  const approve = decodeOp(approveOp, route.sourceToken)
  const publish = decodeOp(publishOp, ECO_PORTAL)
  if (
    !cleanupOps.every((op) => isEcoCleanupOp(op, route)) ||
    approve?.functionName !== 'approve' ||
    !sameAddress(approve.args[0], ECO_PORTAL) ||
    approve.args[1] > permitted.amount ||
    publish?.functionName !== 'publishAndFund'
  ) {
    return err('The route runs other operations than requested.')
  }
  const [destination, routeBytes, reward, allowPartial] = publish.args
  const [ecoRoute] = fromThrowable(
    () => decodeAbiParameters(ECO_ROUTE, routeBytes),
    () => undefined,
  )().unwrapOr([undefined])
  const [rewardToken, ...otherRewardTokens] = reward.tokens
  const [routeToken, ...otherRouteTokens] = ecoRoute?.tokens ?? []
  if (
    !ecoRoute ||
    destination !== BigInt(route.targetChain.id) ||
    allowPartial ||
    !sameAddress(reward.creator, route.owner) ||
    reward.nativeAmount !== 0n ||
    !rewardToken ||
    otherRewardTokens.length > 0 ||
    !sameAddress(rewardToken.token, route.sourceToken) ||
    rewardToken.amount > permitted.amount ||
    !sameAddress(ecoRoute.portal, ECO_PORTAL) ||
    ecoRoute.nativeAmount !== 0n ||
    !routeToken ||
    otherRouteTokens.length > 0 ||
    !sameAddress(routeToken.token, route.targetToken)
  ) {
    return err('The route pays another account or chain.')
  }
  const [call, ...otherCalls] = ecoRoute.calls
  const transfer =
    call && call.value === 0n
      ? decodeOp(
          { to: call.target, value: 0n, data: call.data },
          route.targetToken,
        )
      : undefined
  if (
    otherCalls.length > 0 ||
    transfer?.functionName !== 'transfer' ||
    !sameAddress(transfer.args[0], route.recipient.address) ||
    transfer.args[1] < route.amountOut
  ) {
    return err('The route delivers less than requested.')
  }
  return ok({
    amountIn: permitted.amount,
    amountReceived: transfer.args[1],
    deadline: permit.deadline,
  })
}

/**
 * What may follow the Eco intent: resetting the portal's allowance, paying
 * Rhinestone's fee (bounded by the permit, like everything the arbiter spends)
 * and returning what is left to the wallet.
 */
function isEcoCleanupOp(op: SignedOp, route: L2BridgeRoute): boolean {
  const call =
    decodeOp(op, route.sourceToken) ?? decodeOp(op, RHINESTONE_LEFTOVER_DRAIN)
  switch (call?.functionName) {
    case 'approve':
      return (
        sameAddress(op.to, route.sourceToken) &&
        sameAddress(call.args[0], ECO_PORTAL) &&
        call.args[1] === 0n
      )
    case 'transfer':
      return (
        sameAddress(op.to, route.sourceToken) &&
        sameAddress(call.args[0], RHINESTONE_FEE_RECIPIENT)
      )
    case 'drainLeftoverToken':
      return (
        sameAddress(op.to, RHINESTONE_LEFTOVER_DRAIN) &&
        sameAddress(call.args[0], route.sourceToken) &&
        sameAddress(call.args[1], route.owner)
      )
    default:
      return false
  }
}

/** The op's call into `to` with no value, decoded against the Eco ABI. */
function decodeOp(op: SignedOp | undefined, to: Address) {
  if (
    !op ||
    !sameAddress(op.to, to) ||
    !sameValue(op.value, 0n) ||
    !isHex(op.data)
  ) {
    return undefined
  }
  const data: Hex = op.data
  return fromThrowable(
    () => decodeFunctionData({ abi: ECO_ABI, data }),
    () => undefined,
  )().unwrapOr(undefined)
}

/**
 * Rule 9, on the allowance the route needs. Every setup step must be a Permit2
 * allowance on the source token. One without an EIP-2612 permit is left to the
 * caller's own approve, and reported; one with a permit has it checked.
 */
function readApproval(
  route: L2BridgeRoute,
  tokenRequirements: IntentRoute['tokenRequirements'],
  /** What the witness transfer moves, and how long it may still fill. */
  transfer: Pick<PermitTerms, 'amountIn' | 'deadline'>,
  now: bigint,
): Result<boolean, string> {
  const requirements = Object.entries(tokenRequirements ?? {}).flatMap(
    ([chainId, tokens]) =>
      Object.entries(tokens).map(([token, requirement]) => ({
        chainId: Number(chainId),
        token,
        requirement,
      })),
  )
  for (const { chainId, token, requirement } of requirements) {
    if (
      chainId !== route.sourceChain.id ||
      !sameAddress(token, route.sourceToken) ||
      requirement.type !== 'approval' ||
      !sameAddress(requirement.spender, PERMIT2_ADDRESS)
    ) {
      return err('The route asks for an unexpected approval.')
    }
    const rejection = rejectApprovalPermit(
      requirement.permit,
      route,
      transfer,
      now,
    )
    if (rejection !== undefined) return err(rejection)
  }
  return ok(
    requirements.some(
      ({ requirement }) =>
        requirement.type === 'approval' && !requirement.permit,
    ),
  )
}

/**
 * The EIP-2612 permit the wallet signs so Permit2 can pull the source token: a
 * `Permit` in the token's own domain, from the owner to Permit2, for at least
 * the amount the transfer pulls. It must stay open for as long as the intent
 * can fill: the settlement handler presents it at fill time, which the witness
 * allows until its own deadline, so a shorter approval would fail late.
 */
function rejectApprovalPermit(
  signed: TypedDataDefinition | undefined,
  route: L2BridgeRoute,
  transfer: Pick<PermitTerms, 'amountIn' | 'deadline'>,
  now: bigint,
): string | undefined {
  if (!signed) return undefined
  const domain = signed.domain
  const message = signed.message ?? {}
  if (
    signed.primaryType !== 'Permit' ||
    Number(domain?.chainId) !== route.sourceChain.id ||
    !sameAddress(domain?.verifyingContract, route.sourceToken) ||
    !sameAddress(message.owner, route.owner) ||
    !sameAddress(message.spender, PERMIT2_ADDRESS)
  ) {
    return 'The route asks for an unexpected approval.'
  }
  if (!atLeast(message.value, transfer.amountIn)) {
    return 'The approval covers less than the payment.'
  }
  const deadline = toBigInt(message.deadline)
  if (deadline === undefined || deadline <= now) {
    return 'The approval has expired.'
  }
  if (deadline > now + L2_BRIDGE_MAX_PERMIT_LIFETIME_S) {
    return 'The approval lasts too long.'
  }
  if (deadline < transfer.deadline) {
    return 'The approval expires before the payment.'
  }
  return undefined
}

/**
 * Have the wallet sign the quoted permit and submit the intent. A signature
 * that lands too close to the deadline is not submitted.
 */
export const submitL2Bridge = ResultFn(async function* (
  account: RhinestoneAccount,
  quote: L2BridgeQuote,
  now: () => bigint = unixNow,
) {
  const signed = yield* fromPromise(
    account.signTransaction(quote.prepared),
    (cause) =>
      new L2BridgeSubmitError({
        message: 'The payment was not signed.',
        cause,
      }),
  )
  if (now() + SUBMIT_MARGIN_S >= quote.deadline) {
    return err(
      new L2BridgeExpiredError({
        message: 'The quote expired before it was signed.',
      }),
    )
  }
  const submitted = yield* fromPromise(
    account.submitTransaction(signed),
    (cause) =>
      isRefusal(cause)
        ? new L2BridgeSubmitError({
            message: 'The payment could not be submitted.',
            cause,
          })
        : new L2BridgeUnconfirmedError({
            message: 'The payment was sent, but not confirmed.',
            cause,
            intentId: BigInt(quote.prepared.intentRoute.intentOp.nonce),
          }),
  )
  return ok(submitted)
})
