import { match } from 'ts-pattern'
import { Alert, AlertDescription } from '@/components/ui/alert'
import type { SmartAccountStatus } from '@/features/resolver/helpers/smartAccountStatus'

/** Whether every role the account holds goes, or only the ones being revoked. */
export type RemovalExtent = 'all-roles' | 'some-roles'

/** What the ENS App loses when a smart account's roles on this resolver go. */
export const SmartAccountRemovalNotice = ({
  status,
  extent,
}: {
  readonly status: SmartAccountStatus
  readonly extent: RemovalExtent
}) => {
  const removed = extent === 'all-roles' ? 'its roles are' : 'these roles are'
  const loss =
    extent === 'all-roles'
      ? 'the ENS App will no longer be able to manage the names on this resolver'
      : 'the ENS App will no longer be able to do what these roles allow on the names on this resolver'
  // One exhaustive match: a new status fails to compile instead of falling through to the red warning.
  return match(status)
    .with('not-smart-account', () => null)
    .with('checking', () => (
      // Confirm waits for the read, so this says why instead of hiding the risk.
      <Alert>
        <AlertDescription>
          Checking whether this is an ENS App smart account before you can
          confirm.
        </AlertDescription>
      </Alert>
    ))
    .with('smart-account', () => (
      <Alert variant="destructive">
        <AlertDescription>
          {`This is an ENS App smart account. Once ${removed} removed, ${loss}.`}
        </AlertDescription>
      </Alert>
    ))
    .with('unknown', () => (
      <Alert variant="destructive">
        <AlertDescription>
          {`We couldn't check whether this is an ENS App smart account. If it is, ${loss} once ${removed} removed.`}
        </AlertDescription>
      </Alert>
    ))
    .exhaustive()
}
