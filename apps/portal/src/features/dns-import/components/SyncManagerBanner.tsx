import { CircleAlert, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import type { Address } from 'viem'
import { Button } from '@/components/ui/button'
import { dnsRegistrarV2 } from '@/config'
import { DnssecDebugLink } from '@/features/dnssec-debug/components/DnssecDebugLink'
import { TransactionModal } from '@/features/transaction-manager/components/TransactionModal'
import type { OldResolverChoice } from '../helpers/oldResolver'
import { useDnsImportTransactions } from '../hooks/useDnsImportTransactions'
import { useSyncManagerTransaction } from '../hooks/useSyncManagerTransaction'
import { OldResolverQuestion } from './OldResolverQuestion'

/**
 * Owner-only warning on the name overview (WEB-465): the connected wallet is
 * the DNS Owner (the `_ens` TXT address) but not the manager, so it can't make
 * changes until it syncs the manager role via `proveAndClaim`.
 */
const V1SyncManagerBanner = ({ name }: { readonly name: string }) => {
  const { transactions, startSync, isPreparing, prepareError } =
    useSyncManagerTransaction({ name })

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-6 rounded-sm bg-message-warning-fill text-message-warning-text">
        <CircleAlert className="size-6 shrink-0" strokeWidth={1.5} />
        <p className="text-p flex-1">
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
          <p className="text-p text-message-danger-text">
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

/** The same fix on ENSv2: the import of the DNS owner, from the name page. */
const V2SyncManagerBanner = ({
  name,
  registrarAddress,
}: {
  readonly name: string
  readonly registrarAddress: Address
}) => {
  const [choice, setChoice] = useState<OldResolverChoice | null>(null)
  const {
    transactions,
    startImport,
    isStarted,
    isReady,
    isProofError,
    claimError,
    oldResolver,
  } = useDnsImportTransactions({
    name,
    registrarV2: registrarAddress,
    mode: 'claim',
    customResolver: null,
    oldResolverChoice: choice,
    enabled: true,
  })

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-6 rounded-sm bg-message-warning-fill text-message-warning-text">
        <CircleAlert className="size-6 shrink-0" strokeWidth={1.5} />
        <p className="text-p flex-1">
          ENS still lists the previous owner. Import this name again to update
          it.
        </p>
        <Button
          onClick={startImport}
          disabled={!isReady}
          className="shrink-0 self-start sm:self-auto"
        >
          <RefreshCw className="size-4" />
          Import again
        </Button>
      </div>
      {oldResolver && (
        <OldResolverQuestion
          resolver={oldResolver}
          choice={choice}
          onChoiceChange={setChoice}
        />
      )}
      {(claimError || isProofError) && (
        <>
          <p className="text-p text-message-danger-text">
            {claimError ??
              'Could not prepare the DNSSEC proof for this import.'}
          </p>
          <DnssecDebugLink name={name} source="sync" />
        </>
      )}
      <TransactionModal transactions={isStarted ? transactions : []} />
    </div>
  )
}

export const SyncManagerBanner = ({ name }: { readonly name: string }) =>
  dnsRegistrarV2 ? (
    <V2SyncManagerBanner name={name} registrarAddress={dnsRegistrarV2} />
  ) : (
    <V1SyncManagerBanner name={name} />
  )
