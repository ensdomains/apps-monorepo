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
  if (status === 'not-smart-account') return null
  // Confirm waits for the read, so this says why instead of hiding the risk.
  if (status === 'checking')
    return (
      <Alert>
        <AlertDescription>
          Checking whether this is an ENS App smart account before you can
          confirm.
        </AlertDescription>
      </Alert>
    )
  const loss =
    extent === 'all-roles'
      ? 'the ENS App will no longer be able to manage the names on this resolver'
      : 'the ENS App will no longer be able to do what these roles allow on the names on this resolver'
  return (
    <Alert variant="destructive">
      <AlertDescription>
        {match(status)
          .with(
            'smart-account',
            () =>
              `This is an ENS App smart account. Once ${extent === 'all-roles' ? 'its roles are' : 'these roles are'} removed, ${loss}.`,
          )
          .with(
            'unknown',
            () =>
              `We couldn't check whether this is an ENS App smart account. If it is, ${loss} once ${extent === 'all-roles' ? 'its roles are' : 'these roles are'} removed.`,
          )
          .exhaustive()}
      </AlertDescription>
    </Alert>
  )
}
