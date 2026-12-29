import type { Completeness } from '@ens-apps/indexer/reads'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ExternalLink } from 'lucide-react'
import type { PropsWithChildren } from 'react'
import { match, P } from 'ts-pattern'
import { CopyButton } from '@/components/CopyButton'
import { DataTable } from '@/components/DataTable'
import { ErrorMessage } from '@/components/ErrorMessage'
import { NoResultsMessage } from '@/components/NoResultsMessage'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { getProfileQueryOptions } from '@/features/profile/hooks/useProfile'
import {
  type NameRecord,
  columns as recordColumns,
} from '@/features/records/components/RecordsTable/columns'
import { ResolverCollectionNotice } from '@/features/resolver/components/ResolverCollectionNotice'
import type {
  ResolverNode,
  ResolverRole,
} from '@/features/resolver/hooks/useResolverOverview'
import { useIsMobile } from '@/hooks/use-mobile'
import { cn } from '@/lib/utils'
import { extractErrorMessage } from '@/utils/errors/extractErrorMessage'
import { truncateAddress } from '@/utils/formatting/truncateAddress'
import { recordsToTableData } from '@/utils/records/recordsToTableData'
import { hasNodeName } from '../helpers/resolverNode'

export type NodeDetailSheetProps = PropsWithChildren & {
  readonly node: ResolverNode | null
  readonly roles: readonly ResolverRole[]
  /** `loading` or `error` while the roles read has not completed. */
  readonly rolesStatus: Completeness | 'loading' | 'error'
  readonly resolverAddress: string
  readonly open: boolean
  readonly setOpen: React.Dispatch<React.SetStateAction<boolean>>
}

const sidebarRecordColumns = recordColumns.filter((col) => col.id !== 'select')

const cellClassName = cn('px-4 sm:px-6', 'h-10 py-0')

const NodeRolesSection = ({
  name,
  roles,
  rolesStatus,
}: Pick<NodeDetailSheetProps, 'roles' | 'rolesStatus'> & {
  readonly name: string
}) => (
  <section className="p-6 flex flex-col gap-4">
    <div className="flex items-center justify-between">
      <h3 className="text-caps leading-none">Roles</h3>
      <Button variant="default" size="sm" asChild>
        <Link to="/$name/roles" params={{ name }}>
          <ExternalLink className="size-3.5" />
          Go to roles
        </Link>
      </Button>
    </div>
    {match(rolesStatus)
      .with('loading', () => <Skeleton className="h-6 w-full" />)
      .with('error', () => (
        <ErrorMessage compact description="Couldn’t load this node’s roles." />
      ))
      .otherwise((status) => (
        <ResolverCollectionNotice collection="roles" status={status} />
      ))}
    {match({ rolesStatus, hasRoles: roles.length > 0 })
      .with({ rolesStatus: P.union('loading', 'error') }, () => null)
      .with({ hasRoles: false, rolesStatus: 'full' }, () => (
        <NoResultsMessage
          compact
          description="No roles assigned for this node."
        />
      ))
      .with({ hasRoles: false }, () => null)
      .otherwise(() => (
        <div className="border border-border rounded-sm overflow-hidden [&_th:first-child]:pl-4 [&_td:first-child]:pl-4 [&_th:last-child]:pr-4 [&_td:last-child]:pr-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Account</TableHead>
                <TableHead>Role Bitmap</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {roles.map((role) => (
                <TableRow key={`${role.account}-${role.roleBitmap}`}>
                  <TableCell className={cn(cellClassName, 'text-smallmono')}>
                    <div className="flex items-center gap-1">
                      {truncateAddress(role.account)}
                      <CopyButton value={role.account} />
                    </div>
                  </TableCell>
                  <TableCell className={cn(cellClassName, 'text-smallmono')}>
                    {role.roleBitmap}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ))}
  </section>
)

export const NodeDetailSheet = ({
  children,
  node,
  roles,
  rolesStatus,
  resolverAddress,
  open,
  setOpen,
}: NodeDetailSheetProps) => {
  const isMobile = useIsMobile()

  const isInactive =
    !!node &&
    node.resolver?.address.toLowerCase() !== resolverAddress.toLowerCase()

  const hasName = node && hasNodeName(node)
  const {
    data: profile,
    isLoading: isLoadingRecords,
    error: recordsError,
  } = useQuery({
    ...getProfileQueryOptions({ name: hasName ? node.name : '' }),
    enabled: Boolean(hasName),
  })

  const records: NameRecord[] = profile?.records
    ? recordsToTableData(profile.records)
    : []

  return (
    <Sheet open={open} onOpenChange={setOpen} defaultOpen={false}>
      {children}
      <SheetContent
        side={isMobile ? 'bottom' : 'right'}
        className="bg-background p-0 flex flex-col h-dvh"
      >
        <div className="p-6 pb-0 shrink-0">
          <SheetHeader className="p-0 flex flex-row items-center justify-between">
            <SheetTitle className="font-sans text-h2 break-all">
              {node?.displayName ?? node?.name ?? 'Node Details'}
            </SheetTitle>
            {hasName && (
              <Button variant="default" size="sm" asChild>
                <Link to="/$name" params={{ name: node.name }}>
                  Go to name
                </Link>
              </Button>
            )}
          </SheetHeader>
        </div>

        <div className="flex-1 overflow-y-auto">
          {node && !hasName && (
            <p className="p-6 text-muted-foreground">
              No name is known for this node.
            </p>
          )}
          {hasName && (
            <div className="flex flex-col gap-0">
              {isInactive && (
                <div className="mx-6 mt-6 flex flex-col items-center justify-center gap-4 self-stretch rounded-sm bg-garnet-100 p-6 text-p text-garnet-900">
                  This node is inactive. The records and roles are read only.
                </div>
              )}
              <section className="p-6 pb-0 flex flex-col gap-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-caps leading-none">Records</h3>
                  <Button variant="default" size="sm" asChild>
                    <Link to="/$name/records" params={{ name: node.name }}>
                      <ExternalLink className="size-3.5" />
                      Go to records
                    </Link>
                  </Button>
                </div>

                {isLoadingRecords ? (
                  <div className="flex flex-col gap-2">
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-10 w-full" />
                  </div>
                ) : recordsError ? (
                  <ErrorMessage
                    compact
                    description={`Failed to load records: ${extractErrorMessage(recordsError, 'Unknown error')}`}
                  />
                ) : records.length === 0 ? (
                  <NoResultsMessage
                    compact
                    description="No records set for this node."
                  />
                ) : (
                  <div className="border border-border rounded-sm overflow-hidden [&_th:first-child]:pl-4 [&_td:first-child]:pl-4 [&_th:last-child]:pr-4 [&_td:last-child]:pr-4">
                    <DataTable columns={sidebarRecordColumns} data={records} />
                  </div>
                )}
              </section>

              <NodeRolesSection
                name={node.name}
                roles={roles}
                rolesStatus={rolesStatus}
              />
            </div>
          )}
          {!node && (
            <div className="text-muted-foreground text-center py-12">
              No node selected
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
