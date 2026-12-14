import { useQuery } from '@tanstack/react-query'
import type { ColumnDef } from '@tanstack/react-table'
import { useMemo, useState } from 'react'
import { type Address, zeroAddress } from 'viem'
import { DataTable } from '@/components/DataTable'
import { ResolverRolesSidebar } from '@/features/resolver/components/ResolverRolesSidebar'
import { toSmartAccountStatus } from '@/features/resolver/helpers/smartAccountStatus'
import type {
  ResolverNamedResource,
  ResolverRole,
} from '@/features/resolver/hooks/useResolverOverview'
import {
  buildActionSpacerColumn,
  buildEditActionColumn,
  buildRoleColumns,
  ROLE_COLUMN_WIDTH,
  type RoleRowEntry,
  rolesTableClassName,
  UserCell,
} from '@/features/roles/components/roleTableColumns'
import { getHcaOwnerQueryOptions } from '@/features/roles/hooks/useHcaOwner'
import {
  type AccountRoleGroup,
  buildResourceLabels,
  decodeResolverRoleBitmap,
  groupRolesByAccount,
  planAccountRemoval,
  resolverPermissions,
  resolverRoleGroupId,
} from '@/lib/roles/resolverRoles'
import { roleToPermissions } from '@/lib/roles/rolesToPermissions'
import { cn } from '@/lib/utils'

type ResolverRolesTableProps = {
  readonly roles: readonly ResolverRole[]
  /** Resource preimages from `ResourceArgument`, for labelling scoped grants. */
  readonly namedResources?: readonly ResolverNamedResource[]
  readonly resolverAddress: Address
  readonly canManageRoles: boolean
  /** Render read-only: no edit action, no slider (e.g. embedded on /$name/roles). */
  readonly disableEdit?: boolean
  /** Whole-account removal requires a complete enumeration. */
  readonly isComplete?: boolean
}

/** One entry per held resolver permission, with its Admin / User (manager) state. */
const toRoleEntries = (decodedRoles: readonly string[]): RoleRowEntry[] => {
  const map = roleToPermissions(decodedRoles)
  return resolverPermissions
    .filter((p) => map.has(p.key))
    .map((p) => ({
      label: p.title,
      hasAdmin: Boolean(map.get(p.key)?.admin),
      hasUser: Boolean(map.get(p.key)?.manager),
    }))
}

const baseColumns: ColumnDef<AccountRoleGroup>[] = [
  {
    id: 'user',
    accessorKey: 'account',
    meta: { width: ROLE_COLUMN_WIDTH.account },
    header: () => <span className="text-muted-foreground">Account</span>,
    cell: ({ row }) => <UserCell account={row.original.account as Address} />,
  },
  {
    id: 'scope',
    accessorKey: 'resourceLabel',
    meta: { width: ROLE_COLUMN_WIDTH.name },
    header: () => <span className="text-muted-foreground">Scope</span>,
    cell: ({ row }) => (
      <span
        className={cn(
          'block pt-1.5 text-base',
          row.original.isRoot ? 'text-muted-foreground' : 'font-mono',
        )}
      >
        {row.original.resourceLabel}
      </span>
    ),
  },
  ...buildRoleColumns<AccountRoleGroup>((row) =>
    toRoleEntries(row.decodedRoles),
  ),
]

export const ResolverRolesTable = ({
  roles,
  namedResources,
  resolverAddress,
  canManageRoles,
  disableEdit = false,
  isComplete = true,
}: ResolverRolesTableProps) => {
  // The selection is an identity, not a row object: the row it names is looked
  // up in the current data on every render, so a refetch can't leave the
  // editor on stale roles, and a removed row closes the editor instead of
  // handing its place to the next account.
  const [editingId, setEditingId] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  const revealed = useMemo(
    () => buildResourceLabels(namedResources ?? []),
    [namedResources],
  )
  // A grant whose scope bigname does not identify is listed on its own below.
  const data = useMemo(
    () =>
      groupRolesByAccount(
        roles.filter((role) => role.resource !== null),
        revealed,
      ),
    [roles, revealed],
  )

  const editingGroup =
    data.find((group) => resolverRoleGroupId(group) === editingId) ?? null
  const smartAccountRead = useQuery({
    ...getHcaOwnerQueryOptions({
      account: (editingGroup?.account ?? zeroAddress) as Address,
    }),
    enabled: Boolean(editingGroup) && !disableEdit,
  })
  const removalPlan = editingGroup
    ? isComplete
      ? planAccountRemoval(roles, editingGroup.account, revealed)
      : { type: 'unreadable' as const, reason: 'incomplete' as const }
    : null

  // Unknown scopes stay visible, but never enter the editable groups.
  const unknownScopes: AccountRoleGroup[] = roles
    .filter((role) => role.resource === null)
    .map((role, index) => ({
      account: role.account,
      resource: `unknown:${role.registrationId ?? index}`,
      resourceId: null,
      isRoot: false,
      resourceLabel: 'Scope unavailable',
      roles: [role],
      decodedRoles: decodeResolverRoleBitmap(BigInt(role.roleBitmap)),
    }))

  const showActions = canManageRoles && !disableEdit

  const columns: ColumnDef<AccountRoleGroup>[] = showActions
    ? [
        ...baseColumns,
        buildEditActionColumn<AccountRoleGroup>((row) => {
          setEditingId(resolverRoleGroupId(row.original))
          setOpen(true)
        }),
      ]
    : [...baseColumns, buildActionSpacerColumn<AccountRoleGroup>()]

  const table = (
    <div className={rolesTableClassName(showActions)}>
      {data.length > 0 && (
        <DataTable
          columns={columns}
          data={data}
          getRowId={resolverRoleGroupId}
        />
      )}
      {unknownScopes.length > 0 && (
        <>
          <p className="text-p text-muted-foreground mb-4">
            Some role scopes are unavailable. These grants cannot be edited, and
            accounts with these grants cannot be removed.
          </p>
          <DataTable
            columns={[
              ...baseColumns,
              buildActionSpacerColumn<AccountRoleGroup>(),
            ]}
            data={unknownScopes}
            getRowId={resolverRoleGroupId}
          />
        </>
      )}
    </div>
  )

  // Read-only embed: no slider, just the table.
  if (disableEdit) return table

  return (
    <ResolverRolesSidebar
      group={editingGroup}
      removalPlan={removalPlan}
      open={open}
      setOpen={setOpen}
      resolverAddress={resolverAddress}
      canManageRoles={canManageRoles}
      smartAccountStatus={toSmartAccountStatus(smartAccountRead)}
    >
      {table}
    </ResolverRolesSidebar>
  )
}
