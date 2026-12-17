import {
  SECONDS_PER_DAY,
  V2_GRACE_PERIOD_DAYS,
} from '@ens-apps/utils/gracePeriod'
import type { Hash } from 'viem'
import type { ResolvedEnsOwner } from '@/utils/ens/resolveEnsOwner'
import { isEthName, isRegistrable } from '@/utils/ens/tldHelpers'

export const chainGrace = (name: string) =>
  isRegistrable(name) ? BigInt(V2_GRACE_PERIOD_DAYS * SECONDS_PER_DAY) : 0n

type RegistrationLog = {
  readonly transactionHash: Hash
  readonly args: { readonly label: string; readonly tokenId: bigint }
}

export const isNativeRegistration = (
  grant: RegistrationLog,
  registrations: readonly RegistrationLog[],
) =>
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
