import { Link } from '@tanstack/react-router'
import {
  type ColumnDef,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  type RowSelectionState,
  type SortingState,
  useReactTable,
} from '@tanstack/react-table'
import { CalendarClock, Check, Plus, Search, Trash2, X } from 'lucide-react'
import React, { useMemo, useState } from 'react'
import { match, P } from 'ts-pattern'
import type { Address, Hex } from 'viem'
import { AddressHighlightProvider } from '@/components/AddressHighlight'
import { EntityBadge } from '@/components/EntityBadge'
import { STICKY_BELOW_MOBILE_HEADER_CLASS } from '@/components/MobileHeader'
import { NoResultsMessage } from '@/components/NoResultsMessage'
import { PageHeading } from '@/components/PageHeading'
import { SortButton } from '@/components/table/SortButton'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@/components/ui/input-group'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import type { UpgradeGate } from '@/features/registry/utils/pendingUpgradeRegistry'
import type { ResourceId } from '@/lib/resource/resourceId'
import { cn } from '@/lib/utils'
import { healSubname } from '@/utils/ens/localLabels'
import { truncateAddress } from '@/utils/formatting/truncateAddress'
import type { ParentExpiry } from '@/utils/names/addressNames'
import { isEncodedLabelhash } from '@/utils/token/isNormalized'
import { SubnameExpiryText } from './NameExpiry'

// A child neither bigname nor this browser can label is shown as
// `[labelhash].parent`, never linked.
const SubnameBadge = ({
  name,
  format,
}: {
  readonly name: string
  readonly format?: 'inline' | 'truncate' | 'wrap'
}) => {
  const isLabelled = !isEncodedLabelhash(name.split('.')[0] ?? '')
  return (
    <EntityBadge
      variant="name"
      name={isLabelled ? name : undefined}
      copyValue={name}
      showAvatar
      format={format}
    >
      {name}
    </EntityBadge>
  )
}

export interface SubnameRow {
  readonly name: string
  readonly owner: Address
  /** The labelhash the indexer holds for the row; a `[…]` label heals only to it. */
  readonly labelhash?: Hex
  /**
   * The subname's on-chain id, as the indexer reported it. Every write about
   * this row is addressed with this, never with `name` (WEB-1458). Undefined
   * when the indexer gave no usable id, which makes the row read-only.
   */
  readonly resourceId?: ResourceId
  /** Whether the connected user has ROLE_UNREGISTER on this subname's resource. */
  readonly canDelete?: boolean
  /** Why the parent's holder can't delete this subname, shown on a disabled control. */
  readonly deleteBlockedReason?: string
  /** ENSv2 only: its own expiry, null when it has none. ENSv1 rows leave it out, and the table then shows no expiration. */
  readonly expiryDate?: Date | null
  /** Whether the connected user can move this subname's expiry later. */
  readonly canChangeExpiration?: boolean
  /** Why its expiration can't be changed here, shown on a disabled control. */
  readonly changeExpirationBlockedReason?: string
}

const EMPTY_PENDING_SET: ReadonlySet<string> = new Set()

/** A greyed-out action with a tooltip saying why it isn't available. */
const BlockedActionHint = ({
  label,
  reason,
  children,
}: {
  readonly label: string
  readonly reason: string
  readonly children: React.ReactNode
}) => (
  <Tooltip>
    <TooltipTrigger
      className="inline-flex size-8 shrink-0 items-center justify-center text-muted-foreground/50 cursor-not-allowed"
      aria-label={`${label}: ${reason}`}
    >
      {children}
    </TooltipTrigger>
    <TooltipContent className="max-w-xs text-pretty">{reason}</TooltipContent>
  </Tooltip>
)

const SubnameExpiration = ({
  expiryDate,
  parentExpiry = { status: 'ready' },
}: {
  readonly expiryDate: Date | null
  readonly parentExpiry?: ParentExpiry
}) => (
  <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
    <SubnameExpiryText
      expiryDate={expiryDate}
      parentExpiry={parentExpiry}
      noExpiryText="No expiry of its own"
    />
  </span>
)

const ChangeExpirationControl = ({
  row,
  onChangeExpiration,
}: {
  readonly row: SubnameRow
  readonly onChangeExpiration?: (subname: SubnameRow) => void
}) => {
  if (!onChangeExpiration) return null
  if (row.canChangeExpiration)
    return (
      <Button
        variant="ghost"
        size="icon"
        className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
        aria-label={`Change the expiration of ${row.name}`}
        onClick={() => onChangeExpiration(row)}
      >
        <CalendarClock className="size-4" />
      </Button>
    )
  return row.changeExpirationBlockedReason ? (
    <BlockedActionHint
      label={`Can’t change the expiration of ${row.name}`}
      reason={row.changeExpirationBlockedReason}
    >
      <CalendarClock className="size-4" />
    </BlockedActionHint>
  ) : null
}

const OwnerCell = ({ owner }: { owner: Address }) => (
  <EntityBadge variant="address" address={owner}>
    {truncateAddress(owner)}
  </EntityBadge>
)

interface SubnamesTableProps {
  /** The rows loaded so far, which for a V2 name can be fewer than it has. */
  readonly subnames: readonly SubnameRow[]
  /** Every subname the name has; unknown when undefined and more can load. */
  readonly totalCount?: number
  readonly isPartial?: boolean
  readonly isRefreshError?: boolean
  /** Loads the next page; absent once every subname is loaded. */
  readonly onLoadMore?: () => void
  readonly isLoadingMore?: boolean
  /** The last Load more failed; the loaded rows stay. */
  readonly isLoadMoreError?: boolean
  readonly name: string
  readonly canCreateSubname?: boolean
  /** Whether the create action links to the form, or why it is disabled. */
  readonly creationGate?: UpgradeGate
  /** Called when user confirms delete on a single subname. */
  readonly onDeleteSubname?: (subname: SubnameRow) => void
  /** Called when user clicks Clear with selection. */
  readonly onClearSelected?: (subnames: SubnameRow[]) => void
  /** True while a delete mutation is in flight; disables delete controls. */
  readonly isDeleting?: boolean
  /** Names whose delete tx is currently in flight; rendered as dimmed/loading. */
  readonly pendingNames?: ReadonlySet<string>
  /** Called when the user asks to change a subname's expiration. */
  readonly onChangeExpiration?: (subname: SubnameRow) => void
  /** The first name above every row to expire, so each row shows when it stops resolving. */
  readonly parentExpiry?: ParentExpiry
}

function buildColumns(
  onDeleteClick?: (name: string) => void,
  isDeleting?: boolean,
  hasExpiration?: boolean,
  onChangeExpiration?: (subname: SubnameRow) => void,
  parentExpiry?: ParentExpiry,
): ColumnDef<SubnameRow>[] {
  const selectColumn: ColumnDef<SubnameRow> = {
    enableSorting: false,
    id: 'select',
    header: ({ table }) => (
      <Checkbox
        checked={
          table.getIsAllPageRowsSelected() ||
          (table.getIsSomePageRowsSelected() && 'indeterminate')
        }
        onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
        aria-label="Select all"
      />
    ),
    // Only rows the caller can actually delete get a checkbox: selection and
    // permission must not diverge, or a bulk Clear would quietly act on fewer
    // names than were ticked.
    cell: ({ row }) =>
      row.getCanSelect() ? (
        <Checkbox
          checked={row.getIsSelected()}
          onCheckedChange={(value) => row.toggleSelected(!!value)}
          aria-label="Select row"
        />
      ) : null,
  }

  return [
    ...(onDeleteClick ? [selectColumn] : []),
    {
      id: 'name',
      // Display, sort and search only: row identity stays the served name.
      accessorFn: (row) => healSubname(row.name, row.labelhash),
      header: ({ column }) => (
        <SortButton
          onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
          sortDirection={column.getIsSorted()}
        >
          Subname
        </SortButton>
      ),
      cell: ({ getValue }) => <SubnameBadge name={getValue<string>()} />,
    },
    {
      accessorKey: 'owner',
      header: ({ column }) => (
        <SortButton
          onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
          sortDirection={column.getIsSorted()}
        >
          Owner
        </SortButton>
      ),
      cell: ({ row }) => <OwnerCell owner={row.original.owner} />,
    },
    ...(hasExpiration
      ? [
          {
            id: 'expiration',
            enableSorting: false,
            header: 'Expiration',
            cell: ({ row }) => (
              <SubnameExpiration
                expiryDate={row.original.expiryDate ?? null}
                parentExpiry={parentExpiry}
              />
            ),
          } satisfies ColumnDef<SubnameRow>,
        ]
      : []),
    {
      enableSorting: false,
      id: 'actions',
      header: () => null,
      cell: ({ row }) => (
        <div className="flex items-center justify-end">
          <ChangeExpirationControl
            row={row.original}
            onChangeExpiration={onChangeExpiration}
          />
          <DeleteControl
            row={row.original}
            onDeleteClick={onDeleteClick}
            isDeleting={isDeleting}
          />
        </div>
      ),
    },
  ]
}

const PAUSED_CREATION_REASON = {
  checking: 'Subname creation temporarily disabled.',
  'needs-upgrade':
    'This registry must be upgraded before new subnames can be created.',
} as const

const DeleteControl = ({
  row,
  onDeleteClick,
  isDeleting,
}: {
  readonly row: SubnameRow
  readonly onDeleteClick?: (name: string) => void
  readonly isDeleting?: boolean
}) => {
  if (!onDeleteClick) return null
  if (row.canDelete)
    return (
      <Button
        variant="ghost"
        size="icon"
        className="size-8 text-muted-foreground hover:text-destructive"
        aria-label={`Delete ${row.name}`}
        disabled={isDeleting}
        onClick={() => onDeleteClick(row.name)}
      >
        <Trash2 className="size-4" />
      </Button>
    )
  return row.deleteBlockedReason ? (
    <BlockedActionHint
      label={`Can’t delete ${row.name}`}
      reason={row.deleteBlockedReason}
    >
      <Trash2 className="size-4" />
    </BlockedActionHint>
  ) : null
}

const CreateSubnameAction = ({
  name,
  gate,
}: {
  readonly name: string
  readonly gate: UpgradeGate
}) =>
  gate === 'open' ? (
    <Button variant="default" asChild>
      <Link to="/$name/create-subname" params={{ name }}>
        <Plus className="size-4" />
        Create subname
      </Link>
    </Button>
  ) : (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button aria-disabled="true" className="cursor-not-allowed opacity-50">
          <Plus className="size-4" />
          Create subname
        </Button>
      </TooltipTrigger>
      <TooltipContent>{PAUSED_CREATION_REASON[gate]}</TooltipContent>
    </Tooltip>
  )

export const SubnamesTable = ({
  subnames,
  totalCount: servedTotal,
  isPartial,
  isRefreshError,
  onLoadMore,
  isLoadingMore,
  isLoadMoreError = false,
  name,
  canCreateSubname,
  creationGate = 'checking',
  onDeleteSubname,
  onClearSelected,
  isDeleting,
  pendingNames,
  onChangeExpiration,
  parentExpiry,
}: SubnamesTableProps) => {
  const totalCount = match({
    servedTotal,
    isPartial,
    onLoadMore,
    isRefreshError,
  })
    .with({ isRefreshError: true }, () => undefined)
    .with({ servedTotal: P.number }, ({ servedTotal }) => servedTotal)
    .with({ isPartial: true }, { onLoadMore: P.nonNullable }, () => undefined)
    .otherwise(() => subnames.length)
  const pendingSet = pendingNames ?? EMPTY_PENDING_SET
  const [sorting, setSorting] = useState<SortingState>([])
  const [globalFilter, setGlobalFilter] = useState('')
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})
  const [pendingDeleteName, setPendingDeleteName] = useState<string | null>(
    null,
  )

  const handleCancelDelete = () => setPendingDeleteName(null)

  const handleConfirmDelete = (subname: SubnameRow) => {
    onDeleteSubname?.(subname)
    setPendingDeleteName(null)
  }

  const hasExpiration = subnames.some((row) => row.expiryDate !== undefined)
  const columns = useMemo(
    () =>
      buildColumns(
        onDeleteSubname ? setPendingDeleteName : undefined,
        isDeleting,
        hasExpiration,
        onChangeExpiration,
        parentExpiry,
      ),
    [
      onDeleteSubname,
      isDeleting,
      hasExpiration,
      onChangeExpiration,
      parentExpiry,
    ],
  )

  const table = useReactTable({
    data: subnames as SubnameRow[],
    columns,
    getCoreRowModel: getCoreRowModel(),
    onSortingChange: setSorting,
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getRowId: (row) => row.name,
    // Selection follows the per-row permission, so "N selected" is always N
    // names the Clear button can really delete.
    enableRowSelection: (row) => Boolean(row.original.canDelete),
    onRowSelectionChange: setRowSelection,
    state: {
      sorting,
      globalFilter,
      rowSelection,
    },
    onGlobalFilterChange: setGlobalFilter,
    globalFilterFn: 'includesString',
  })

  const rows = table.getRowModel().rows
  const selectedRows = table.getSelectedRowModel().rows
  const selectedCount = selectedRows.length
  // `enableRowSelection` already keeps non-deletable rows out of the selection;
  // the filter stays as a second line in case a row's permission changes while
  // it is ticked.
  const deletableSelected = selectedRows
    .filter((r) => r.original.canDelete)
    .map((r) => r.original)

  return (
    <AddressHighlightProvider>
      <header
        className={cn(
          'bg-background flex flex-col gap-4 sticky z-20',
          STICKY_BELOW_MOBILE_HEADER_CLASS,
        )}
      >
        <div className="flex flex-row items-center gap-2">
          <PageHeading parent={{ type: 'name', name }} className="flex-1">
            {totalCount ? `Subnames (${totalCount})` : 'Subnames'}
          </PageHeading>
          {canCreateSubname && (
            <CreateSubnameAction name={name} gate={creationGate} />
          )}
        </div>
        {selectedCount > 0 && (
          <div className="flex flex-row items-center gap-2">
            <button
              type="button"
              className="cursor-pointer"
              onClick={() => setRowSelection({})}
            >
              <X className="size-6" />
            </button>
            <span className="text-base text-muted-foreground flex-1">
              {selectedCount} selected
            </span>
            {onClearSelected && deletableSelected.length > 0 && (
              <Button
                variant="outline"
                className="flex items-center gap-2"
                disabled={isDeleting}
                onClick={() => onClearSelected(deletableSelected)}
              >
                <Trash2 className="size-4" />
                Clear
              </Button>
            )}
          </div>
        )}
        {subnames.length > 0 && (
          <InputGroup className="bg-background rounded-sm">
            <InputGroupInput
              className="w-full"
              placeholder="Search..."
              value={globalFilter}
              onChange={(event) => setGlobalFilter(event.target.value)}
            />
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
          </InputGroup>
        )}
        {onLoadMore && globalFilter && (
          <p className="text-p text-muted-foreground">
            Searching the {subnames.length} subnames loaded so far. Load more to
            search the rest.
          </p>
        )}
      </header>

      {isPartial && (
        <p role="status">
          Only ENSv2 subnames are shown while the index catches up.
        </p>
      )}
      {isRefreshError !== true && !isPartial && subnames.length === 0 && (
        <NoResultsMessage
          title="No subnames yet"
          description="Create a subname to divide this name into its own namespace."
          className="mx-0"
        />
      )}

      {/* Mobile view - Card layout */}
      <div className={cn('md:hidden', subnames.length === 0 && 'hidden')}>
        {rows.length > 0 ? (
          rows.map((row) => {
            const isPendingDelete = pendingDeleteName === row.original.name
            const isPendingTx = pendingSet.has(row.original.name)

            return (
              <React.Fragment key={row.id}>
                <div
                  className={cn(
                    'border-b border-border px-6 py-4 flex flex-col gap-3',
                    isPendingTx && 'opacity-50 pointer-events-none',
                  )}
                >
                  {isPendingTx && (
                    <span className="text-small text-muted-foreground">
                      Deleting…
                    </span>
                  )}
                  <div className="flex flex-row gap-2 items-center">
                    {onDeleteSubname && row.getCanSelect() && (
                      <Checkbox
                        checked={row.getIsSelected()}
                        onCheckedChange={(value) => row.toggleSelected(!!value)}
                        aria-label="Select row"
                      />
                    )}
                    {/* Wraps rather than truncates: touch users can't reach the title or hover copy chip. */}
                    <SubnameBadge
                      name={row.getValue<string>('name')}
                      format="wrap"
                    />
                    <div className="ml-auto flex items-center">
                      <ChangeExpirationControl
                        row={row.original}
                        onChangeExpiration={onChangeExpiration}
                      />
                      <DeleteControl
                        row={row.original}
                        onDeleteClick={
                          onDeleteSubname ? setPendingDeleteName : undefined
                        }
                        isDeleting={isDeleting}
                      />
                    </div>
                  </div>
                  <div className="flex flex-row gap-2 items-center">
                    <span className="text-base text-muted-foreground">
                      Owner:
                    </span>
                    <EntityBadge variant="address" address={row.original.owner}>
                      {truncateAddress(row.original.owner)}
                    </EntityBadge>
                  </div>
                  {hasExpiration && (
                    <div className="flex flex-row gap-2 items-center">
                      <span className="text-base text-muted-foreground">
                        Expiration:
                      </span>
                      <SubnameExpiration
                        expiryDate={row.original.expiryDate ?? null}
                        parentExpiry={parentExpiry}
                      />
                    </div>
                  )}
                </div>
                {isPendingDelete && (
                  <div className="border-b border-border bg-muted px-6 py-3">
                    <div className="flex items-center justify-between">
                      <span className="font-medium">
                        Remove {row.getValue<string>('name')}?
                      </span>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={handleCancelDelete}
                          className="gap-1"
                        >
                          Cancel
                          <X className="size-4" />
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={isDeleting}
                          onClick={() => handleConfirmDelete(row.original)}
                          className="gap-1"
                        >
                          Confirm
                          <Check className="size-4" />
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </React.Fragment>
            )
          })
        ) : (
          <div className="px-6 py-8 text-center text-muted-foreground">
            No subnames found.
          </div>
        )}
      </div>

      {/* Desktop view - Table layout */}
      {/* Let the badges' hover fill and chips spill past the last row instead of adding a scrollbar. */}
      <div className="[&_.overflow-x-auto]:overflow-visible">
        <Table
          className={cn('relative hidden', subnames.length > 0 && 'md:table')}
        >
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead key={header.id} className="px-6 py-2">
                    {header.isPlaceholder
                      ? null
                      : flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        )}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {rows.length > 0 ? (
              rows.map((row) => {
                const isPendingDelete = pendingDeleteName === row.original.name
                const isPendingTx = pendingSet.has(row.original.name)

                return (
                  <React.Fragment key={row.id}>
                    <TableRow
                      data-state={row.getIsSelected() && 'selected'}
                      className={cn(
                        isPendingTx && 'opacity-50 pointer-events-none',
                      )}
                    >
                      {row.getVisibleCells().map((cell) => (
                        <TableCell
                          className={cn('px-6', 'h-10 py-0')}
                          key={cell.id}
                        >
                          {flexRender(
                            cell.column.columnDef.cell,
                            cell.getContext(),
                          )}
                        </TableCell>
                      ))}
                    </TableRow>
                    {isPendingDelete && (
                      <TableRow className="bg-muted">
                        <TableCell
                          colSpan={columns.length}
                          className="px-6 py-3 first:pl-6 last:pr-6"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-medium">
                              Remove {row.getValue<string>('name')}?
                            </span>
                            <div className="flex items-center gap-2">
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={handleCancelDelete}
                                className="gap-1"
                              >
                                Cancel
                                <X className="size-4" />
                              </Button>
                              <Button
                                variant="danger"
                                size="sm"
                                disabled={isDeleting}
                                onClick={() =>
                                  handleConfirmDelete(row.original)
                                }
                                className="gap-1"
                              >
                                Confirm
                                <Check className="size-4" />
                              </Button>
                            </div>
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </React.Fragment>
                )
              })
            ) : (
              <TableRow>
                <TableCell
                  colSpan={columns.length}
                  className="h-24 text-center"
                >
                  No subnames found.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {onLoadMore && (
        <div className="flex flex-row items-center justify-between gap-4 px-6 py-4 md:px-0">
          <span className="text-base text-muted-foreground">
            Showing {subnames.length}
            {totalCount === undefined ? null : ` of ${totalCount}`}
            {isLoadMoreError && !isLoadingMore && (
              <span role="alert"> · Couldn’t load more.</span>
            )}
          </span>
          <Button
            variant="outline"
            disabled={isLoadingMore}
            onClick={onLoadMore}
          >
            {isLoadingMore ? 'Loading…' : 'Load more subnames'}
          </Button>
        </div>
      )}
    </AddressHighlightProvider>
  )
}
