import { useQuery } from '@tanstack/react-query'
import { match } from 'ts-pattern'
import type { Address } from 'viem'
import { useConnection } from 'wagmi'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { useCallerAdminRoles } from '@/features/roles/hooks/useCallerAdminRoles'
import { ROOT_RESOURCE_ID } from '@/lib/resource/resourceId'
import { canManageRegistryRootRoles } from '@/lib/roles/permissions'
import { getNameRegistriesQueryOptions } from '../../hooks/useNameRegistryDiscovery'
import { getIsRegistryPendingUpgradeQueryOptions } from '../../queries/getIsRegistryPendingUpgrade'
import { settledData } from '../../utils/pendingUpgradeRegistry'
import { getRegistryPageNotice } from '../../utils/registryRepairCase'
import { RegistryRolesLockedNotice } from './RegistryRolesLockedNotice'
import { RegistryUpdateNotice } from './RegistryUpdateNotice'

const RegistryStaleNotice = () => (
  <Alert className="p-5 gap-2" variant="warning">
    <AlertTitle>Stale Version</AlertTitle>
    <AlertDescription>
      This registry runs on an older version that has been deprecated. Check a
      name's details to see its current registry contract.
    </AlertDescription>
  </Alert>
)

/** The upgrade state of a page about one registry: the upgrade card, the stale notice, or the roles note. */
export const RegistryUpgradeStatus = ({
  address,
  name,
}: {
  readonly address: Address
  /** The registry's own name; empty when the indexer doesn't know it. */
  readonly name: string
}) => {
  const { address: account } = useConnection()
  const isAdmin = canManageRegistryRootRoles(
    useCallerAdminRoles({
      registryAddress: address,
      resource: ROOT_RESOURCE_ID,
      account,
    }),
  )
  const pendingUpgrade = useQuery(
    getIsRegistryPendingUpgradeQueryOptions({ registryAddress: address }),
  )
  const nameRegistries = useQuery({
    ...getNameRegistriesQueryOptions({ name }),
    enabled: Boolean(name),
  })

  const notice = match(
    getRegistryPageNotice({
      isPendingUpgrade: settledData(pendingUpgrade),
      pageRegistry: address,
      nameRegistry: settledData(nameRegistries)?.at(0) ?? undefined,
      isAdmin,
    }),
  )
    .with('stale', () => <RegistryStaleNotice />)
    .with('roles-locked', () => <RegistryRolesLockedNotice />)
    .with('none', () => null)
    .exhaustive()

  return name ? (
    <RegistryUpdateNotice
      name={name}
      pageRegistry={address}
      fallback={notice}
    />
  ) : (
    notice
  )
}
