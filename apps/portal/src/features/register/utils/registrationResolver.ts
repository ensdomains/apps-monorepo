import {
  computeDedicatedResolverAddress,
  type ResolverChoice,
} from '@ens-apps/transaction-manager'
import { match, P } from 'ts-pattern'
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
}): ResolverChoice =>
  match(selection)
    .returnType<ResolverChoice>()
    .with({ kind: 'create' }, () => ({ kind: 'new', salt: newResolverSalt }))
    .with({ kind: 'resolver' }, ({ address }) =>
      isAddressEqual(address, walletResolver)
        ? { kind: 'wallet' }
        : { kind: 'existing', address },
    )
    .exhaustive()

/** The choice as it stood when Start was pressed, with what it was made from. */
export type ConfirmedResolverChoice = {
  readonly wallet: Address
  readonly defaultResolver: Address
  readonly choice: ResolverChoice
}

/**
 * The choice a run uses. The one confirmed at Start holds for that wallet:
 * through the open attempt whatever another tab does to the default, since the
 * user reviewed that resolver; after it, while the default is unchanged, so a
 * choice only being re-checked never falls back to the wallet's own resolver.
 */
export const resolverChoiceForRun = ({
  confirmed,
  wallet,
  defaultResolver,
  live,
  isAttemptOpen,
}: {
  readonly confirmed: ConfirmedResolverChoice | null
  readonly wallet: Address | undefined
  readonly defaultResolver: Address | null
  readonly live: ResolverChoice | undefined
  /** The transaction dialog Start opened is still open. */
  readonly isAttemptOpen: boolean
}): ResolverChoice | undefined =>
  match({
    confirmed,
    sameWallet:
      confirmed !== null &&
      wallet !== undefined &&
      isAddressEqual(confirmed.wallet, wallet),
    sameDefault:
      confirmed !== null &&
      defaultResolver !== null &&
      isAddressEqual(confirmed.defaultResolver, defaultResolver),
    isAttemptOpen,
  })
    .returnType<ResolverChoice | undefined>()
    .with({ confirmed: null }, () => live)
    .with({ sameWallet: false }, () => live)
    .with(
      { confirmed: P.nonNullable, isAttemptOpen: true },
      ({ confirmed }) => confirmed.choice,
    )
    .with(
      { confirmed: P.nonNullable, sameDefault: true },
      ({ confirmed }) => confirmed.choice,
    )
    .otherwise(() => live)

/**
 * The choice the page must read and estimate against. A run under way, a
 * resumed one included, keeps the choice it started with; the page's current
 * selection only applies to the next run.
 */
export const activeResolverChoice = ({
  isRunActive,
  runChoice,
  pageChoice,
}: {
  readonly isRunActive: boolean
  /** Absent on a run started before the choice existed: the wallet's own resolver. */
  readonly runChoice: ResolverChoice | undefined
  readonly pageChoice: ResolverChoice
}): ResolverChoice =>
  isRunActive ? (runChoice ?? { kind: 'wallet' }) : pageChoice
