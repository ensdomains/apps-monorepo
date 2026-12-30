import { useQuery } from '@tanstack/react-query'
import { type Address, zeroAddress } from 'viem'
import {
  type InheritedResolverCodeRead,
  type InheritedResolverSummary,
  summarizeInheritedResolver,
  toInheritedResolverRolesRead,
} from '@/features/register/utils/inheritedResolverPermissions'
import { getResolverOverviewQueryOptions } from '@/features/resolver/hooks/useResolverOverview'

/** The resolver a new name will get and who holds permissions on it; null with no wallet, during a run, or before the pick is resolved. */
export const useInheritedResolverSummary = ({
  resolver,
  wallet,
  code,
  isRunActive,
  isChoiceResolved,
}: {
  readonly resolver: Address | undefined
  readonly wallet: Address | undefined
  readonly code: InheritedResolverCodeRead
  /** A run deploys the resolver mid-flight, which would flip the notice under the modal. */
  readonly isRunActive: boolean
  /** False while a picked resolver is checked or refused: `resolver` is then the wallet's own, not the pick. */
  readonly isChoiceResolved: boolean
}): InheritedResolverSummary | null => {
  // Read alongside the bytecode, not after it; an undeployed resolver's roles are ignored.
  const rolesQuery = useQuery({
    ...getResolverOverviewQueryOptions({ address: resolver ?? zeroAddress }),
    enabled: Boolean(resolver),
    // Someone may have been granted a role since the last read; checkout must not show an old list.
    staleTime: 0,
  })
  if (!resolver || !wallet || isRunActive || !isChoiceResolved) return null
  return summarizeInheritedResolver({
    resolver,
    wallet,
    code,
    roles: toInheritedResolverRolesRead(rolesQuery),
  })
}
