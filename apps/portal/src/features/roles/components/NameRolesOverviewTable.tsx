import type { Role } from '@ensdomains/ensjs/utils/v2'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { ColumnDef } from '@tanstack/react-table'
import { ArrowUpRight, Plus } from 'lucide-react'
import { Fragment, useState } from 'react'
import { match, P } from 'ts-pattern'
import type { Address } from 'viem'
import { useConnection } from 'wagmi'
import { DataTable } from '@/components/DataTable'
import { ErrorMessage } from '@/components/ErrorMessage'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { NoResultsMessage } from '@/components/NoResultsMessage'
import { Button } from '@/components/ui/button'
import { RegistryRolesLockedNotice } from '@/features/registry/components/v2/RegistryRolesLockedNotice'
import { RegistryUpdateNotice } from '@/features/registry/components/v2/RegistryUpdateNotice'
import { getIsVerifiedRegistryQueryOptions } from '@/features/registry/hooks/useIsVerifiedRegistry'
import { getIsRegistryPendingUpgradeQueryOptions } from '@/features/registry/queries/getIsRegistryPendingUpgrade'
import { getNameLabels } from '@/features/registry/utils/nameUtils'
import {
  getRoleEditing,
  getUpgradeGate,
  settledData,
} from '@/features/registry/utils/pendingUpgradeRegistry'
import { RolesAddUserSheet } from '@/features/roles/components/RolesAddUserSheet'
import { RolesTable } from '@/features/roles/components/RolesTable'
import {
  buildActionSpacerColumn,
  buildRoleColumns,
  ROLE_COLUMN_WIDTH,
  rolesTableClassName,
  rolesToEntries,
  UserCell,
} from '@/features/roles/components/roleTableColumns'
import { useCallerAdminRoles } from '@/features/roles/hooks/useCallerAdminRoles'
import { getNameRolesAccountsQueryOptions } from '@/features/roles/hooks/useNameRoleAccounts'
import { getRegistryRootRoleHoldersQueryOptions } from '@/features/roles/hooks/useRegistryRootRoleHolders'
import { getVersionedResourceQueryOptions } from '@/features/roles/hooks/useVersionedResource'
import {
  getRegistryWideRoles,
  type RootAuthorityHolder,
} from '@/features/roles/utils/rootNameAuthority'
import { getIsRegistryEmancipatedQueryOptions } from '@/features/transfer/queries/getIsRegistryEmancipated'
import { canCallerSetManagerRole, permissions } from '@/lib/roles/permissions'
import { getParentName } from '@/utils/ens/tldHelpers'

const V2NameRoles = ({
  name,
  registryAddress,
  canManageRoles,
  callerAdminRoles,
}: {
  name: string
  registryAddress: Address
  canManageRoles: boolean
  readonly callerAdminRoles: ReadonlySet<Role>
}) => {
  const { labels } = getNameLabels(name)

  const {
    data: resourceId = null,
    isLoading: isReadingId,
    error: readIdError,
  } = useQuery(getVersionedResourceQueryOptions({ name, registryAddress }))

  const nameRolesQuery = useQuery({
    ...getNameRolesAccountsQueryOptions({
      name,
      resource: resourceId,
      registryAddress,
    }),
    enabled: labels.length >= 2 && Boolean(resourceId),
  })

  if (isReadingId) return <LoadingSpinner title="Identifying this name" />

  if (readIdError)
    return (
      <ErrorMessage
        compact
        description={`The registry could not be asked which name ${name} is, so its roles were not loaded.`}
      />
    )

  if (!resourceId)
    return (
      <NoResultsMessage
        title="This name has no on-chain identity to hold roles"
        className="mx-0"
      />
    )

  if (nameRolesQuery.isLoading)
    return <LoadingSpinner title="Loading role accounts" />

  if (nameRolesQuery.error)
    return (
      <ErrorMessage
        compact
        description="Error fetching role accounts. Please refresh the page."
      />
    )

  if (!nameRolesQuery.data)
    return <NoResultsMessage title="No role accounts" className="mx-0" />

  const { holders, isVerified } = nameRolesQuery.data

  return (
    <Fragment>
      {!isVerified && (
        <ErrorMessage
          compact
          description="Couldn't confirm this list against the registry, so some role holders may be missing. Please refresh the page."
        />
      )}
      {(isVerified || holders.size > 0) && (
        <RolesTable
          roles={holders}
          name={name}
          canManageRoles={canManageRoles}
          callerAdminRoles={callerAdminRoles}
          registryAddress={registryAddress}
        />
      )}
    </Fragment>
  )
}

const registryWideColumns: ColumnDef<RootAuthorityHolder>[] = [
  {
    id: 'user',
    accessorKey: 'account',
    meta: { width: ROLE_COLUMN_WIDTH.accountOnly },
    header: 'Account',
    cell: ({ row }) => <UserCell account={row.original.account} />,
  },
  ...buildRoleColumns<RootAuthorityHolder>((row) => rolesToEntries(row.roles)),
  buildActionSpacerColumn<RootAuthorityHolder>(),
]

/**
 * Accounts holding roles at the registry's root can act on every name it holds,
 * including this one, and they never appear in the table above: that table
 * replays per-name grants, and a root grant is not one.
 *
 * Read-only, because the manage flows write per-name grants, so a revoke aimed
 * at a root holder would silently do nothing.
 */
const RegistryRootAuthority = ({
  registryAddress,
}: {
  registryAddress: Address
}) => {
  const { data, isLoading, error } = useQuery(
    getRegistryRootRoleHoldersQueryOptions({ registryAddress }),
  )
  const pendingUpgrade = useQuery(
    getIsRegistryPendingUpgradeQueryOptions({ registryAddress }),
  )
  const isPendingUpgrade = settledData(pendingUpgrade)
  // Both answers are only used on a registry confirmed not to need an upgrade.
  const emancipated = useQuery({
    ...getIsRegistryEmancipatedQueryOptions({ registryAddress }),
    enabled: isPendingUpgrade === false,
  })
  const verified = useQuery({
    ...getIsVerifiedRegistryQueryOptions({ address: registryAddress }),
    enabled: isPendingUpgrade === false,
  })

  const { isEmancipated, holders } = getRegistryWideRoles({
    holders: data,
    isPendingUpgrade,
    isEmancipated: emancipated.data,
    isVerifiedUserRegistry: settledData(verified),
  })

  return (
    match({ isEmancipated, isLoading, error, data, count: holders.length })
      .with({ isEmancipated: true }, () => (
        <div className="flex flex-col gap-2">
          <h3 className="text-caps leading-none">registry-wide roles</h3>
          <p className="text-muted-foreground text-p">
            None. The registry is emancipated, so no registry-wide role can
            delete this name or change its resolver or subregistry.
          </p>
        </div>
      ))
      // Nothing is claimed until the holders land; an emancipated answer replaces them.
      .with({ isLoading: true }, () => null)
      // A read that failed or never landed is unknown, not none. Staying silent
      // would reproduce the absence this section exists to correct.
      .with({ error: P.nonNullable }, { data: undefined }, () => (
        <div className="flex flex-col gap-2">
          <h3 className="text-caps leading-none">registry-wide roles</h3>
          <ErrorMessage
            compact
            description="Couldn't check whether anyone holds roles on the registry itself. If they do, they can act on this name and won't be listed above."
          />
        </div>
      ))
      .with({ count: 0 }, () => null)
      .otherwise(() => (
        <div className="flex flex-col gap-2">
          <h3 className="text-caps leading-none">registry-wide roles</h3>
          <p className="text-muted-foreground text-p">
            These are held on the registry itself, so they apply to every name
            in it rather than being granted on this one. They are not listed
            above and can't be changed from this page.
            {holders.some(({ powers }) => powers.includes('ROLE_UPGRADE')) &&
              " Upgrade is listed because it can replace the registry's code until the registry is emancipated."}
          </p>
          <div className={rolesTableClassName(false)}>
            <DataTable
              columns={registryWideColumns}
              data={[...holders]}
              getRowId={(row) => row.account.toLowerCase()}
            />
          </div>
        </div>
      ))
  )
}

const AddUserButton = ({
  canManageRoles,
  onClick,
}: {
  canManageRoles: boolean
  onClick: () => void
}) => {
  if (!canManageRoles) return null

  return (
    <Button
      variant="default"
      className="flex items-center gap-2"
      onClick={onClick}
    >
      <Plus className="size-4" />
      Add user
    </Button>
  )
}

export const NameRolesOverviewTable = ({
  name,
  registryAddress,
}: {
  name: string
  registryAddress: Address
}) => {
  const [addUserOpen, setAddUserOpen] = useState(false)
  // These roles live in the parent's registry, so the upgrade is the parent's.
  const parentName = getParentName(name)

  const { address } = useConnection()

  // Asked about the name's id, not the label: the two disagree for an encoded
  // (`[<64 hex>]`) label, which would either lock an admin out or show controls
  // for a transaction that reverts (WEB-1458).
  const { data: resourceId = null } = useQuery(
    getVersionedResourceQueryOptions({ name, registryAddress }),
  )

  const callerAdminRoles = useCallerAdminRoles({
    registryAddress,
    resource: resourceId,
    account: address,
  })

  const pendingUpgrade = useQuery(
    getIsRegistryPendingUpgradeQueryOptions({ registryAddress }),
  )
  // Any `_ADMIN` can revoke its role, so it opens the editor; Add user needs a grantable one.
  const { canEdit: canManageRoles, showUpgradeNote } = getRoleEditing({
    isAdmin: callerAdminRoles.size > 0,
    gate: getUpgradeGate(settledData(pendingUpgrade)),
  })
  const canAddUser =
    canManageRoles &&
    permissions.some((permission) =>
      canCallerSetManagerRole(permission.key, callerAdminRoles, {
        is2LD: name.split('.').length === 2,
      }),
    )

  return (
    <Fragment>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 className="text-caps leading-none">parent registry / roles</h3>
        <div className="flex items-center gap-2">
          <Button className="text-muted-foreground" variant="ghost" asChild>
            <Link
              params={{ address: registryAddress }}
              to="/registry/$address/roles"
            >
              <ArrowUpRight className="size-5" />
              View and manage
            </Link>
          </Button>
          {address && (
            <AddUserButton
              canManageRoles={canAddUser}
              onClick={() => setAddUserOpen(true)}
            />
          )}
        </div>
      </div>
      {parentName ? (
        <RegistryUpdateNotice
          name={parentName}
          pageRegistry={registryAddress}
          fallback={showUpgradeNote && <RegistryRolesLockedNotice />}
        />
      ) : (
        showUpgradeNote && <RegistryRolesLockedNotice />
      )}
      <V2NameRoles
        name={name}
        registryAddress={registryAddress}
        canManageRoles={canManageRoles}
        callerAdminRoles={callerAdminRoles}
      />
      <RegistryRootAuthority registryAddress={registryAddress} />
      <RolesAddUserSheet
        open={addUserOpen}
        onOpenChange={setAddUserOpen}
        name={name}
        registryAddress={registryAddress}
        callerAdminRoles={callerAdminRoles}
      />
    </Fragment>
  )
}
