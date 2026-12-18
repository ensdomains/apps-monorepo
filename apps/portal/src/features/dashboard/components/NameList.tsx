import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { ColumnDef } from '@tanstack/react-table'
import { GripHorizontal } from 'lucide-react'
import type { Address } from 'viem/accounts'
import { DataTable } from '@/components/DataTable'
import { EntityBadge } from '@/components/EntityBadge'
import { ErrorMessage } from '@/components/ErrorMessage'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { NoResultsMessage } from '@/components/NoResultsMessage'
import { partitionOwnedNames } from '@/features/address/nameAttribution'
import { NameExpiry } from '@/features/names/components/NameExpiry'
import { NameMobileCard } from '@/features/names/components/NameMobileCard'
import { RelationBadges } from '@/features/names/components/RelationBadges'
import type { AddressNameItem } from '@/utils/names/addressNames'
import { getAddressNamesQueryOptions } from '../hooks/useAddressNames'
import {
  getAddressRoleCountsQueryOptions,
  type RoleCount,
  roleCountsOf,
  withRoleCounts,
} from '../hooks/useAddressRoleCounts'

interface NameListProps {
  readonly address: Address
  readonly limit?: number
}

type column = AddressNameItem & { readonly roleCount?: RoleCount }

const NameCell = ({ name }: { name: string }) => (
  <EntityBadge variant="name" name={name} showAvatar>
    {name}
  </EntityBadge>
)

const tableClassName = 'hidden md:block [&_th:nth-child(2)]:w-1/2'

const columns: ColumnDef<column>[] = [
  {
    accessorKey: 'name',
    header: 'Name',
    cell: ({ getValue }) => {
      const name = getValue() as AddressNameItem['name']
      return name ? <NameCell name={name} /> : null
    },
  },
  {
    id: 'expiryDate',
    header: 'Expiration',
    cell: ({ row }) => <NameExpiry {...row.original} />,
  },
  {
    id: 'relations',
    header: 'Roles',
    cell: ({ row }) => (
      <RelationBadges
        relations={row.original.relations}
        roleCount={row.original.roleCount}
      />
    ),
  },
]

export const NameList = ({ address, limit }: NameListProps) => {
  const namesQuery = useQuery(getAddressNamesQueryOptions({ address }))
  const roleCounts = roleCountsOf(
    useQuery(getAddressRoleCountsQueryOptions({ address })),
  )

  if (namesQuery.isLoading) return <LoadingSpinner title="Loading names" />

  // Registry ownership alone does not make a name the address's: any parent owner
  // can point a subname at any address. Names granted that way are kept visible, but
  // in their own group rather than among the names the address holds.
  const names = withRoleCounts(namesQuery.data ?? [], roleCounts)
  const { acquired: allData, assigned } = partitionOwnedNames(names)
  const data = limit ? allData.slice(0, limit) : allData
  // The assigned section is hidden in the limited (preview) view, so it only
  // counts as something to show when the full list is rendered.
  const showAssigned = !limit && assigned.length > 0

  if (data.length === 0 && !showAssigned && !namesQuery.error)
    return (
      <NoResultsMessage
        title="No names yet"
        description="Names owned by this address will appear here."
        className="mx-0 my-0"
      />
    )

  return (
    <div>
      {namesQuery.error && (
        <ErrorMessage
          compact
          description="Error fetching names. Please refresh the page."
          className="mb-4"
        />
      )}
      {/* Mobile view - Card layout */}
      <div className="md:hidden">
        {data.map((name) => (
          <NameMobileCard
            key={name.name}
            name={name.name}
            expiryDate={name.expiryDate}
            parentExpiryDate={name.parentExpiryDate}
            parentExpiryName={name.parentExpiryName}
            graceEndDate={name.graceEndDate}
            status={name.status}
            relations={name.relations}
            roleCount={name.roleCount}
            protocolVersion={name.protocolVersion}
            recordCount={name.recordCount}
            subdomainCount={name.subdomainCount}
            showCheckbox={false}
            expiryLabel="Expiration"
          />
        ))}
      </div>

      {/* Desktop view - Table layout */}
      {data.length > 0 && (
        <div className={tableClassName}>
          <DataTable data={data} columns={columns} />
        </div>
      )}

      {showAssigned && (
        <section className="flex flex-col gap-2 border-t border-border pt-6 mt-6">
          <h3 className="text-base font-medium">
            {`Names assigned to this address (${assigned.length})`}
          </h3>
          <p className="text-p text-muted-foreground">
            Anyone who owns a name can point a subname at any address. These
            were granted by someone else's name, not acquired by this address.
          </p>
          <div className="md:hidden">
            {assigned.map((name) => (
              <NameMobileCard
                key={name.name}
                name={name.name}
                expiryDate={name.expiryDate}
                parentExpiryDate={name.parentExpiryDate}
                parentExpiryName={name.parentExpiryName}
                graceEndDate={name.graceEndDate}
                status={name.status}
                relations={name.relations}
                roleCount={name.roleCount}
                protocolVersion={name.protocolVersion}
                recordCount={name.recordCount}
                subdomainCount={name.subdomainCount}
                showCheckbox={false}
                expiryLabel="Expiration"
              />
            ))}
          </div>
          <div className={tableClassName}>
            <DataTable data={assigned} columns={columns} />
          </div>
        </section>
      )}

      {allData.length > 0 && (
        <Link
          to="/addr/$addr/names"
          params={{ addr: address }}
          className="flex items-center justify-center gap-1 border-t border-border p-4 text-base font-medium text-muted-foreground hover:text-foreground transition-colors"
        >
          <GripHorizontal className="size-4" />
          {/* The full list shows assigned names too, so the link counts them. */}
          Go to full list ({names.length})
        </Link>
      )}
    </div>
  )
}
