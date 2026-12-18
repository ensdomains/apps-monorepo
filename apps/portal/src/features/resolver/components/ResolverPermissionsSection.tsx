import { ShieldAlert, ShieldCheck } from 'lucide-react'
import { match } from 'ts-pattern'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { ResolverPermissionHolderList } from '@/features/resolver/components/ResolverPermissionHolderList'
import type { ResolverHoldersSummary } from '@/features/resolver/helpers/resolverPermissionHolders'

const TITLES = {
  others: 'These addresses can edit the records of every name on this resolver',
  unconfirmed: 'Check who holds permissions on this resolver',
  'only-you': 'Only you hold permissions on this resolver',
  nobody: 'No address holds permissions on this resolver',
} as const

/** Who can edit the records of the names on a resolver, new names included. */
export const ResolverPermissionsSection = ({
  summary,
}: {
  readonly summary: ResolverHoldersSummary
}) =>
  match(summary)
    .with({ kind: 'listed' }, ({ exposure, isComplete, holders }) => {
      const isSafe = exposure === 'only-you' || exposure === 'nobody'
      return (
        <Alert variant={isSafe ? 'default' : 'warning'}>
          {isSafe ? <ShieldCheck /> : <ShieldAlert />}
          <AlertTitle>{TITLES[exposure]}</AlertTitle>
          <AlertDescription className="min-w-0">
            <p className="wrap-anywhere">
              Every address with a role here gets the same permissions on each
              name that uses this resolver, including names registered with it
              later.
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
    .with({ kind: 'unavailable' }, () => (
      <Alert variant="warning">
        <ShieldAlert />
        <AlertTitle>Resolver permissions unavailable</AlertTitle>
        <AlertDescription>
          <p>
            We couldn't read who holds permissions on this resolver, so we can't
            say who can edit the records of its names.
          </p>
        </AlertDescription>
      </Alert>
    ))
    .exhaustive()
