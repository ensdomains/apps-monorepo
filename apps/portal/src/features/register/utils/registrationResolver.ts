import {
  computeDedicatedResolverAddress,
  type ResolverChoice,
} from '@ens-apps/transaction-manager'
import { type Address, isAddressEqual } from 'viem'
import type { ResolverSelection } from '@/features/resolver/defaultResolver/resolverChoice'

/** A new resolver's own salt; undefined means the wallet's fixed one. */
export const deploySaltFor = (choice: ResolverChoice): bigint | undefined =>
  choice.kind === 'new' ? choice.salt : undefined

/** Where the run's resolver lives, deployed or not, so the page can read it before starting. */
export const registrationResolverAddress = ({
  choice,
  chainId,
  wallet,
}: {
  readonly choice: ResolverChoice
  readonly chainId: number
  readonly wallet: Address
}): Address =>
  choice.kind === 'existing'
    ? choice.address
    : computeDedicatedResolverAddress({
        chainId,
        deployer: wallet,
        owner: wallet,
        salt: deploySaltFor(choice),
      })

/**
 * The page's selection as the machine's choice. The wallet's own resolver stays
 * `wallet`, so the run deploys it on first use instead of refusing it as missing.
 */
export const toRegistrationResolverChoice = ({
  selection,
  walletResolver,
  newResolverSalt,
}: {
  readonly selection: ResolverSelection
  readonly walletResolver: Address
  readonly newResolverSalt: bigint
}): ResolverChoice => {
  if (selection.kind === 'create') return { kind: 'new', salt: newResolverSalt }
  return isAddressEqual(selection.address, walletResolver)
    ? { kind: 'wallet' }
    : { kind: 'existing', address: selection.address }
}

/** The choice as it stood when Start was pressed, with what it was made from. */
export type ConfirmedResolverChoice = {
  readonly wallet: Address
  readonly defaultResolver: Address
  readonly choice: ResolverChoice
}

/**
 * The choice a run uses. The one confirmed at Start holds while its wallet and
 * default are unchanged: the checks re-read later, and a choice that is only
 * being re-checked must never fall back to the wallet's own resolver.
 */
export const resolverChoiceForRun = ({
  confirmed,
  wallet,
  defaultResolver,
  live,
}: {
  readonly confirmed: ConfirmedResolverChoice | null
  readonly wallet: Address | undefined
  readonly defaultResolver: Address | null
  readonly live: ResolverChoice | undefined
}): ResolverChoice | undefined =>
  confirmed &&
  wallet &&
  defaultResolver &&
  isAddressEqual(confirmed.wallet, wallet) &&
  isAddressEqual(confirmed.defaultResolver, defaultResolver)
    ? confirmed.choice
    : live
