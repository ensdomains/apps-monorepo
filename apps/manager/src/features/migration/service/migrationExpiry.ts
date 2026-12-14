import { maxUint64 } from 'viem'
import { mainnet, sepolia } from 'viem/chains'

import { type DirectClassifiedName, FUSES, hasFuse } from './classifyNames'

// ETHRenewerV1 uses 62 days plus one second; the initial premigration used
// exactly 62 days. Controllers preserve the actual reservation in either case.
export const MIGRATION_EXPIRY_BONUS_SECONDS = 62n * 24n * 60n * 60n + 1n
const V1_GRACE_PERIOD_SECONDS = 90n * 24n * 60n * 60n

/**
 * What a deployment's LockedWrapperReceiver gives a wrapped name that has
 * CAN_EXTEND_EXPIRY. The receiver from contracts-v2 #475 sets the maximum
 * expiry and grants no ROLE_RENEW. The earlier receiver keeps the NameWrapper
 * expiry and grants ROLE_RENEW.
 */
export type CanExtendExpiryGrant = 'renew-role' | 'max-expiry'

/**
 * Mainnet (WrapperRegistry impl 0xe86A…f888) and Sepolia (0x5e3F…f5DC) both
 * run the #475 receiver.
 */
export const canExtendExpiryGrantFor = (
  chainId: number,
): CanExtendExpiryGrant =>
  chainId === mainnet.id || chainId === sepolia.id ? 'max-expiry' : 'renew-role'

/** Exact expiry the deployed direct migration route must preserve. */
export const directMigrationExpiry = (
  name: DirectClassifiedName,
  reservedExpiry?: bigint,
  options: { readonly canExtendExpiryGrant?: CanExtendExpiryGrant } = {},
): bigint => {
  if (
    name.tokenType === 'locked-child' ||
    name.tokenType === 'detached-child'
  ) {
    const expiry = name.domain.wrappedDomain?.expiryDate
    if (expiry !== undefined)
      return options.canExtendExpiryGrant === 'max-expiry' &&
        hasFuse(name.fuses, FUSES.CAN_EXTEND_EXPIRY)
        ? maxUint64
        : BigInt(expiry)
  } else {
    if (reservedExpiry !== undefined) return reservedExpiry
    const expiry = name.domain.registration?.expiryDate
    if (expiry !== undefined)
      return BigInt(expiry) + MIGRATION_EXPIRY_BONUS_SECONDS
    const wrappedExpiry = name.domain.wrappedDomain?.expiryDate
    if (wrappedExpiry !== undefined)
      return (
        BigInt(wrappedExpiry) -
        V1_GRACE_PERIOD_SECONDS +
        MIGRATION_EXPIRY_BONUS_SECONDS
      )
  }
  throw new Error(
    `The expiry of "${name.domain.name}" is unavailable. Refresh before upgrading.`,
  )
}
