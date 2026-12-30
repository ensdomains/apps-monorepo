import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { match, P } from 'ts-pattern'
import type { Address } from 'viem'
import { useConnection } from 'wagmi'
import { EntityBadge } from '@/components/EntityBadge'
import { ErrorMessage } from '@/components/ErrorMessage'
import { LoadingMessage } from '@/components/LoadingMessage'
import { NoResultsMessage } from '@/components/NoResultsMessage'
import { NotFoundMessage } from '@/components/NotFoundMessage'
import { PageHeading } from '@/components/PageHeading'
import { Button } from '@/components/ui/button'
import { ResolverAddUserSheet } from '@/features/resolver/components/ResolverAddUserSheet'
import { ResolverCollectionNotice } from '@/features/resolver/components/ResolverCollectionNotice'
import { ResolverRolesTable } from '@/features/resolver/components/ResolverRolesTable'
import { useResolverCallerAdminRoles } from '@/features/resolver/hooks/useResolverCallerAdminRoles'
import { getResolverOverviewQueryOptions } from '@/features/resolver/hooks/useResolverOverview'
import { RoleContractGate } from '@/features/roles/components/RoleContractGate'
import {
  resolverAdminRoleOf,
  resolverPermissions,
} from '@/lib/roles/resolverRoles'
import { truncateAddress } from '@/utils/formatting/truncateAddress'
import { queryClient } from '@/utils/queryClient'

export const Route = createFileRoute('/resolver/$address/roles/')({
  component: RouteComponent,
  notFoundComponent: () => <NotFoundMessage />,
  loader: ({ params }) => {
    return queryClient.prefetchQuery(
      getResolverOverviewQueryOptions({
        address: params.address,
      }),
    )
  },
})

function RouteComponent() {
  const { address } = Route.useParams()

  // Only an allowlisted PermissionedResolver gets the resolver role schema: a
  // registry shares EnhancedAccessControl, so these bits would mean something
  // else there.
  return (
    <RoleContractGate address={address} expected="permissioned-resolver">
      <ResolverRoles address={address} />
    </RoleContractGate>
  )
}

const ResolverRoles = ({ address }: { readonly address: Address }) => {
  const { address: accountAddress } = useConnection()
  const [addUserOpen, setAddUserOpen] = useState(false)

  const {
    data: resolver,
    status,
    error,
  } = useQuery(getResolverOverviewQueryOptions({ address }))

  const rootAdminRoles = useResolverCallerAdminRoles({
    resolverAddress: address,
    resource: null,
    account: accountAddress,
  })

  const canManageRoles = resolverPermissions.some((permission) =>
    rootAdminRoles.has(resolverAdminRoleOf(permission.key)),
  )

  // Pending, not isLoading: a first read paused offline has no data and must not read as empty.
  if (status === 'pending') return <LoadingMessage />
  if (error)
    return (
      <ErrorMessage
        compact
        description="Error fetching roles. Please refresh the page."
      />
    )

  const roles = resolver?.roles ?? []

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col">
        <div className="flex items-center justify-between">
          <PageHeading parent={{ type: 'resolver', address }}>
            Roles
          </PageHeading>
          {accountAddress && canManageRoles && (
            <Button
              variant="default"
              className="flex items-center gap-2"
              onClick={() => setAddUserOpen(true)}
            >
              <Plus className="size-4" />
              Add user
            </Button>
          )}
        </div>
        <EntityBadge variant="contract" address={address}>
          {truncateAddress(address)}
        </EntityBadge>
      </div>
      <ResolverCollectionNotice
        collection="roles"
        status={resolver?.rolesStatus}
      />
      {match(resolver)
        // A null overview means the indexer has never seen this resolver, not that nobody holds a role.
        .with(null, () => (
          <NoResultsMessage
            title="Roles unavailable"
            description="The indexer has no record of this resolver yet, so its role holders can't be listed."
            className="mx-0"
          />
        ))
        .when(
          () => roles.length > 0,
          () => (
            <ResolverRolesTable
              roles={roles}
              isComplete={resolver?.rolesStatus === 'full'}
              namedResources={resolver?.namedResources ?? []}
              resolverAddress={address}
              canManageRoles={canManageRoles}
            />
          ),
        )
        .with({ rolesStatus: P.not('full') }, () => null)
        .otherwise(() => (
          <NoResultsMessage
            title="No role holders yet"
            description="Accounts with roles on this resolver will appear here."
            className="mx-0"
          />
        ))}
      <ResolverAddUserSheet
        open={addUserOpen}
        onOpenChange={setAddUserOpen}
        resolverAddress={address}
        rootAdminRoles={rootAdminRoles}
      />
    </div>
  )
}
