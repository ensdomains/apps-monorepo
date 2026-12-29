import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { AlertCircle, AlertTriangle } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { match } from 'ts-pattern'
import { type Address, zeroAddress } from 'viem'
import { useAccount } from 'wagmi'
import { ErrorMessage } from '@/components/ErrorMessage'
import { LoadingMessage } from '@/components/LoadingMessage'
import { NameNotRegisteredMessage } from '@/components/NameNotRegisteredMessage'
import { NotFoundMessage } from '@/components/NotFoundMessage'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { MessageCard } from '@/components/ui/message-card'
import {
  type SubnameRow,
  SubnamesTable,
} from '@/features/names/components/SubnamesTable'
import { getEnsOwnerQueryOptions } from '@/features/profile/hooks/useEnsOwner'
import { useFirstToExpire } from '@/features/profile/hooks/useFirstToExpire'
import { getNameAvailabilityQueryOptions } from '@/features/profile/hooks/useNameAvailability'
import { getSubnamePagesQueryOptions } from '@/features/profile/hooks/useSubnames'
import { ChangeSubnameExpiry } from '@/features/registry/components/ChangeSubnameExpiry'
import { V1SubnamesContent } from '@/features/registry/components/V1SubnamesContent'
import { useDeleteSubname } from '@/features/registry/hooks/useDeleteSubname'
import { getHasRolesQueryOptions } from '@/features/registry/hooks/useHasRoles'
import { getIsRegistryQueryOptions } from '@/features/registry/hooks/useIsRegistry'
import { getNameRegistriesQueryOptions } from '@/features/registry/hooks/useNameRegistryDiscovery'
import { getNameResourceIdQueryOptions } from '@/features/registry/hooks/useNameResourceId'
import {
  getResourceRolesQueryOptions,
  holdsRolesOn,
} from '@/features/registry/hooks/useResourceRoles'
import {
  type SubnameDeleteStepSpec,
  useSubnameDeleteQueue,
} from '@/features/registry/hooks/useSubnameDeleteQueue'
import { getIsRegistryPendingUpgradeQueryOptions } from '@/features/registry/queries/getIsRegistryPendingUpgrade'
import { getRegistrarAccess } from '@/features/registry/utils/create-subname.helpers'
import { prepareDeleteSubnameTransaction } from '@/features/registry/utils/delete-subname.helpers'
import {
  getUpgradeGate,
  settledData,
} from '@/features/registry/utils/pendingUpgradeRegistry'
import {
  canChangeSubnameExpiration,
  getChangeExpirationBlockedReason,
} from '@/features/registry/utils/subnameExpiry'
import { hasV1Subnames } from '@/features/registry/utils/v1SubnameRows'
import { getNameRolesForAccountQueryOptions } from '@/features/roles/hooks/useNameRolesForAccount'
import { TransactionModal } from '@/features/transaction-manager/components/TransactionModal'
import type { IntentContext } from '@/features/transaction-manager/types'
import { useIndexerPages } from '@/lib/fetchNextIndexerPage'
import {
  ROOT_RESOURCE_ID,
  resourceIdForName,
  resourceIdFromChainValue,
} from '@/lib/resource/resourceId'
import { isRegistrable } from '@/utils/ens/tldHelpers'
import { extractErrorMessage } from '@/utils/errors/extractErrorMessage'
import { truncateAddress } from '@/utils/formatting/truncateAddress'
import { getEthNamesAbove, toParentExpiry } from '@/utils/names/addressNames'

export const Route = createFileRoute('/$name/subnames')({
  component: RouteComponent,
  notFoundComponent: () => <NotFoundMessage />,
})

interface NoSubregistryMessageProps {
  readonly name: string
  readonly canDeploy: boolean
}

// The served total, less the loaded rows hidden while their delete waits on the indexer.
const withoutHidden = (total: number | undefined, hidden: number) =>
  total === undefined ? undefined : total - hidden

const NoSubregistryMessage = ({
  name,
  canDeploy,
}: NoSubregistryMessageProps) => (
  <MessageCard
    variant="warning"
    icon={<AlertCircle size={24} strokeWidth={1.5} />}
    title="No subregistry"
    description={
      <p>
        This name does not have a subregistry.
        <br />
        {canDeploy
          ? 'You must deploy one to create subnames.'
          : 'You do not have permission to deploy one.'}
      </p>
    }
    actionButton={
      canDeploy
        ? {
            label: 'Deploy subregistry',
            href: `/${encodeURIComponent(name)}/registry`,
          }
        : undefined
    }
  />
)

interface InvalidSubregistryMessageProps extends NoSubregistryMessageProps {
  readonly subregistry: Address
}

const InvalidSubregistryMessage = ({
  name,
  canDeploy,
  subregistry,
}: InvalidSubregistryMessageProps) => (
  <MessageCard
    variant="warning"
    icon={<AlertCircle className="size-6" strokeWidth={1.5} />}
    title="Invalid subregistry"
    description={
      <p>
        This name's subregistry ({truncateAddress(subregistry)}) isn't an ENS
        registry, so it has no subnames to show.
        <br />
        {canDeploy
          ? 'Deploy or set a valid one to manage subnames.'
          : 'You do not have permission to change it.'}
      </p>
    }
    actionButton={
      canDeploy
        ? {
            label: 'Change subregistry',
            href: `/${encodeURIComponent(name)}/registry`,
          }
        : undefined
    }
  />
)

interface SubregistryMessageProps {
  readonly name: string
  readonly parentRegistryAddress: Address | undefined
  /** Set when the name points at a subregistry that isn't an ENS registry. */
  readonly invalidSubregistry?: Address
}

const SubregistryMessage = ({
  name,
  parentRegistryAddress,
  invalidSubregistry,
}: SubregistryMessageProps) => {
  const { address: connectedAccount } = useAccount()

  // The name's own id, not its displayed label: a label rendered `[<64 hex>]`
  // does not say which name it is, so the id is resolved once and the gate
  // asks about that (WEB-1458). No id means no permission, never root.
  const idFromName = resourceIdForName(name).unwrapOr(null)
  const { data: readNameResourceId } = useQuery({
    ...getNameResourceIdQueryOptions({
      name,
      registryAddress: parentRegistryAddress,
    }),
    enabled: idFromName === null && Boolean(parentRegistryAddress),
  })
  const nameResourceId = idFromName ?? readNameResourceId ?? null
  const { data: hasSetSubregistryRole } = useQuery({
    ...getHasRolesQueryOptions({
      registryAddress: parentRegistryAddress as Address,
      resource: nameResourceId,
      roles: ['ROLE_SET_SUBREGISTRY'],
      account: connectedAccount as Address,
    }),
    enabled:
      Boolean(parentRegistryAddress) &&
      Boolean(connectedAccount) &&
      Boolean(nameResourceId),
  })

  return invalidSubregistry ? (
    <InvalidSubregistryMessage
      name={name}
      canDeploy={Boolean(hasSetSubregistryRole)}
      subregistry={invalidSubregistry}
    />
  ) : (
    <NoSubregistryMessage
      name={name}
      canDeploy={Boolean(hasSetSubregistryRole)}
    />
  )
}

interface SubregistrySubnamesProps {
  readonly name: string
  readonly subregistryAddress: Address
}

const SubregistrySubnames = ({
  name,
  subregistryAddress,
}: SubregistrySubnamesProps) => {
  const { address: connectedAccount } = useAccount()

  // `register` checks the subregistry's root roles: ROLE_REGISTRAR for a free
  // label, ROLE_REGISTER_RESERVED for a reserved one. The create page asks the same.
  const pendingUpgrade = useQuery(
    getIsRegistryPendingUpgradeQueryOptions({
      registryAddress: subregistryAddress,
    }),
  )
  const { data: registrarAccess } = useQuery({
    ...getNameRolesForAccountQueryOptions({
      registryAddress: subregistryAddress,
      resource: ROOT_RESOURCE_ID,
      account: connectedAccount as Address,
    }),
    select: ({ decoded }) => getRegistrarAccess(decoded),
    enabled: Boolean(connectedAccount),
  })

  const {
    data: subnamePages,
    isLoading: subnamesLoading,
    error: subnamesError,
    hasNextPage,
    isFetching: isFetchingNextPage,
    isLoadMoreError,
    fetchNextPage,
  } = useIndexerPages(
    useInfiniteQuery({
      ...getSubnamePagesQueryOptions({ name, protocolVersion: 'ENSv2' }),
    }),
  )
  const subnames = useMemo(
    () => subnamePages?.pages.flatMap((page) => page.subnames),
    [subnamePages],
  )

  const {
    deleteSubnameAsync,
    isDeleting,
    error: deleteError,
  } = useDeleteSubname({
    name,
    registryAddress: subregistryAddress,
  })

  const servedNames = useMemo(
    () => subnames?.map((subname) => subname.name || ''),
    [subnames],
  )

  // Nothing is signed for a row whose on-chain id the indexer did not give
  // us: the label on screen is not a substitute for it (WEB-1458).
  const stepsFor = useCallback(
    (row: SubnameRow): readonly SubnameDeleteStepSpec[] => {
      const resourceId = row.resourceId
      if (!resourceId) return []
      return [
        {
          title: 'Delete subname',
          transactionName: `Delete ${row.name}`,
          // Matches the call deleteSubnameAsync submits (same registry, id and
          // chainId), so the modal's estimate stays byte-identical.
          prepare: ({ walletClient, chainId }: IntentContext) =>
            prepareDeleteSubnameTransaction({
              registryAddress: subregistryAddress,
              resourceId,
              walletClient,
              chainId,
              subname: row.name,
            }),
          send: (id) =>
            deleteSubnameAsync({ subname: row.name, resourceId, id }),
        },
      ]
    },
    [subregistryAddress, deleteSubnameAsync],
  )

  const {
    queue: queueForDeletion,
    transactions: deleteTransactions,
    pendingNames,
    optimisticallyDeleted,
  } = useSubnameDeleteQueue({
    connectedAccount,
    servedNames,
    stepsFor,
  })

  // Every row keeps the id the indexer holds for it. That id — not the label
  // rendered in the cell — is what the delete call and the permission check
  // are both asked about, so the row on screen and the resource in the
  // calldata can never be two different names (WEB-1458). A row whose id the
  // indexer could not give us is shown, but cannot be selected for deletion.
  const visibleSubnames = useMemo(
    () =>
      (subnames ?? [])
        .map((subname) => ({
          name: subname.name || '',
          owner: subname.owner,
          labelhash: subname.labelhash,
          protocol: subname.protocol,
          expiryDate: subname.expiryDate,
          resourceId:
            subname.protocol === 'v2'
              ? resourceIdFromChainValue(subname.labelhash).unwrapOr(null)
              : null,
        }))
        .filter((subname) => !optimisticallyDeleted.has(subname.name)),
    [subnames, optimisticallyDeleted],
  )

  // `unregister` checks ROLE_UNREGISTER on the subname's own resource, so the
  // Delete control is gated per row rather than once on the registry's root.
  //
  // The registry ORs the caller's root roles into every resource, so the root
  // question is asked first: it is one read on a key that does not change as
  // rows come and go, and a `true` settles every row without a second call.
  // Only when it is `false` is the per-row question worth asking.
  const { data: hasRootUnregisterRole, isPending: isRootUnregisterPending } =
    useQuery({
      ...getHasRolesQueryOptions({
        registryAddress: subregistryAddress,
        roles: ['ROLE_UNREGISTER'],
        account: connectedAccount as Address,
      }),
      enabled: Boolean(connectedAccount),
    })

  // `renew` checks ROLE_RENEW on the registry root only (contracts-v2 #505).
  const { data: hasRootRenewRole } = useQuery({
    ...getHasRolesQueryOptions({
      registryAddress: subregistryAddress,
      roles: ['ROLE_RENEW'],
      account: connectedAccount as Address,
    }),
    enabled: Boolean(connectedAccount),
  })
  const [changingExpiration, setChangingExpiration] =
    useState<SubnameRow | null>(null)

  // Every subname here lapses with this name and the names above it.
  const namesAbove = getEthNamesAbove(name)
  const ancestorExpiry = useFirstToExpire(namesAbove)
  const parentExpiry = toParentExpiry({
    isLoading: ancestorExpiry.isLoading,
    namesAbove,
    firstToExpire: ancestorExpiry.firstToExpire,
  })
  // A subname with no expiry of its own lasts until the first name above it expires, so that's what to extend.
  const expiresWithName =
    parentExpiry.status === 'ready' ? parentExpiry.parentExpiryName : undefined

  const unregisterResources = useMemo(
    () =>
      visibleSubnames.flatMap((subname) =>
        subname.resourceId ? [subname.resourceId.toString()] : [],
      ),
    [visibleSubnames],
  )

  const { data: perRowUnregisterRoles } = useQuery({
    ...getResourceRolesQueryOptions({
      registryAddress: subregistryAddress,
      account: connectedAccount as Address,
      roles: ['ROLE_UNREGISTER'],
      resources: unregisterResources,
    }),
    enabled:
      Boolean(connectedAccount) &&
      !isRootUnregisterPending &&
      hasRootUnregisterRole === false &&
      unregisterResources.length > 0,
    // The key carries the row list, so deleting or indexing a row makes a new
    // key. Without this the answers would blank out and the delete controls
    // would disappear for a round trip in the middle of a bulk delete.
    placeholderData: keepPreviousData,
  })

  // The rows the table renders. Built here, not below the early returns, so
  // the array identity is stable across renders — `useReactTable` re-runs its
  // row models whenever `data` changes identity.
  const subnameRows: readonly SubnameRow[] = useMemo(
    () =>
      visibleSubnames.map((subname) => ({
        name: subname.name,
        owner: subname.owner,
        labelhash: subname.labelhash,
        resourceId: subname.resourceId ?? undefined,
        deleteBlockedReason: match(subname.protocol)
          .with('v2', () => undefined)
          .with(
            'v1',
            () => 'This is a V1 subname, and it isn’t part of this name on V2.',
          )
          .with(
            null,
            () => 'Couldn’t confirm this subname is part of this name on V2.',
          )
          .exhaustive(),
        canDelete:
          subname.resourceId !== null &&
          (hasRootUnregisterRole === true ||
            holdsRolesOn(perRowUnregisterRoles, subname.resourceId)),
        expiryDate: subname.expiryDate,
        canChangeExpiration: canChangeSubnameExpiration({
          resourceId: subname.resourceId,
          expiryDate: subname.expiryDate,
          nowMs: Date.now(),
          hasRootRenewRole,
        }),
        changeExpirationBlockedReason: getChangeExpirationBlockedReason({
          expiryDate: subname.expiryDate,
          canRenew: hasRootRenewRole === true,
          expiresWithName,
        }),
      })),
    [
      visibleSubnames,
      hasRootUnregisterRole,
      perRowUnregisterRoles,
      hasRootRenewRole,
      expiresWithName,
    ],
  )

  const handleDeleteSubname = (subname: SubnameRow) =>
    queueForDeletion([subname])

  const handleClearSelected = (selected: SubnameRow[]) =>
    queueForDeletion(selected)

  if (subnamesLoading) {
    return <LoadingMessage title="Loading subnames..." />
  }

  // Whether the delete affordances exist at all. Driven by the stable root
  // answer where possible, so the select column and Clear button do not come
  // and go as the per-row answers refetch.
  const canDeleteSubname =
    hasRootUnregisterRole === true || subnameRows.some((row) => row.canDelete)

  const canCreateSubname = Boolean(
    registrarAccess?.canRegister || registrarAccess?.canRegisterReserved,
  )

  return (
    <>
      {/* Keep active dialogs mounted while reporting a failed refresh. */}
      {subnamesError ? (
        <ErrorMessage
          title="Failed to load subnames"
          description={extractErrorMessage(subnamesError, '')}
        />
      ) : (
        <SubnamesTable
          subnames={subnameRows}
          totalCount={withoutHidden(
            subnamePages?.pages[0]?.totalCount,
            (subnames?.length ?? 0) - subnameRows.length,
          )}
          onLoadMore={hasNextPage ? () => void fetchNextPage() : undefined}
          isLoadingMore={isFetchingNextPage}
          isLoadMoreError={isLoadMoreError}
          name={name}
          canCreateSubname={canCreateSubname}
          creationGate={getUpgradeGate(settledData(pendingUpgrade))}
          onDeleteSubname={canDeleteSubname ? handleDeleteSubname : undefined}
          onClearSelected={canDeleteSubname ? handleClearSelected : undefined}
          isDeleting={isDeleting}
          pendingNames={pendingNames}
          onChangeExpiration={setChangingExpiration}
          parentExpiry={parentExpiry}
        />
      )}
      {changingExpiration?.resourceId && changingExpiration.expiryDate && (
        <ChangeSubnameExpiry
          key={changingExpiration.name}
          parentName={name}
          registryAddress={subregistryAddress}
          subname={{
            name: changingExpiration.name,
            resourceId: changingExpiration.resourceId,
            expiryDate: changingExpiration.expiryDate,
          }}
          expiresWith={ancestorExpiry.firstToExpire}
          onClose={() => setChangingExpiration(null)}
        />
      )}
      {deleteError && (
        <ErrorMessage
          title="Failed to delete subname"
          description={deleteError.message}
        />
      )}
      {deleteTransactions.length > 0 && (
        <TransactionModal transactions={deleteTransactions} />
      )}
    </>
  )
}

interface SubregistryCheckProps {
  readonly name: string
  readonly subregistryAddress: Address
  readonly parentRegistryAddress: Address | undefined
}

// bigname serves subnames whatever the subregistry is now (WEB-1885).
const SubregistryCheck = ({
  name,
  subregistryAddress,
  parentRegistryAddress,
}: SubregistryCheckProps) => {
  const {
    data: isRegistry,
    isLoading,
    error,
  } = useQuery(getIsRegistryQueryOptions({ address: subregistryAddress }))

  if (isLoading) {
    return <LoadingMessage title="Checking subregistry..." />
  }

  if (error && isRegistry === undefined) {
    return (
      <ErrorMessage
        title="Failed to check subregistry"
        description={error.message}
      />
    )
  }

  if (!isRegistry) {
    return (
      <SubregistryMessage
        name={name}
        parentRegistryAddress={parentRegistryAddress}
        invalidSubregistry={subregistryAddress}
      />
    )
  }

  return (
    <SubregistrySubnames name={name} subregistryAddress={subregistryAddress} />
  )
}

interface V2SubnamesContentProps {
  readonly name: string
}

const V2SubnamesContent = ({ name }: V2SubnamesContentProps) => {
  const {
    data: registriesData,
    isLoading: registriesLoading,
    error: registriesError,
  } = useQuery(getNameRegistriesQueryOptions({ name }))

  if (registriesLoading) {
    return <LoadingMessage title="Checking registry..." />
  }

  // A failed refresh keeps the last answer, so the listing (and any delete in
  // flight) stays mounted.
  if (registriesError && !registriesData) {
    return (
      <ErrorMessage
        title="Failed to load registry"
        description={registriesError.cause?.message || registriesError.message}
      />
    )
  }

  // The subregistry is always the first element (index 0) in the registries array
  // For 2LD "foo.eth": [subregistry, ethRegistry, root]
  // For 3LD "sub.foo.eth": [subregistry, fooRegistry, ethRegistry, root]
  // For 4LD "x.sub.foo.eth": [subregistry, subRegistry, fooRegistry, ethRegistry, root]
  const subregistryAddress = registriesData?.[0]
  const parentRegistryAddress = registriesData?.[1] ?? undefined

  if (!subregistryAddress || subregistryAddress === zeroAddress) {
    return (
      <SubregistryMessage
        name={name}
        parentRegistryAddress={parentRegistryAddress}
      />
    )
  }

  return (
    <SubregistryCheck
      name={name}
      subregistryAddress={subregistryAddress}
      parentRegistryAddress={parentRegistryAddress}
    />
  )
}

interface UnregisteredSubnamesContentProps {
  readonly name: string
}

// A deleted V1 name's subnames keep their owners, and this list is where they delete them.
const UnregisteredSubnamesContent = ({
  name,
}: UnregisteredSubnamesContentProps) => {
  const {
    data,
    isLoading,
    error,
    hasNextPage,
    fetchNextPage,
    isFetching: isFetchingNextPage,
    isLoadMoreError,
  } = useIndexerPages(
    useInfiniteQuery(
      getSubnamePagesQueryOptions({ name, protocolVersion: 'ENSv1' }),
    ),
  )
  const hasSubnamesLeft = hasV1Subnames(data?.pages ?? [])
  // Kept once shown: the refresh after the last delete would unmount its transaction modal.
  const [isListed, setIsListed] = useState(false)
  if (hasSubnamesLeft && !isListed) setIsListed(true)

  if (isLoading) return <LoadingMessage title="Loading subnames..." />

  if (!hasSubnamesLeft && !isListed) {
    if (hasNextPage && error)
      return (
        <ErrorMessage
          title="Failed to load subnames"
          description={extractErrorMessage(error, '')}
        />
      )
    if (hasNextPage)
      return (
        <div className="flex flex-col items-center gap-4">
          <p>There are more entries to check for surviving ENSv1 subnames.</p>
          {isLoadMoreError && !isFetchingNextPage && (
            <p role="alert">Couldn’t load more subnames. Try again.</p>
          )}
          <Button
            variant="outline"
            disabled={isFetchingNextPage}
            onClick={() => void fetchNextPage()}
          >
            {isFetchingNextPage ? 'Loading…' : 'Load more subnames'}
          </Button>
        </div>
      )
    return (
      <>
        <NameNotRegisteredMessage
          name={name}
          description={
            <>
              <strong>{name}</strong> is not registered, so there are no
              subnames to display.
            </>
          }
        />
        {error && (
          <ErrorMessage
            compact
            description="Couldn’t check for subnames left under it. Refresh to try again."
          />
        )}
      </>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <Alert variant="warning">
        <AlertTriangle />
        <AlertTitle>Name not registered</AlertTitle>
        <AlertDescription>
          <p>
            <strong>{name}</strong> is not registered, but some of its subnames
            still have owners. Each owner can delete their own here.
          </p>
        </AlertDescription>
      </Alert>
      <V1SubnamesContent name={name} />
    </div>
  )
}

function RouteComponent() {
  const { name } = Route.useParams()

  const {
    data: ownerData,
    isLoading,
    error,
  } = useQuery(getEnsOwnerQueryOptions({ name }))

  // The v2 registry keeps returning the previous owner (latestOwner) after
  // expiry, so registration is read from the registrar's availability (true
  // only past grace) rather than owner presence.
  const availabilityQuery = useQuery({
    ...getNameAvailabilityQueryOptions({ name }),
    enabled: isRegistrable(name),
  })

  if (error) {
    return (
      <ErrorMessage
        title="Failed to fetch name data"
        description={error.cause.message}
      />
    )
  }

  if (isLoading || (availabilityQuery.isLoading && isRegistrable(name))) {
    return <LoadingMessage title="Loading name data..." />
  }

  if (availabilityQuery.error) {
    return (
      <ErrorMessage
        title="Error checking availability"
        description={
          availabilityQuery.error.cause?.message ||
          availabilityQuery.error.message
        }
      />
    )
  }

  if (availabilityQuery.data?.isAvailable || !ownerData) {
    // Keyed so another name never inherits this one's listed state.
    return <UnregisteredSubnamesContent key={name} name={name} />
  }

  // V1 names - show their subnames
  if (ownerData.protocolVersion === 'ENSv1') {
    return <V1SubnamesContent name={name} />
  }

  // V2 names
  return <V2SubnamesContent name={name} />
}
