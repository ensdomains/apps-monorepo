/** Readers for the orchestrator's quote JSON, shared by the route checks. */

import { type Address, type Hex, isAddress, isAddressEqual } from 'viem'

export type SignedOp = {
  readonly to: string
  readonly value: unknown
  readonly data: string
}

/** The Permit2 batch-witness transfer the SDK builds for a bridge route. */
export type BridgePermit = {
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

/**
 * Where a bridge holds the payment on the source chain between taking it and
 * delivering it: an Eco intent, whose reward the portal returns to the wallet
 * once refunded.
 */
export type L2BridgeEscrow = Readonly<{
  chainId: number
  portal: Address
  intentHash: Hex
  /** Epoch ms from which the portal accepts a refund. */
  refundableAt: number
}>

/** What a checked permit commits the wallet to. */
export type PermitTerms = Readonly<{
  amountIn: bigint
  amountReceived: bigint
  deadline: bigint
  /** Set when the route holds the payment in escrow before delivering it. */
  escrow?: L2BridgeEscrow
}>

export const sameAddress = (value: unknown, expected: Address): boolean =>
  typeof value === 'string' &&
  isAddress(value, { strict: false }) &&
  isAddressEqual(value, expected)

// Ops and permits come from the orchestrator's JSON, so a number may be a
// decimal string; anything else is unreadable rather than zero.
export const toBigInt = (value: unknown): bigint | undefined => {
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

export const sameValue = (value: unknown, expected: bigint): boolean =>
  toBigInt(value) === expected

export const atLeast = (value: unknown, minimum: bigint): boolean => {
  const amount = toBigInt(value)
  return amount !== undefined && amount >= minimum
}
