import { hasResolvedRecords } from '@ens-apps/utils/hasResolvedRecords'
import type { GetRecordsReturnType } from '@ensdomains/ensjs/public'
import { useQueries, useQuery } from '@tanstack/react-query'
import { createFileRoute, Link, useParams } from '@tanstack/react-router'
import type { GetEnsResolverErrorType } from '@wagmi/core'
import { ClockIcon } from 'lucide-react'
import type { ReactElement } from 'react'
import { ExternalLink } from 'react-external-link'
import { type Address, namehash, zeroAddress } from 'viem'
import { getEnsResolverQueryOptions } from 'wagmi/query'
import { EditNoteIcon } from '@/assets/icons'
import { EntityBadge } from '@/components/EntityBadge'
import { ErrorMessage } from '@/components/ErrorMessage'
import { LoadingMessage } from '@/components/LoadingMessage'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { NameNotRegisteredMessage } from '@/components/NameNotRegisteredMessage'
import { NotFoundMessage } from '@/components/NotFoundMessage'
import { PageHeading } from '@/components/PageHeading'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { chain } from '@/config'
import { useDnsOffchainName } from '@/features/dns-import/hooks/useDnsOffchainName'
import { HistoryTimeline } from '@/features/history/components/HistoryTimeline'
import { RESOLVER_HISTORY_TYPES } from '@/features/history/eventTypes'
import { IncompleteProfile } from '@/features/profile/components/IncompleteProfile'
import { InfoRow } from '@/features/profile/components/InfoRow'
import {
  type GetEnsOwnerReturnType,
  getEnsOwnerQueryOptions,
} from '@/features/profile/hooks/useEnsOwner'
import { getNameAvailabilityQueryOptions } from '@/features/profile/hooks/useNameAvailability'
import { getProfileQueryOptions } from '@/features/profile/hooks/useProfile'
import { useCanSetResolver } from '@/features/resolver/hooks/useCanSetResolver'
import { getIsPermissionedResolverQueryOptions } from '@/features/resolver/hooks/useIsPermissionedResolver'
import {
  formatRoleHolderCount,
  getResolverOverviewQueryOptions,
} from '@/features/resolver/hooks/useResolverOverview'
import { ResolverPrivilegeWarning } from '@/features/roles/components/PrivilegeWarnings'
import { getSupportsInterfacesQueryOptions } from '@/hooks/useSupportsInterfaces'
import {
  RESOLVER_FEATURES,
  RESOLVER_INTERFACE_IDS,
  type ResolverInterfaceName,
} from '@/lib/constants/resolverInterfaceIds'
import {
  isOfficialPublicResolver,
  universalResolverAddress,
} from '@/lib/constants/universalResolver'
import { wagmiConfig } from '@/lib/wagmi'
import { is2LD, isRegistrable } from '@/utils/ens/tldHelpers'
import { extractErrorMessage } from '@/utils/errors/extractErrorMessage'

export const Route = createFileRoute('/$name/resolver')({
  component: RouteComponent,
  notFoundComponent: () => <NotFoundMessage />,
})

const blockExplorerUrl = chain.blockExplorers.default.url

const interfaceNamesById = Object.entries(RESOLVER_INTERFACE_IDS).map(
  ([name, value]) => [value, name as ResolverInterfaceName] as const,
)

interface EditButtonsProps {
  name: string
  resolverAddress?: Address
}

const EditButtons = ({ name, resolverAddress }: EditButtonsProps) => {
  const { canSet } = useCanSetResolver({ name })

  if (!canSet) return null
  if (!resolverAddress || resolverAddress === zeroAddress) return null

  return (
    <Button variant="default" className="flex items-center gap-2" asChild>
      <Link to="/$name/change-resolver" params={{ name }}>
        <EditNoteIcon className="size-4" />
        Change resolver
      </Link>
    </Button>
  )
}

const ResolverAddressValue = ({ address }: { address: Address }) => (
  <EntityBadge
    variant="contract"
    address={address}
    etherscanHref={`${blockExplorerUrl}/address/${address}`}
    format="truncate"
  >
    {address}
  </EntityBadge>
)

const FeatureLinks = ({ resolverAddress }: { resolverAddress: Address }) => {
  const { data, isLoading, error } = useQuery(
    getSupportsInterfacesQueryOptions({
      address: resolverAddress,
      interfaces: Object.values(RESOLVER_INTERFACE_IDS),
    }),
  )

  if (isLoading) return <LoadingSpinner title="Loading interfaces..." />
  if (error)
    return (
      <ErrorMessage
        compact
        description="Error fetching interfaces. Please refresh the page."
      />
    )
  if (!data)
    return <div className="text-base text-muted-foreground">No data</div>

  const features = data
    .flatMap((supported, index) => {
      if (!supported) return []
      const [, name] = interfaceNamesById[index] ?? []
      if (!name) return []
      const feature = RESOLVER_FEATURES[name]
      if (!feature) return []
      return [feature]
    })
    .filter((feature, index, list) => {
      return list.findIndex((item) => item.name === feature.name) === index
    })

  if (features.length === 0)
    return (
      <div className="text-base text-muted-foreground">
        No interfaces detected
      </div>
    )

  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2 text-p text-foreground">
      {features.map((feature) => (
        <ExternalLink
          key={feature.name}
          href={feature.link}
          className="underline transition-colors hover:text-primary"
        >
          {feature.name}
        </ExternalLink>
      ))}
    </div>
  )
}

const RoleHolderCount = ({
  resolverAddress,
}: {
  readonly resolverAddress: Address
}) => {
  const {
    data: resolver,
    isLoading,
    error,
  } = useQuery(getResolverOverviewQueryOptions({ address: resolverAddress }))

  if (isLoading)
    return (
      <span className="text-muted-foreground">Loading role holders...</span>
    )
  if (error)
    return (
      <span className="text-destructive">Failed to load role holders.</span>
    )

  return (
    <span>
      {formatRoleHolderCount(resolver?.roleHolderCount, resolver?.rolesStatus)}.
    </span>
  )
}

/**
 * Flags an owner who can't change the name's own resolver slot. Shown even when
 * the resolver above is inherited from an ancestor: a locked, empty slot means
 * the name is stuck with that inherited one.
 */
const ResolverWarning = ({
  name,
  ownerData,
}: {
  readonly name: string
  readonly ownerData: GetEnsOwnerReturnType | undefined
}) =>
  ownerData ? (
    <ResolverPrivilegeWarning name={name} ownerData={ownerData} />
  ) : null

const ResolverInfoList = ({
  resolverAddress,
  name,
  ownerData,
  type,
  docsHref,
  isPermissioned,
}: {
  resolverAddress: Address
  name: string
  readonly ownerData: GetEnsOwnerReturnType | undefined
  type: string
  /** Official-resolver docs link — renders the audited notice in the Type row. */
  docsHref?: string
  /** Only a PermissionedResolver has resolver roles. */
  readonly isPermissioned?: boolean
}) => {
  const { data: resolver } = useQuery(
    getResolverOverviewQueryOptions({ address: resolverAddress }),
  )
  const isLinked = resolver?.links.some((l) => l.name === name) ?? false
  const nodeHash = namehash(name)

  return (
    <div className="flex flex-col">
      <InfoRow label="Type">
        {docsHref ? (
          <p className="text-p text-foreground">
            This is an instance of the official{' '}
            <ExternalLink href={docsHref} className="underline">
              {type}
            </ExternalLink>
            . It is audited and is considered secure.
          </p>
        ) : (
          <span className="text-base text-foreground">{type}</span>
        )}
      </InfoRow>
      <InfoRow label="Contract">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <ResolverAddressValue address={resolverAddress} />
          <ResolverWarning name={name} ownerData={ownerData} />
        </div>
      </InfoRow>
      <InfoRow label="Node">
        <div className="flex min-w-0 items-center gap-2">
          <EntityBadge variant="name" name={name} showAvatar format="truncate">
            {name}
          </EntityBadge>
          {isLinked && <Badge variant="outline">Linked</Badge>}
        </div>
      </InfoRow>
      <InfoRow label="Namehash">
        <span className="text-entity-base text-foreground break-all">
          {nodeHash}
        </span>
      </InfoRow>
      <InfoRow label="Interfaces">
        <div>
          <FeatureLinks resolverAddress={resolverAddress} />
        </div>
      </InfoRow>
      {isPermissioned && (
        <InfoRow label="Permissions">
          <p className="text-p text-foreground">
            <RoleHolderCount resolverAddress={resolverAddress} />{' '}
            <Link
              to="/resolver/$address"
              params={{ address: resolverAddress }}
              className="underline"
            >
              View and manage
            </Link>{' '}
            on this contract's page.
          </p>
        </InfoRow>
      )}
    </div>
  )
}

interface ResolverViewProps {
  name: string
  resolverAddress: Address
  readonly ownerData: GetEnsOwnerReturnType | undefined
}

const ResolverView = ({
  name,
  resolverAddress,
  ownerData,
}: ResolverViewProps) => {
  const permissionedResolverQuery = useQuery(
    getIsPermissionedResolverQueryOptions({ resolverAddress }),
  )

  const isPublicResolver = isOfficialPublicResolver(resolverAddress)

  if (permissionedResolverQuery.isLoading) {
    return <LoadingSpinner title="Loading resolver info..." />
  }

  if (permissionedResolverQuery.error) {
    return (
      <ErrorMessage
        title="Error loading resolver details"
        description={String(permissionedResolverQuery.error.cause ?? '')}
      />
    )
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <PageHeading parent={{ type: 'name', name }}>Resolver</PageHeading>
        <EditButtons name={name} resolverAddress={resolverAddress} />
      </div>

      {permissionedResolverQuery.data ? (
        <ResolverInfoList
          name={name}
          resolverAddress={resolverAddress}
          ownerData={ownerData}
          type="ENS Permissioned Resolver"
          docsHref="https://github.com/ensdomains/contracts-v2/blob/main/contracts/src/resolver/PermissionedResolver.sol"
          isPermissioned
        />
      ) : isPublicResolver ? (
        <ResolverInfoList
          name={name}
          resolverAddress={resolverAddress}
          ownerData={ownerData}
          type="ENS Public Resolver"
          docsHref="https://docs.ens.domains/resolvers/public/"
        />
      ) : (
        <ResolverInfoList
          name={name}
          resolverAddress={resolverAddress}
          ownerData={ownerData}
          type="Custom Resolver"
        />
      )}

      <HistoryTimeline
        name={name}
        scope={RESOLVER_HISTORY_TYPES}
        showFilters={false}
        emptyTitle="No resolver history"
        emptyDescription="Resolver changes and record writes for this name will appear here as they happen."
        heading={<h2 className="text-caps text-foreground">History</h2>}
        action={
          <Button variant="outline" size="xs" asChild>
            <Link to="/$name/history" params={{ name }}>
              <ClockIcon className="size-4" />
              Full history
            </Link>
          </Button>
        }
      />
    </div>
  )
}

const SetResolverButton = ({ name }: { name: string }) => {
  const { canSet } = useCanSetResolver({ name })

  if (!canSet) return null

  return (
    <Button variant="default" className="flex items-center gap-2" asChild>
      <Link to="/$name/change-resolver" params={{ name }}>
        <EditNoteIcon className="size-4" />
        Set resolver
      </Link>
    </Button>
  )
}

const NoResolverSet = ({
  name,
  ownerData,
}: {
  readonly name: string
  readonly ownerData: GetEnsOwnerReturnType | undefined
}) => {
  return (
    <div className="flex flex-col gap-8">
      <PageHeading parent={{ type: 'name', name }}>Resolver</PageHeading>
      <div className="flex items-center gap-4 rounded-sm bg-accent-fill/40 p-6">
        <p className="flex-1 text-p text-muted-foreground">
          This name does not have a resolver set.
        </p>
        <ResolverWarning name={name} ownerData={ownerData} />
        <SetResolverButton name={name} />
      </div>
    </div>
  )
}

/**
 * What to show instead of the resolver for an ownerless name, if anything:
 * only its records show that it exists (an offchain, CCIP-Read subname).
 */
const getOwnerlessFallback = ({
  isOwnerless,
  profileQuery,
  notRegistered,
}: {
  readonly isOwnerless: boolean
  readonly profileQuery: {
    readonly isLoading: boolean
    readonly error: unknown
    readonly isFetching: boolean
    readonly data?: {
      readonly records?: GetRecordsReturnType
      readonly isPartial?: boolean
    }
  }
  readonly notRegistered: ReactElement
}) => {
  if (!isOwnerless) return null
  if (profileQuery.isLoading) return <LoadingMessage />
  if (profileQuery.error)
    return (
      <ErrorMessage
        title="Error loading records"
        description={extractErrorMessage(profileQuery.error)}
      />
    )
  if (hasResolvedRecords(profileQuery.data?.records)) return null
  return profileQuery.data?.isPartial ? (
    <IncompleteProfile isFetching={profileQuery.isFetching} />
  ) : (
    notRegistered
  )
}

function RouteComponent() {
  const { name } = useParams({ from: '/$name/resolver' })

  const [ownerQuery, resolverQuery] = useQueries({
    queries: [
      getEnsOwnerQueryOptions({ name }),
      {
        ...getEnsResolverQueryOptions(wagmiConfig, {
          name,
          universalResolverAddress,
        }),
        // useQueries reads each query's error type off `throwOnError`, and
        // wagmi's factory returns query-core options, which have no such field
        // — so TError falls back to DefaultError and collides with the
        // factory's own `retry: RetryValue<GetEnsResolverErrorType>`. Naming
        // the error here is what restores the narrowed type the
        // ChainDoesNotSupportContract branch below reads. `false` is already
        // the default, so behaviour is unchanged.
        throwOnError: (_error: GetEnsResolverErrorType) => false,
      },
    ],
  })

  // Whether the name is registered is a chain-state question: the v2 registry
  // keeps returning the previous owner (latestOwner) after expiry, so use the
  // registrar's availability (true only past grace) instead of owner presence.
  const availabilityQuery = useQuery({
    ...getNameAvailabilityQueryOptions({ name }),
    enabled: isRegistrable(name),
  })

  // A gasless DNS name has no registry entry by design, yet the
  // UniversalResolver still finds a resolver for it (by wildcard).
  const offchain = useDnsOffchainName({ name, owner: ownerQuery.data })
  // So does an offchain (CCIP-Read) subname; its records show it exists.
  const profileQuery = useQuery({
    ...getProfileQueryOptions({ name }),
    enabled: !is2LD(name),
  })

  if (ownerQuery.error) {
    return (
      <ErrorMessage
        title={ownerQuery.error.cause.name}
        description={ownerQuery.error.cause.message}
      />
    )
  }

  if (resolverQuery.error) {
    if (resolverQuery.error.name === 'ChainDoesNotSupportContract')
      return <ErrorMessage title="Chain does not have UniversalResolver" />
    return (
      <ErrorMessage
        title="Error loading resolver"
        description={extractErrorMessage(resolverQuery.error, '')}
      />
    )
  }

  if (
    ownerQuery.isLoading ||
    resolverQuery.isLoading ||
    offchain.isLoading ||
    (availabilityQuery.isLoading && isRegistrable(name))
  )
    return <LoadingMessage />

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

  const notRegistered = (
    <NameNotRegisteredMessage
      name={name}
      description={
        <>
          <strong>{name}</strong> is not registered, so there is no resolver
          data to display.
        </>
      }
    />
  )
  if (availabilityQuery.data?.isAvailable) return notRegistered

  const ownerlessFallback = getOwnerlessFallback({
    isOwnerless: !ownerQuery.data && !offchain.resolvedAddress,
    profileQuery,
    notRegistered,
  })
  if (ownerlessFallback) return ownerlessFallback

  const resolverAddress = resolverQuery.data

  if (resolverAddress) {
    if (resolverAddress === zeroAddress) {
      return <NoResolverSet name={name} ownerData={ownerQuery.data} />
    }
    return (
      <ResolverView
        name={name}
        resolverAddress={resolverAddress}
        ownerData={ownerQuery.data}
      />
    )
  }

  return (
    <ErrorMessage
      title="Unable to load resolver"
      description="Could not find resolver address."
    />
  )
}
