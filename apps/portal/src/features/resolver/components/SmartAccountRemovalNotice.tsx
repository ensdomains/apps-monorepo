import { Alert, AlertDescription } from '@/components/ui/alert'
import type { SmartAccountStatus } from '@/features/resolver/helpers/smartAccountStatus'

/** Removing a smart account's roles cuts the ENS App off from the names on this resolver. */
export const SmartAccountRemovalNotice = ({
  status,
}: {
  readonly status: SmartAccountStatus
}) => {
  if (status === 'not-smart-account') return null
  return (
    <Alert variant="destructive">
      <AlertDescription>
        {status === 'smart-account'
          ? 'This is an ENS App smart account. Once its roles are removed, the ENS App will no longer be able to manage the names on this resolver.'
          : "We couldn't check whether this is an ENS App smart account. If it is, the ENS App will no longer be able to manage the names on this resolver once its roles are removed."}
      </AlertDescription>
    </Alert>
  )
}
