import type { GetRecordsReturnType } from '@ensdomains/ensjs/public'
import { Link } from '@tanstack/react-router'
import {
  type ColumnFiltersState,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  type SortingState,
  useReactTable,
} from '@tanstack/react-table'
import { Search } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import { EditNoteIcon } from '@/assets/icons'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { NoResultsMessage } from '@/components/NoResultsMessage'
import { PageHeading } from '@/components/PageHeading'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@/components/ui/input-group'
import { recordDiscovery } from '@/features/profile/recordDiscovery'
import {
  RECORD_EDIT_LOCK_TITLE,
  RecordEditLockReason,
} from '@/features/records/components/RecordEditLockReason'
import { columns } from '@/features/records/components/RecordsTable/columns'
import { RecordsTable } from '@/features/records/components/RecordsTable/RecordsTable'
import type { RecordEditLock } from '@/features/records/helpers/recordEditLock'
import { recordsToTableData } from '@/utils/records/recordsToTableData'
import type { ProtocolVersion } from '@/utils/types'

export const RecordList = ({
  name,
  records: rawRecords,
  isPartial,
  isFetching,
  canEdit = false,
  editLock,
  protocolVersion,
}: {
  name: string
  records: GetRecordsReturnType
  readonly isPartial?: boolean
  readonly isFetching: boolean
  /** Whether the connected user can edit records */
  canEdit?: boolean
  /** Set when the owner is shut out of their own records, to say why. */
  readonly editLock?: RecordEditLock
  /** The protocol version of the name */
  protocolVersion?: ProtocolVersion
}) => {
  const [sorting, setSorting] = useState<SortingState>([])
  const records = useMemo(() => recordsToTableData(rawRecords), [rawRecords])

  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([])

  const table = useReactTable({
    data: records,
    columns,
    getCoreRowModel: getCoreRowModel(),
    onSortingChange: setSorting,
    getSortedRowModel: getSortedRowModel(),
    state: {
      sorting,
      columnFilters,
    },
    onColumnFiltersChange: setColumnFilters,
    getFilteredRowModel: getFilteredRowModel(),
    globalFilterFn: 'includesString',
  })

  const recordCount = records.length
  const discovery = recordDiscovery({
    isPartial,
    isFetching,
    count: recordCount,
  })

  const searchRecordsId = useId()

  return (
    <>
      <header className="flex flex-col gap-4">
        <div className="flex flex-col items-start gap-4 lg:flex-row lg:justify-between">
          <PageHeading
            parent={{ type: 'name', name }}
            className="w-full lg:flex-1 [&_a]:min-w-0 [&_a]:[overflow-wrap:anywhere]"
          >
            {discovery === 'complete' ? `Records (${recordCount})` : 'Records'}
          </PageHeading>
          {canEdit && (
            <Button
              variant="default"
              className="flex h-auto min-h-9 max-w-full items-center gap-2 whitespace-normal"
              asChild
            >
              <Link to="/$name/edit-records" params={{ name }}>
                <EditNoteIcon className="size-4" />
                Edit records
              </Link>
            </Button>
          )}
        </div>
        {recordCount > 0 && (
          <InputGroup className="bg-background rounded-sm">
            <InputGroupInput
              id={searchRecordsId}
              className="w-full"
              placeholder="Search records..."
              onChange={(event) => table.setGlobalFilter(event.target.value)}
            />
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
          </InputGroup>
        )}
      </header>
      {editLock && (
        <Alert variant="warning">
          <AlertTitle>{RECORD_EDIT_LOCK_TITLE}</AlertTitle>
          <AlertDescription>
            {/* The description is a grid: keep the inline copy in one block. */}
            <p>
              <RecordEditLockReason lock={editLock} name={name} />
            </p>
          </AlertDescription>
        </Alert>
      )}
      {discovery === 'loading' && <LoadingSpinner title="Loading records..." />}
      {discovery === 'unavailable' && (
        <NoResultsMessage
          title="Records unavailable"
          description="Couldn’t load the full record list. Try again later."
          className="mx-0"
        />
      )}
      {discovery === 'partial' && (
        <p role="status">
          {isFetching
            ? 'Looking for more records…'
            : 'Some records may be missing.'}
        </p>
      )}
      {recordCount > 0 && (
        <div className="overflow-x-auto">
          <RecordsTable
            name={name}
            table={table}
            protocolVersion={protocolVersion}
          />
        </div>
      )}
      {discovery === 'empty' && (
        <NoResultsMessage
          title="No records set"
          description="Records store information linked to this name like addresses or profile information."
          className="mx-0"
        />
      )}
    </>
  )
}
