/**
 * The Eco route of an L2 payment: what the wallet's Permit2 transfer makes
 * Rhinestone's same-chain arbiter do, and the check that it only pays the
 * recipient on the target chain.
 */

import { TaggedError } from '@ens-apps/utils/neverthrow'
import {
  err,
  fromPromise,
  fromThrowable,
  ok,
  type Result,
  type ResultAsync,
} from 'neverthrow'
import {
  type Address,
  decodeAbiParameters,
  decodeFunctionData,
  encodeAbiParameters,
  encodePacked,
  type Hex,
  isHex,
  keccak256,
  type PublicClient,
  parseAbi,
} from 'viem'
import type { L2BridgeRoute } from './l2-bridge'
import {
  type BridgePermit,
  type L2BridgeEscrow,
  type PermitTerms,
  type SignedOp,
  sameAddress,
  sameValue,
} from './l2-bridge-values'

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
  'function getRewardStatus(bytes32 intentHash) view returns (uint8)',
])

const ECO_REWARD = [
  {
    type: 'tuple',
    components: [
      { name: 'deadline', type: 'uint64' },
      { name: 'creator', type: 'address' },
      { name: 'prover', type: 'address' },
      { name: 'nativeAmount', type: 'uint256' },
      {
        name: 'tokens',
        type: 'tuple[]',
        components: [
          { name: 'token', type: 'address' },
          { name: 'amount', type: 'uint256' },
        ],
      },
    ],
  },
] as const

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

/**
 * Rules 4 to 8 for an Eco route. The permit pays Rhinestone's same-chain
 * arbiter, which runs two ops on the source chain: approve Eco's portal, then
 * publish and fund an Eco intent. That intent's only call on the target is a
 * transfer of the target token to the recipient; the wallet is its creator, so
 * an unfilled intent refunds the wallet.
 */
export function readEcoPermit(
  route: L2BridgeRoute,
  permit: BridgePermit,
  /** The most the permit may pull: the amount plus the fee cap. */
  maxIn: bigint,
): Result<PermitTerms, string> {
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
    escrow: {
      chainId: route.sourceChain.id,
      portal: ECO_PORTAL,
      // The portal's own id for the intent: destination, route and reward.
      intentHash: keccak256(
        encodePacked(
          ['uint64', 'bytes32', 'bytes32'],
          [
            destination,
            keccak256(routeBytes),
            keccak256(encodeAbiParameters(ECO_REWARD, [reward])),
          ],
        ),
      ),
      refundableAt: Number(reward.deadline) * 1000,
    },
  })
}

/** What the portal says of an escrowed payment. */
export type L2BridgeEscrowState =
  /** Funded and neither delivered nor refunded: the portal holds the payment. */
  | 'held'
  /** The solver was paid from it, which takes proof of delivery on the target. */
  | 'delivered'
  /** Never funded, or refunded to the wallet: the portal holds nothing. */
  | 'released'

/**
 * The portal's `RewardStatus`: Initial, Funded, Withdrawn, Refunded. One it
 * does not have today reads as held, so it is never paid over.
 */
export function ecoEscrowState(status: number): L2BridgeEscrowState {
  switch (status) {
    case 0:
    case 3:
      return 'released'
    case 2:
      return 'delivered'
    default:
      return 'held'
  }
}

/** The portal could not be read. */
export class L2BridgeEscrowReadError extends TaggedError(
  'L2BridgeEscrowReadError',
)<{ message: string; cause: unknown }> {}

/** Read the escrow's state from its portal, over a client for `escrow.chainId`. */
export function readL2BridgeEscrowState(
  client: Pick<PublicClient, 'readContract'>,
  escrow: L2BridgeEscrow,
): ResultAsync<L2BridgeEscrowState, L2BridgeEscrowReadError> {
  return fromPromise(
    client.readContract({
      address: escrow.portal,
      abi: ECO_ABI,
      functionName: 'getRewardStatus',
      args: [escrow.intentHash],
    }),
    (cause) =>
      new L2BridgeEscrowReadError({
        message: 'Could not read the payment from Eco.',
        cause,
      }),
  ).map(ecoEscrowState)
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
