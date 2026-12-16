import { CircleAlert, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DnssecDebugLink } from '@/features/dnssec-debug/components/DnssecDebugLink'
import { TransactionModal } from '@/features/transaction-manager/components/TransactionModal'
import { useSyncManagerTransaction } from '../hooks/useSyncManagerTransaction'

/**
 * Owner-only warning on the name overview (WEB-465): the connected wallet is
 * the DNS Owner (the `_ens` TXT address) but not the manager, so it can't make
 * changes until it syncs the manager role via `proveAndClaim`.
 */
export const SyncManagerBanner = ({ name }: { readonly name: string }) => {
  const { transactions, startSync, isPreparing, prepareError } =
    useSyncManagerTransaction({ name })

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-4 rounded-sm bg-message-warning-fill p-6 text-message-warning-text sm:flex-row sm:items-center">
        <CircleAlert className="size-6 shrink-0" strokeWidth={1.5} />
        <p className="flex-1 text-p">
          You cannot make changes to this name because you are the DNS Owner,
          but not the Manager. Sync Manager to Owner to fix this and make
          changes.
        </p>
        <Button
          onClick={startSync}
          disabled={isPreparing}
          className="shrink-0 self-start sm:self-auto"
        >
          <RefreshCw className="size-4" />
          {isPreparing ? 'Preparing…' : 'Sync Manager'}
        </Button>
      </div>
      {prepareError && (
        <>
          <p className="text-message-danger-text text-p">
            Could not prepare the sync — the DNS record may have changed.
            Refresh and try again.
          </p>
          <DnssecDebugLink name={name} source="sync" />
        </>
      )}
      <TransactionModal transactions={transactions} />
    </div>
  )
}
