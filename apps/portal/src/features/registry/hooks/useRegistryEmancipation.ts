import { useQuery } from '@tanstack/react-query'
import type { Address } from 'viem'
import { getIsRegistryEmancipatedQueryOptions } from '@/features/transfer/queries/getIsRegistryEmancipated'
import { getIsRegistryPendingUpgradeQueryOptions } from '../queries/getIsRegistryPendingUpgrade'
import { settledData } from '../utils/pendingUpgradeRegistry'
import {
  getRegistryEmancipation,
  type RegistryEmancipation,
} from '../utils/registryEmancipation'

/** Whether a registry is emancipated, asked of the chain. */
export const useRegistryEmancipation = (
  address: Address,
): RegistryEmancipation => {
  const pendingUpgrade = useQuery(
    getIsRegistryPendingUpgradeQueryOptions({ registryAddress: address }),
  )
  const isPendingUpgrade = settledData(pendingUpgrade)
  const emancipated = useQuery({
    ...getIsRegistryEmancipatedQueryOptions({ registryAddress: address }),
    // Only a registry confirmed not to need an upgrade is asked.
    enabled: isPendingUpgrade === false,
  })
  return getRegistryEmancipation({
    isPendingUpgrade,
    isEmancipated: emancipated.data,
    isEmancipationUnreadable:
      Boolean(emancipated.error) && emancipated.data === undefined,
  })
}
