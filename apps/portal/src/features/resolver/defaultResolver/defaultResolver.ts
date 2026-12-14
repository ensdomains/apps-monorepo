import { fromSync, TaggedError } from '@ens-apps/utils/neverthrow'
import type { Result } from 'neverthrow'
import { type Address, getAddress, isAddress, isAddressEqual } from 'viem'

/** The slice of `Storage` the default needs, so callers pass `localStorage` in. */
export type DefaultResolverStorage = Pick<
  Storage,
  'getItem' | 'setItem' | 'removeItem'
>

export class DefaultResolverStorageError extends TaggedError(
  'DefaultResolverStorageError',
)<{ readonly cause: unknown }> {}

/** One default per wallet per network: a wallet's resolvers differ between networks. */
export const defaultResolverStorageKey = (chainId: number, wallet: Address) =>
  `default-resolver:${chainId}:${wallet.toLowerCase()}`

/** A stored address, or null when nothing (or anything but an address) is stored. */
export const parseStoredDefaultResolver = (
  raw: string | null,
): Address | null => (raw && isAddress(raw) ? getAddress(raw) : null)

/** The saved default; an unreadable store reads as no saved default. */
export const readDefaultResolver = (
  storage: DefaultResolverStorage,
  chainId: number,
  wallet: Address,
): Address | null =>
  fromSync(
    () => storage.getItem(defaultResolverStorageKey(chainId, wallet)),
    (cause) => new DefaultResolverStorageError({ cause }),
  )
    .map(parseStoredDefaultResolver)
    .unwrapOr(null)

/** Saves `resolver` as the default, or clears it with null so the wallet's own resolver applies. */
export const writeDefaultResolver = (
  storage: DefaultResolverStorage,
  chainId: number,
  wallet: Address,
  resolver: Address | null,
): Result<void, DefaultResolverStorageError> => {
  const key = defaultResolverStorageKey(chainId, wallet)
  return fromSync(
    () =>
      resolver === null
        ? storage.removeItem(key)
        : storage.setItem(key, getAddress(resolver)),
    (cause) => new DefaultResolverStorageError({ cause }),
  )
}

export type DefaultResolver = {
  readonly address: Address
  /** `saved` when the wallet chose it, `wallet` for the wallet's own resolver. */
  readonly source: 'saved' | 'wallet'
}

/** What new names get unless another resolver is picked: the saved choice, else the wallet's own. */
export const effectiveDefaultResolver = ({
  saved,
  walletResolver,
}: {
  readonly saved: Address | null
  readonly walletResolver: Address
}): DefaultResolver =>
  saved
    ? { address: saved, source: 'saved' }
    : { address: walletResolver, source: 'wallet' }

export const isDefaultResolver = (
  resolver: Address,
  defaultResolver: DefaultResolver | null,
): boolean =>
  defaultResolver !== null && isAddressEqual(resolver, defaultResolver.address)

/** What to store for a chosen default: nothing for the wallet's own resolver, which is the fallback anyway. */
export const storedDefaultFor = (
  chosen: Address,
  walletResolver: Address,
): Address | null => (isAddressEqual(chosen, walletResolver) ? null : chosen)
