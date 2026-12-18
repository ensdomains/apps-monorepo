import type { ColumnDef, Row } from '@tanstack/react-table'
import { Check, PanelRight } from 'lucide-react'
import { match } from 'ts-pattern'
import type { Address } from 'viem'
import { Button } from '@/components/ui/button'
import { RoleAccountBadge } from '@/features/roles/components/RoleAccountBadge'
import { formatRoleLabel } from '@/lib/roles/formatRoleLabel'
import { cn } from '@/lib/utils'

/**
 * Shared building blocks for the flat roles tables (name registry + resolver).
 * Each table supplies its own `getEntries` mapping from its row to the common
 * `RoleRowEntry[]`; the Role / Admin / User columns and the edit action are
 * identical across both, so they live here.
 */

/**
 * One shared grid for every roles table, so the ones stacked on a name's Roles
 * page line up. `DataTable` switches to a fixed layout when a column declares a
 * width, and a fixed table spreads leftover space in proportion, so these read
 * as the ratio rather than as pixels: 2-1-3-1-1 across account, name, role,
 * admin and user.
 *
 * A table without a Name column gives that width to the account instead, which
 * keeps role, admin and user in the same place in both. They were set per table
 * before, which is how the alignment drifted after WEB-710 fixed it once.
 */
const UNIT = 96

export const ROLE_COLUMN_WIDTH = {
  /** Account, in a table that also has a Name column. */
  account: UNIT * 2,
  /** Account, in a table that does not: it absorbs the Name width. */
  accountOnly: UNIT * 3,
  name: UNIT,
  role: UNIT * 3,
  /** Admin and User both. */
  mark: UNIT,
  action: 48,
} as const

export type RoleRowEntry = {
  label: string
  hasAdmin: boolean
  hasUser: boolean
  /** Whether the held admin variant blocks the registry's emancipation. */
  isAdminBlocking?: boolean
  /** Whether the held regular variant blocks it. */
  isUserBlocking?: boolean
}

/**
 * Collapse a flat list of role names (with `_ADMIN` variants interleaved) into
 * one entry per permission, recording whether the account holds the admin
 * and/or manager (non-admin) variant. Shared by the name-registry and registry
 * roles tables, which both receive role-name lists.
 */
export const rolesToEntries = (
  roles: readonly string[],
  isBlocking?: (role: string) => boolean,
): RoleRowEntry[] => {
  const map = new Map<string, RoleRowEntry>()
  for (const role of roles) {
    const label = formatRoleLabel(role)
    const existing = map.get(label) ?? {
      label,
      hasAdmin: false,
      hasUser: false,
    }
    const isAdmin = role.endsWith('_ADMIN')
    if (isAdmin) existing.hasAdmin = true
    else existing.hasUser = true
    if (isBlocking?.(role)) {
      if (isAdmin) existing.isAdminBlocking = true
      else existing.isUserBlocking = true
    }
    map.set(label, existing)
  }
  return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label))
}

/** Fixed-width account badge used as the leading Account column cell. */
export const UserCell = ({ account }: { readonly account: Address }) => (
  <div className="w-32">
    <RoleAccountBadge account={account} />
  </div>
)

export const GreenCheck = () => (
  <Check className="size-5 text-success-text bg-success-fill rounded-full p-1" />
)

export const GrayDot = () => (
  <div className="size-3 rounded-full bg-neutral-2" />
)

const BlueCheck = () => (
  <Check className="size-5 text-accent-text bg-accent-fill rounded-full p-1" />
)

type Mark = 'none' | 'held' | 'blocking'

const MARK_LABEL: Record<Mark, string> = {
  none: 'Not held',
  held: 'Held',
  blocking: 'Held, blocks emancipation',
}

const toMark = (isHeld: boolean, isBlocking = false): Mark => {
  if (!isHeld) return 'none'
  return isBlocking ? 'blocking' : 'held'
}

export const PermissionMark = ({ mark }: { readonly mark: Mark }) => (
  <>
    {match(mark)
      .with('none', () => <GrayDot />)
      .with('held', () => <GreenCheck />)
      .with('blocking', () => <BlueCheck />)
      .exhaustive()}
    <span className="sr-only">{MARK_LABEL[mark]}</span>
  </>
)

/** Role label + Admin/User check columns, vertically aligned per permission. */
export const buildRoleColumns = <T,>(
  getEntries: (row: T) => RoleRowEntry[],
): ColumnDef<T>[] => [
  {
    id: 'role',
    meta: { width: ROLE_COLUMN_WIDTH.role },
    header: 'Role',
    // pt-1.5 centers the first line against the User badge line
    cell: ({ row }) => (
      <div className="flex flex-col gap-0.5 pt-1.5 text-muted-foreground">
        {getEntries(row.original).map((entry) => (
          <span
            className="font-mono pb-2 leading-5 h-5 box-content"
            key={entry.label}
          >
            {entry.label}
          </span>
        ))}
      </div>
    ),
  },
  {
    id: 'admin',
    meta: { width: ROLE_COLUMN_WIDTH.mark },
    header: () => <div className="text-center">Admin</div>,
    cell: ({ row }) => (
      <div className="flex flex-col items-center gap-0.5 pt-1.5">
        {getEntries(row.original).map((entry) => (
          <div
            className="h-5 pb-2 box-content flex items-center"
            key={entry.label}
          >
            <PermissionMark
              mark={toMark(entry.hasAdmin, entry.isAdminBlocking)}
            />
          </div>
        ))}
      </div>
    ),
  },
  {
    id: 'user-level',
    meta: { width: ROLE_COLUMN_WIDTH.mark },
    header: () => <div className="text-center">User</div>,
    cell: ({ row }) => (
      <div className="flex flex-col items-center gap-0.5 pt-1.5">
        {getEntries(row.original).map((entry) => (
          <div
            className="h-5 pb-2 box-content flex items-center"
            key={entry.label}
          >
            <PermissionMark
              mark={toMark(entry.hasUser, entry.isUserBlocking)}
            />
          </div>
        ))}
      </div>
    ),
  },
]

/**
 * Invisible stand-in for the edit-action column so tables without edit
 * permission keep the same Role/Admin/User alignment as tables with it.
 */
export const buildActionSpacerColumn = <T,>(): ColumnDef<T> => ({
  id: 'actions-spacer',
  meta: { width: ROLE_COLUMN_WIDTH.action },
  header: () => null,
  cell: () => null,
})

/** Full-height edit action that opens the row's roles slider (admins only). */
export const buildEditActionColumn = <T,>(
  onEdit: (row: Row<T>) => void,
): ColumnDef<T> => ({
  id: 'actions',
  meta: { width: ROLE_COLUMN_WIDTH.action },
  header: () => null,
  cell: ({ row }) => (
    <Button
      variant="secondary"
      aria-label="Edit user roles"
      className="absolute inset-0 h-auto w-8 rounded-sm p-0 my-4 flex items-center justify-center"
      onClick={() => onEdit(row)}
    >
      <PanelRight className="size-4 text-muted-foreground" />
    </Button>
  ),
})

/** Wrapper classes shared by both roles tables; `hasActions` enables the
 *  last-cell overrides that let the edit button fill its cell. */
export const rolesTableClassName = (hasActions: boolean) =>
  cn(
    '[&_td]:align-top [&_.overflow-x-auto]:overflow-visible [&_tbody_tr:hover]:bg-transparent',
    // `:not(:first-child)` keeps the colSpan empty-state cell ("No results.")
    // out of the action-cell overrides — it's the only cell in its row, so it
    // is a :last-child too and would otherwise lose its padding.
    hasActions &&
      '[&_td:last-child:not(:first-child)]:p-0 [&_td:last-child:not(:first-child)]:w-12 [&_td:last-child:not(:first-child)]:relative',
  )
