import type { ResolverChoice } from '@ens-apps/transaction-manager'
import { useState } from 'react'
import { toRegistrationResolverChoice } from '@/features/register/utils/registrationResolver'
import { useDefaultResolver } from '@/features/resolver/defaultResolver/useDefaultResolver'
import { useResolverChoice } from '@/features/resolver/defaultResolver/useResolverChoice'
import { generateResolverSalt } from '@/features/resolver/utils/permissionedResolver'

/**
 * The resolver a new name gets: the wallet's default unless another is picked.
 * `resolverChoice` is undefined while the pick cannot be used yet.
 */
export const useRegistrationResolverChoice = ({
  name,
}: {
  readonly name: string
}) => {
  const { wallet, walletResolver, defaultResolver } = useDefaultResolver()
  // Drawn once per page, so a resumed or repeated estimate names the same new resolver.
  const [newResolverSalt] = useState(() => generateResolverSalt(name))
  const choice = useResolverChoice({
    wallet,
    walletResolver,
    defaultResolver,
    probeName: name,
  })

  const resolverChoice: ResolverChoice | undefined =
    choice.outcome?.kind === 'ready' && walletResolver
      ? toRegistrationResolverChoice({
          selection: choice.outcome.selection,
          walletResolver,
          newResolverSalt,
        })
      : undefined

  return { ...choice, defaultResolver, resolverChoice }
}
