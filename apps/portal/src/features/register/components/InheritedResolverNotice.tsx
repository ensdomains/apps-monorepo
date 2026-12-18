import { Link } from '@tanstack/react-router'
import { ShieldAlert, ShieldCheck } from 'lucide-react'
import { match } from 'ts-pattern'
import type { Address } from 'viem'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import type { InheritedResolverSummary } from '@/features/register/utils/inheritedResolverPermissions'
import { ResolverPermissionHolderList } from '@/features/resolver/components/ResolverPermissionHolderList'
import { truncateAddress } from '@/utils/formatting/truncateAddress'

type InheritedResolverNoticeProps = {
  readonly name: string
  readonly summary: InheritedResolverSummary
}

const ResolverRolesLink = ({ resolver }: { readonly resolver: Address }) => (
  <Link
    to="/resolver/$address/roles"
    params={{ address: resolver }}
    className="underline underline-offset-2"
  >
    {truncateAddress(resolver)}
  </Link>
)

const EXISTING_TITLES = {
  others: "Did you know these addresses can edit this name's records?",
  unconfirmed: 'Check who holds permissions on this resolver',
  'only-you': 'Only you hold permissions on this resolver',
  nobody: 'No address holds permissions on this resolver',
} as const

/** Who can edit a new name's records through the resolver it will get. */
export const InheritedResolverNotice = ({
  name,
  summary,
}: InheritedResolverNoticeProps) => {
  const resolverLink = <ResolverRolesLink resolver={summary.resolver} />

  return match(summary)
    .with({ kind: 'loading' }, () => (
      <LoadingSpinner title="Checking who holds permissions on this resolver..." />
    ))
    .with({ kind: 'unavailable' }, () => (
      <Alert variant="warning">
        <ShieldAlert />
        <AlertTitle>Resolver permissions unavailable</AlertTitle>
        <AlertDescription className="min-w-0">
          <p className="wrap-anywhere">
            {name} will use the resolver {resolverLink}, but we couldn't read
            who holds permissions on it. Check its roles before you register.
          </p>
        </AlertDescription>
      </Alert>
    ))
    .with({ kind: 'new' }, () => (
      <Alert>
        <ShieldCheck />
        <AlertTitle>A new resolver will be set up</AlertTitle>
        <AlertDescription className="min-w-0">
          <p className="wrap-anywhere">
            {name} will get a new resolver at{' '}
            {truncateAddress(summary.resolver)}. Only you will hold permissions
            on it.
          </p>
        </AlertDescription>
      </Alert>
    ))
    .with({ kind: 'existing' }, ({ exposure, isComplete, holders }) => {
      const isSafe = exposure === 'only-you' || exposure === 'nobody'
      return (
        <Alert variant={isSafe ? 'default' : 'warning'}>
          {isSafe ? <ShieldCheck /> : <ShieldAlert />}
          <AlertTitle>{EXISTING_TITLES[exposure]}</AlertTitle>
          <AlertDescription className="min-w-0">
            <p className="wrap-anywhere">
              {name} will use the resolver {resolverLink}. Every address with a
              role on it gets the same permissions on {name}.
            </p>
            {!isComplete && (
              <p>This list may be incomplete. Check the resolver's roles.</p>
            )}
            {holders.length > 0 && (
              <ResolverPermissionHolderList holders={holders} />
            )}
          </AlertDescription>
        </Alert>
      )
    })
    .exhaustive()
}
