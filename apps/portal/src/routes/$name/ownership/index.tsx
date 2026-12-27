import { useQuery } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'
import { ClockIcon } from 'lucide-react'
import { useConnection } from 'wagmi'
import { ErrorMessage } from '@/components/ErrorMessage'
import { LoadingMessage } from '@/components/LoadingMessage'
import { NameNotRegisteredMessage } from '@/components/NameNotRegisteredMessage'
import { NotFoundMessage } from '@/components/NotFoundMessage'
import { PageHeading } from '@/components/PageHeading'
import { Button } from '@/components/ui/button'
import { HistoryTimeline } from '@/features/history/components/HistoryTimeline'
import {
  OWNERSHIP_HISTORY_KINDS,
  OWNERSHIP_HISTORY_TYPES,
  OWNERSHIP_TYPE_LABELS,
} from '@/features/history/eventTypes'
import { ManagerActions } from '@/features/ownership/components/ManagerActions'
import { NameOwnerRow } from '@/features/ownership/components/NameOwnerRow'
import { V1NameManagerRecord } from '@/features/ownership/components/V1NameManagerRecord'
import { V2NameManagersRow } from '@/features/ownership/components/V2NameManagersRow'
import { ExpiryWithRegistrationData } from '@/features/profile/components/ExpiryWithRegistrationData'
import { GraceBanner } from '@/features/profile/components/GraceBanner'
import { ParentName } from '@/features/profile/components/ParentName'
import { getEnsOwnerQueryOptions } from '@/features/profile/hooks/useEnsOwner'
import { useGraceStatus } from '@/features/profile/hooks/useGraceStatus'
import { getNameAvailabilityQueryOptions } from '@/features/profile/hooks/useNameAvailability'
import { gracePresentation } from '@/features/profile/registrationDecisions'
import { EditSubnameExpiry } from '@/features/registry/components/EditSubnameExpiry'
import { useCanExtend } from '@/features/renew/hooks/useCanExtend'
import { TransferPrivilegeWarning } from '@/features/roles/components/PrivilegeWarnings'
import { useCanTransfer } from '@/features/transfer/hooks/useCanTransfer'
import { isRegistrable } from '@/utils/ens/tldHelpers'

export const Route = createFileRoute('/$name/ownership/')({
  component: RouteComponent,
  notFoundComponent: () => <NotFoundMessage />,
})

function RouteComponent() {
  const { name } = Route.useParams()
  const { address } = useConnection()

  const { data, isLoading, error } = useQuery(getEnsOwnerQueryOptions({ name }))

  const availabilityQuery = useQuery({
    ...getNameAvailabilityQueryOptions({ name }),
    enabled: isRegistrable(name),
  })

  const grace = useGraceStatus({
    name,
    protocolVersion: data?.protocolVersion,
  })

  const { canExtend: graceCanExtend } = useCanExtend({
    name,
    protocolVersion: data?.protocolVersion ?? 'ENSv2',
    enabled: grace.isInGrace,
  })

  const canTransfer = useCanTransfer({ name, owner: data, account: address })

  if (error)
    return (
      <ErrorMessage
        title="Failed to fetch owner"
        description={error.cause.message}
      />
    )

  if (isLoading || (availabilityQuery.isLoading && isRegistrable(name)))
    return <LoadingMessage />

  if (availabilityQuery.error)
    return (
      <ErrorMessage
        title="Error checking availability"
        description={
          availabilityQuery.error.cause?.message ||
          availabilityQuery.error.message
        }
      />
    )

  if (availabilityQuery.data?.isAvailable || !data)
    return (
      <NameNotRegisteredMessage
        name={name}
        description={
          <>
            <strong>{name}</strong> is not registered, so there is no ownership
            data to display.
          </>
        }
      />
    )

  const { ownerLabel } = gracePresentation(grace)

  return (
    <div className="flex flex-col gap-8">
      {grace.isInGrace && grace.graceEndDate && (
        <GraceBanner
          graceEndDate={grace.graceEndDate}
          canExtend={graceCanExtend}
        />
      )}
      <div className="flex flex-row items-center justify-between">
        <PageHeading parent={{ type: 'name', name }}>Ownership</PageHeading>
        <div className="flex flex-row items-center gap-2">
          <ManagerActions
            name={name}
            protocolVersion={data.protocolVersion}
            account={address}
          />
          {canTransfer && (
            <Button asChild className="gap-2">
              <Link params={{ name }} to="/$name/ownership/transfer">
                Transfer
              </Link>
            </Button>
          )}
        </div>
      </div>
      {/* Header list — same structure as the Overview/Resolver pages (WEB-649) */}
      <div className="flex flex-col">
        <ExpiryWithRegistrationData
          name={name}
          protocolVersion={data.protocolVersion}
          expiryAction={
            data.protocolVersion === 'ENSv2' && (
              <EditSubnameExpiry
                name={name}
                registryAddress={data.registryAddress}
              />
            )
          }
        />
        <NameOwnerRow
          name={name}
          label={ownerLabel}
          owner={data.owner}
          protocolVersion={data.protocolVersion}
          badge={<TransferPrivilegeWarning name={name} ownerData={data} />}
        />
        {data.protocolVersion === 'ENSv1' && (
          <V1NameManagerRecord asRow name={name} />
        )}
        {data.protocolVersion === 'ENSv2' && (
          <V2NameManagersRow
            name={name}
            registryAddress={data.registryAddress}
            owner={data.owner}
          />
        )}
        <ParentName asRow name={name} />
      </div>
      <HistoryTimeline
        name={name}
        scope={OWNERSHIP_HISTORY_TYPES}
        kinds={OWNERSHIP_HISTORY_KINDS}
        typeLabels={OWNERSHIP_TYPE_LABELS}
        heading={<h2 className="text-caps text-foreground">History</h2>}
        emptyTitle="No ownership history"
        emptyDescription="Registrations, renewals and transfers for this name will appear here as they happen."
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
