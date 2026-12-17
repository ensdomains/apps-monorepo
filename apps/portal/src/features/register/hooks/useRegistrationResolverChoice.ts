import type { ResolverChoice } from '@ens-apps/transaction-manager'
import { useState } from 'react'
import {
  type ConfirmedResolverChoice,
  resolverChoiceForRun,
  toRegistrationResolverChoice,
} from '@/features/register/utils/registrationResolver'
import {
  type ResolverChoiceDraft,
  resolverUnderCheck,
} from '@/features/resolver/defaultResolver/resolverChoice'
import { useDefaultResolver } from '@/features/resolver/defaultResolver/useDefaultResolver'
import { useResolverChoice } from '@/features/resolver/defaultResolver/useResolverChoice'
import { normalizeProbeName } from '@/features/resolver/queries/getCanSetEthAddressOnResolver'
import { generateResolverSalt } from '@/features/resolver/utils/permissionedResolver'

/**
 * The resolver a new name gets: the wallet's default unless another is picked.
 * `resolverChoice` is undefined while the pick cannot be used yet.
 * `runResolverChoice` is what the run gets: the pick as confirmed at Start.
 */
export const useRegistrationResolverChoice = ({
  name,
  isAttemptOpen,
}: {
  readonly name: string
  /** The transaction dialog Start opened is still open. */
  readonly isAttemptOpen: boolean
}) => {
  const { wallet, walletResolver, defaultResolver } = useDefaultResolver()
  // Drawn once per page, so a resumed or repeated estimate names the same new resolver.
  const [newResolverSalt] = useState(() => generateResolverSalt(name))
  const [confirmed, setConfirmed] = useState<ConfirmedResolverChoice | null>(
    null,
  )
  const choice = useResolverChoice({
    wallet,
    walletResolver,
    defaultResolver,
    // The normalized name the run's setAddress is taken over; an unnormalizable one is never checked.
    probeName: normalizeProbeName(name).match(
      (normalized) => normalized,
      () => null,
    ),
  })

  const resolverChoice: ResolverChoice | undefined =
    choice.outcome?.kind === 'ready' && walletResolver
      ? toRegistrationResolverChoice({
          selection: choice.outcome.selection,
          walletResolver,
          newResolverSalt,
        })
      : undefined

  const setDraft = (draft: ResolverChoiceDraft) => {
    setConfirmed(null)
    choice.setDraft(draft)
  }
  const confirmResolverChoice = () => {
    if (!wallet || !defaultResolver || !resolverChoice) return
    setConfirmed({
      wallet,
      defaultResolver: defaultResolver.address,
      choice: resolverChoice,
    })
  }

  return {
    ...choice,
    setDraft,
    defaultResolver,
    resolverChoice,
    runResolverChoice: resolverChoiceForRun({
      confirmed,
      wallet,
      defaultResolver: defaultResolver?.address ?? null,
      live: resolverChoice,
      isAttemptOpen,
      refusedResolver:
        choice.outcome?.kind === 'blocked' &&
        choice.outcome.problem === 'not-writable'
          ? resolverUnderCheck(choice.draft, defaultResolver?.address ?? null)
          : null,
      walletResolver,
    }),
    confirmResolverChoice,
  }
}
