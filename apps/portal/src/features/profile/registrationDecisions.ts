import type {
  BignameError,
  EventKind,
  EventType,
} from '@ens-apps/indexer/bigname'
import type { IndexerReadError } from '@ens-apps/indexer/reads'
import {
  SECONDS_PER_DAY,
  V2_GRACE_PERIOD_DAYS,
} from '@ens-apps/utils/gracePeriod'
import type { Hash } from 'viem'
import type { ResolvedEnsOwner } from '@/utils/ens/resolveEnsOwner'
import { isEthName, isRegistrable } from '@/utils/ens/tldHelpers'
import type { ProtocolVersion } from '@/utils/types'
import type { UseGraceStatusReturnType } from './hooks/useGraceStatus'

export const expiryAdvice = <T>(
  displayExpiry: T,
  errors: readonly boolean[],
) => ({
  displayExpiry,
  firstToExpire: errors.includes(true) ? null : displayExpiry,
})

export const grantLookup = (token: {
  readonly status: 'pending' | 'error' | 'success'
  readonly fetchStatus: 'idle' | 'fetching' | 'paused'
  readonly data: bigint | undefined
}) => {
  const enabled = token.fetchStatus === 'idle' && token.status !== 'pending'
  const cachedTokenId = token.data?.toString()
  const recover = enabled && token.status === 'error'
  return {
    enabled,
    tokenId: recover ? undefined : cachedTokenId,
    cachedTokenId,
  }
}

export const gracePresentation = (grace: UseGraceStatusReturnType) =>
  ({
    ownerLabel:
      grace.isInGrace || grace.cachedGraceEndDate ? 'Previous owner' : 'Owner',
    hasLeaseStatus: Boolean(grace.error || grace.isLoading) === false,
    graceEndDate: grace.isInGrace
      ? grace.graceEndDate
      : grace.cachedGraceEndDate,
  }) as const

type RecoveryRequest = {
  readonly error: BignameError
  readonly isAborted?: boolean
  readonly cursor?: string
}

export const canRecoverFromIndexer = ({
  error,
  isAborted,
}: {
  readonly error: BignameError | IndexerReadError
  readonly isAborted?: boolean
}) => isAborted !== true && ('kind' in error || error.code !== 'not_found')

const canRecoverFirstPage = (request: RecoveryRequest) =>
  canRecoverFromIndexer(request) && Boolean(request.cursor) === false

export const canOmitSubnameCount = ({
  error,
  includeExpired,
  isAborted,
}: {
  readonly error: BignameError
  readonly includeExpired?: boolean
  readonly isAborted?: boolean
}) => includeExpired !== true && canRecoverFromIndexer({ error, isAborted })

export const canRecoverRegistration = (
  request: RecoveryRequest & {
    readonly order?: 'asc' | 'desc'
    readonly types?: readonly EventType[]
    readonly kinds?: readonly EventKind[]
  },
) =>
  canRecoverFirstPage(request) &&
  request.order !== 'asc' &&
  (request.types?.includes('registration') ?? true) &&
  (request.kinds?.includes('LabelRegistered') ?? true)

export const canRecoverSubnames = (
  request: RecoveryRequest & {
    readonly mode: 'count' | 'list'
    readonly protocolVersion: ProtocolVersion
    readonly includeExpired?: boolean
  },
) =>
  canRecoverFirstPage(request) &&
  request.mode === 'list' &&
  request.protocolVersion === 'ENSv2' &&
  request.includeExpired !== true

export const chainGrace = (name: string) =>
  isRegistrable(name) ? BigInt(V2_GRACE_PERIOD_DAYS * SECONDS_PER_DAY) : 0n

type RegistrationLog = {
  readonly transactionHash: Hash
  readonly args: { readonly label: string; readonly tokenId: bigint }
}

// Role changes advance the low 32 bits without a new grant. A newer grant belongs to a later lookup.
const matchesObservedToken = (grant: bigint, observed: bigint) =>
  grant <= observed && grant >> 32n === observed >> 32n

export const isNativeRegistration = (
  grant: RegistrationLog,
  registrations: readonly RegistrationLog[],
  expectedTokenId?: string,
) =>
  (expectedTokenId === undefined ||
    matchesObservedToken(grant.args.tokenId, BigInt(expectedTokenId))) &&
  registrations.some(
    ({ transactionHash, args }) =>
      transactionHash === grant.transactionHash &&
      args.label === grant.args.label &&
      args.tokenId === grant.args.tokenId,
  )

export const expirySource = (name: string, owner: ResolvedEnsOwner) => {
  if (owner?.protocolVersion === 'ENSv2')
    return { kind: 'active', registryAddress: owner.registryAddress } as const
  // An expired child may still have a legacy owner, unlike a lapsed second-level name.
  if (isEthName(name) && (!isRegistrable(name) || !owner))
    return { kind: 'checkExpired' } as const
  return { kind: 'legacy' } as const
}

export type RegistrationBounds = {
  readonly from?: number
  readonly to?: number
}

export const registrationStep = (
  timestamp: bigint,
  { from, to }: RegistrationBounds,
) => {
  if (from !== undefined && timestamp < from) return 'stop'
  if (to !== undefined && timestamp > to) return 'skip'
  return 'match'
}
