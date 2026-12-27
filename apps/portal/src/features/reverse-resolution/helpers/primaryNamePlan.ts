import type { FlowScope } from '@ens-apps/transaction-manager'
import { type Address, isAddressEqual } from 'viem'
import type { NameReach } from './getNameReach'

/**
 * One write in the set-primary-name flow, all sent by the connected account on L1:
 * - `forward`: `setAddr(node, 60, account)` on the name's resolver
 * - `default-reverse`: `DefaultReverseRegistrar.setName` (`default.reverse`)
 * - `addr-reverse`: `ReverseRegistrar.setName` (`addr.reverse`), which shadows
 *   `default.reverse` for coin 60 when set (ENSIP-19)
 */
export type PrimaryNameCall = 'forward' | 'default-reverse' | 'addr-reverse'

export type PrimaryNamePlan =
  | { readonly kind: 'hidden' }
  | { readonly kind: 'needs-resolver' }
  | { readonly kind: 'ready'; readonly calls: readonly PrimaryNameCall[] }

/** `undefined` means the read is loading or failed: unknown, so hidden. */
export type PrimaryNamePlanInput = {
  readonly name: string
  readonly account: Address | undefined
  readonly isExpired: boolean
  readonly primaryName: string | null | undefined
  /** The name's coin-60 address record; `null` when unset. */
  readonly forwardAddress: Address | null | undefined
  readonly isOwner: boolean | undefined
  /** The account can write the name's coin-60 address record. */
  readonly canSetAddress: boolean | undefined
  readonly reach: NameReach
  /** The account has a resolver on its `addr.reverse` node. */
  readonly hasAddrReverse: boolean | undefined
}

const HIDDEN: PrimaryNamePlan = { kind: 'hidden' }

export const getResolverSetupReason = (resolver: Address | null | undefined) =>
  resolver === null ? 'missing-resolver' : 'no-permission'

// A refetch can hide the plan before the last read settles, including on failure.
export const shouldShowResolverSetup = (
  plan: PrimaryNamePlan,
  isInFlight: boolean,
  scope: FlowScope | null,
  ...check:
    | []
    | [
        status: 'idle' | 'pending' | 'error' | 'success',
        current: PrimaryNamePlanInput,
      ]
): boolean => {
  if (isInFlight || scope !== null) return false
  if (plan.kind === 'needs-resolver') return true
  if (check.length === 0) return false
  const [status, current] = check
  if (status !== 'pending' && status !== 'error') return false
  return (
    current.account !== undefined &&
    current.isOwner === true &&
    current.isExpired === false &&
    current.primaryName !== current.name &&
    current.reach !== 'unreachable' &&
    current.name.split('.').length > 2
  )
}

/**
 * Whether the connected account can make `name` its primary name, and which
 * writes that takes. Owner or `ROLE_SET_ADDRESS` holder only: a name's owner
 * can point it at anyone, so resolving to a visitor is no reason to offer it.
 */
export const getPrimaryNamePlan = ({
  name,
  account,
  isExpired,
  primaryName,
  forwardAddress,
  isOwner,
  canSetAddress,
  reach,
  hasAddrReverse,
}: PrimaryNamePlanInput): PrimaryNamePlan => {
  if (!account || isExpired) return HIDDEN
  if (
    primaryName === undefined ||
    forwardAddress === undefined ||
    isOwner === undefined ||
    canSetAddress === undefined ||
    hasAddrReverse === undefined
  )
    return HIDDEN
  if (primaryName === name) return HIDDEN
  if (!isOwner && !canSetAddress) return HIDDEN

  const resolvesToAccount =
    forwardAddress !== null && isAddressEqual(forwardAddress, account)
  // A `setAddr` on a resolver lookups don't reach succeeds and changes nothing.
  if (resolvesToAccount === false) {
    if (reach !== 'reachable') return HIDDEN
    // Owning a subname does not grant writes on its resolver.
    if (canSetAddress === false)
      return isOwner && name.split('.').length > 2
        ? { kind: 'needs-resolver' }
        : HIDDEN
  }

  return {
    kind: 'ready',
    calls: [
      ...(resolvesToAccount ? [] : (['forward'] as const)),
      'default-reverse',
      ...(hasAddrReverse ? (['addr-reverse'] as const) : []),
    ],
  }
}

/** One wallet confirmation when the wallet can run an atomic bundle, else one per call. */
export const shouldBundlePrimaryNameCalls = ({
  calls,
  canBatchAtomically,
  hasDeclinedUpgrade,
}: {
  readonly calls: readonly PrimaryNameCall[]
  readonly canBatchAtomically: boolean
  readonly hasDeclinedUpgrade: boolean
}): boolean => calls.length > 1 && canBatchAtomically && !hasDeclinedUpgrade

/** The calls were planned for the wallet that started; only it may send them. */
export const isPlannedSigner = (
  scope: FlowScope | null,
  address: Address | undefined,
): boolean => !!scope && !!address && isAddressEqual(scope.account, address)

export const canResumePrimaryName = ({
  scope,
  account,
  isInFlight,
}: {
  readonly scope: FlowScope | null
  readonly account: Address | undefined
  readonly isInFlight: boolean
}) => isInFlight && isPlannedSigner(scope, account)
