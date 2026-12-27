import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarIcon, ClockIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { match, P } from 'ts-pattern'
import type { Address, Hash } from 'viem'
import { EntityBadge } from '@/components/EntityBadge'
import { ErrorMessage } from '@/components/ErrorMessage'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { ExpiresWith } from '@/features/names/components/NameExpiry'
import { useBlockExplorerTxUrl } from '@/utils/blockExplorer/useBlockExplorerUrl'
import { formatUnixDateTimeLocal } from '@/utils/formatting/formatDateTime'
import { formatTimestampDate } from '@/utils/formatting/formatTimestamp'
import { truncateAddress } from '@/utils/formatting/truncateAddress'
import {
  ethAncestorsOf,
  getResolvingExpiry,
  type ResolvingExpiry,
} from '@/utils/names/addressNames'
import type { ProtocolVersion } from '@/utils/types'
import { useFirstToExpire } from '../hooks/useFirstToExpire'
import { useGraceStatus } from '../hooks/useGraceStatus'
import {
  getNativeRegistrationQueryOptions,
  getRegistrationDataQueryOptions,
  getRegistrationTxQueryOptions,
} from '../hooks/useRegistrationData'
import { getTokenIdQueryOptions } from '../hooks/useTokenId'
import { gracePresentation } from '../registrationDecisions'
import { InfoRow } from './InfoRow'
import { Timestamp } from './Timestamp'

/**
 * "Registered" row: bigname's `registered_at`, linked to the registration
 * transaction when history has it.
 */
const IndexedRegistration = ({
  name,
  registeredAt,
}: {
  readonly name: string
  readonly registeredAt: number
}) => {
  const { data: registrationTxHash } = useQuery(
    getRegistrationTxQueryOptions({ name, registeredAt }),
  )
  return (
    <RegisteredRow
      registeredAt={registeredAt}
      registrationTxHash={registrationTxHash}
    />
  )
}

const NativeRegistration = ({
  name,
  registryAddress,
  expiry,
}: {
  readonly name: string
  readonly registryAddress: Address
  readonly expiry: number | null
}) => {
  const client = useQueryClient()
  const token = useQuery(
    getTokenIdQueryOptions({
      label: name.split('.')[0],
      registryAddress,
      expiry,
    }),
  )
  const params = {
    name,
    registryAddress,
    expiry,
    tokenId: token.data?.toString(),
  }
  // Display verified data during refresh without starting a scan under a stale token.
  const cached = client.getQueryData(
    getNativeRegistrationQueryOptions(params).queryKey,
  )
  if (token.fetchStatus !== 'idle' || token.isPending)
    return <GrantRow grant={cached} />
  return (
    <NativeGrant
      {...params}
      tokenId={token.isSuccess ? params.tokenId : undefined}
      fallback={token.isError ? cached : undefined}
    />
  )
}

type Grant =
  | { readonly registeredAt: number; readonly transactionHash: Hash }
  | null
  | undefined

const NativeGrant = ({
  fallback,
  ...params
}: Parameters<typeof getNativeRegistrationQueryOptions>[0] & {
  readonly fallback: Grant
}) => {
  const { data } = useQuery(getNativeRegistrationQueryOptions(params))
  return <GrantRow grant={data === undefined ? fallback : data} />
}

const GrantRow = ({ grant }: { readonly grant: Grant }) =>
  grant ? (
    <RegisteredRow
      registeredAt={grant.registeredAt}
      registrationTxHash={grant.transactionHash}
    />
  ) : null

const RegisteredRow = ({
  registeredAt,
  registrationTxHash,
}: {
  readonly registeredAt: number
  readonly registrationTxHash: Hash | null | undefined
}) => {
  const registrationTxUrl = useBlockExplorerTxUrl(
    registrationTxHash ?? undefined,
  )

  return (
    <InfoRow icon={CalendarIcon} label="Registered">
      {registrationTxHash ? (
        <EntityBadge
          variant="tx"
          label={formatTimestampDate(registeredAt) ?? '—'}
          etherscanHref={registrationTxUrl}
          copyValue={registrationTxHash}
        >
          {truncateAddress(registrationTxHash, 6, 4)}
        </EntityBadge>
      ) : (
        <span className="font-semi-mono">
          <Timestamp timestamp={registeredAt} />
        </span>
      )}
    </InfoRow>
  )
}

const GraceEndsRow = ({ graceEndDate }: { graceEndDate: Date }) => (
  <InfoRow icon={CalendarIcon} label="Grace ends">
    <Timestamp timestamp={Math.floor(graceEndDate.getTime() / 1000)} />
  </InfoRow>
)

/** "Expires": the name's own expiry, or the first name above it to expire, named, with `action` beside it. */
const ExpiresRow = ({
  resolving,
  action,
}: {
  readonly resolving: ResolvingExpiry
  readonly action?: ReactNode
}) =>
  match(resolving)
    .with({ type: 'own' }, ({ date }) => (
      <InfoRow icon={ClockIcon} label="Expires">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semi-mono">
            <Timestamp timestamp={Math.floor(date.getTime() / 1000)} />
          </span>
          {action}
        </span>
      </InfoRow>
    ))
    .with({ type: 'parent' }, ({ date, name }) => (
      <InfoRow icon={ClockIcon} label="Expires">
        <span className="flex flex-wrap items-center gap-x-1.5">
          <span className="font-semi-mono whitespace-nowrap">
            {formatUnixDateTimeLocal(Math.floor(date.getTime() / 1000))}
          </span>{' '}
          <ExpiresWith name={name} />
          {action && <span className="ml-1.5">{action}</span>}
        </span>
      </InfoRow>
    ))
    .with({ type: 'unread' }, () => (
      <InfoRow icon={ClockIcon} label="Expires">
        Expires with parent
      </InfoRow>
    ))
    .with({ type: 'none' }, () => null)
    .exhaustive()

interface ExpiryWithRegistrationDataProps {
  name: string
  protocolVersion: ProtocolVersion
  /** Shown beside the expiry date, such as a way to change it */
  expiryAction?: ReactNode
}

/**
 * A name's expiry, grace and registration rows. For ENSv1 "Expires" is the
 * BaseRegistrar lease, not the ENSv2 reservation bigname serves at the top
 * level, and it stays shown beside the lease's 90-day grace; an ENSv2 name in
 * grace shows when grace ends instead.
 */
export const ExpiryWithRegistrationData = ({
  name,
  protocolVersion,
  expiryAction,
}: ExpiryWithRegistrationDataProps) => {
  const grace = useGraceStatus({ name, protocolVersion })
  const { data, error, isLoading } = useQuery(
    getRegistrationDataQueryOptions({ name }),
  )
  const expiryDate = data?.expiry ? new Date(data.expiry * 1000) : null
  // An ENSv1 subname keeps resolving past its parent's lease, so only ENSv2 reads the names above.
  const ancestors =
    protocolVersion === 'ENSv2'
      ? ethAncestorsOf({ name, expiryDate, protocolVersion })
      : []
  const ancestorExpiry = useFirstToExpire(ancestors)

  if (error && !data)
    return (
      <ErrorMessage
        compact
        description="Error fetching registration data. Please refresh the page."
      />
    )

  if (isLoading)
    return <LoadingSpinner title="Loading expiry and registration data" />

  if (!data) return null

  const { graceEndDate } = gracePresentation(grace)
  const showsExpiry = protocolVersion === 'ENSv1' || !graceEndDate
  const resolving = getResolvingExpiry({
    expiryDate,
    ...(ancestors.length > 0 && {
      parentExpiryDate: ancestorExpiry.displayExpiry?.date ?? null,
      parentExpiryName: ancestorExpiry.displayExpiry?.name,
    }),
  })

  return (
    <>
      {showsExpiry &&
        (ancestorExpiry.isLoading ? (
          <InfoRow icon={ClockIcon} label="Expires">
            <span className="text-base text-muted-foreground">Loading</span>
          </InfoRow>
        ) : (
          <ExpiresRow resolving={resolving} action={expiryAction} />
        ))}
      {match(data)
        .with({ registeredAt: P.number }, ({ registeredAt }) => (
          <IndexedRegistration name={name} registeredAt={registeredAt} />
        ))
        .with(
          { registrationRegistry: P.string },
          ({ registrationRegistry }) => (
            <NativeRegistration
              key={data.expiry}
              expiry={data.expiry}
              name={name}
              registryAddress={registrationRegistry}
            />
          ),
        )
        .otherwise(() => null)}
      {graceEndDate && <GraceEndsRow graceEndDate={graceEndDate} />}
    </>
  )
}
