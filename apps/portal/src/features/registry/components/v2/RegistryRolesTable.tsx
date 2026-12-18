import { useQuery } from '@tanstack/react-query'
import type { ColumnDef } from '@tanstack/react-table'
import { useState } from 'react'
import type { Address } from 'viem'
import { useWalletClient } from 'wagmi'
import { DataTable } from '@/components/DataTable'
import { ErrorMessage } from '@/components/ErrorMessage'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { NoResultsMessage } from '@/components/NoResultsMessage'
import {
  buildEditActionColumn,
  buildRoleColumns,
  ROLE_COLUMN_WIDTH,
  rolesTableClassName,
  rolesToEntries,
  UserCell,
} from '@/features/roles/components/roleTableColumns'
import { useCallerAdminRoles } from '@/features/roles/hooks/useCallerAdminRoles'
import {
  getRegistryRootRolesQueryOptions,
  type RootRoleHolder,
} from '@/features/roles/hooks/useRegistryRootRoleHolders'
import { ROOT_RESOURCE_ID } from '@/lib/resource/resourceId'
import {
  canManageRegistryRootRoles,
  isRegistryRole,
} from '@/lib/roles/permissions'
import { isEmancipationBlockingRole } from '../../utils/registryEmancipation'
import { RegistryEditUserSheet } from './RegistryEditUserSheet'

const buildBaseColumns = (
  showEmancipationBlockers: boolean,
): ColumnDef<RootRoleHolder>[] => [
  {
    id: 'user',
    accessorKey: 'account',
    meta: { width: ROLE_COLUMN_WIDTH.accountOnly },
    header: 'Account',
    cell: ({ row }) => <UserCell account={row.original.account} />,
  },
  ...buildRoleColumns<RootRoleHolder>((row) =>
    rolesToEntries(
      row.roles,
      showEmancipationBlockers ? isEmancipationBlockingRole : undefined,
    ),
  ),
]

// Built once, so a re-render doesn't remount the account badges.
const baseColumns = buildBaseColumns(false)
const blockerColumns = buildBaseColumns(true)

export const RegistryRolesTable = ({
  address,
  disableEdit = false,
  showEmancipationBlockers = false,
}: {
  address: Address
  /** Render read-only: no edit action, no slider (e.g. embedded on /$name/roles). */
  disableEdit?: boolean
  /** Draw the held roles that stop emancipation blue; only for a registry known not to be. */
  readonly showEmancipationBlockers?: boolean
}) => {
  const {
    data: roles,
    isLoading,
    error,
  } = useQuery(getRegistryRootRolesQueryOptions({ registryAddress: address }))

  const [editingRow, setEditingRow] = useState<RootRoleHolder | null>(null)
  const { data: walletClient } = useWalletClient()
  const callerAddress = walletClient?.account?.address
  const callerAdminRoles = useCallerAdminRoles({
    registryAddress: address,
    resource: ROOT_RESOURCE_ID,
    account: disableEdit ? undefined : callerAddress,
  })

  const showActions =
    canManageRegistryRootRoles(callerAdminRoles) && !disableEdit

  const markColumns = showEmancipationBlockers ? blockerColumns : baseColumns
  const columns: ColumnDef<RootRoleHolder>[] = showActions
    ? [
        ...markColumns,
        buildEditActionColumn<RootRoleHolder>((row) =>
          setEditingRow(row.original),
        ),
      ]
    : markColumns

  const rows = roles?.holders ?? []
  // Normal for every registry outside the ENS manifest, so a note, not a warning.
  const operatorNote = roles?.areOperatorRolesUnlisted && (
    <p className="mt-2 text-muted-foreground text-p">
      Some roles inherited from a parent registry or granted by this registry's
      contract may not be listed.
    </p>
  )

  if (isLoading) return <LoadingSpinner title="Loading roles..." />

  if (error) {
    return (
      <ErrorMessage
        compact
        description="Error fetching roles. Please refresh the page."
      />
    )
  }

  if (rows.length === 0)
    return (
      <>
        <NoResultsMessage
          title="No role holders yet"
          description="Accounts with roles on this registry will appear here."
          className="mx-0"
        />
        {operatorNote}
      </>
    )

  return (
    <div className={rolesTableClassName(showActions)}>
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(row) => row.account.toLowerCase()}
      />
      {operatorNote}
      {showActions && (
        <RegistryEditUserSheet
          open={!!editingRow}
          onOpenChange={(open) => {
            if (!open) setEditingRow(null)
          }}
          registryAddress={address}
          account={editingRow?.account ?? null}
          currentRoles={editingRow?.roles.filter(isRegistryRole) ?? []}
        />
      )}
    </div>
  )
}
