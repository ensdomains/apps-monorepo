import { scopeTransactionId } from '@ens-apps/transaction-manager'
import { useQuery } from '@tanstack/react-query'
import { RotateCcw } from 'lucide-react'
import { match, P } from 'ts-pattern'
import { type Address, zeroAddress } from 'viem'
import { ErrorMessage } from '@/components/ErrorMessage'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { Button } from '@/components/ui/button'
import { prepareSetSubregistryTransaction } from '@/features/registry/helpers/setSubregistry'
import { useHasSetSubregistryRole } from '@/features/registry/hooks/useHasSetSubregistryRole'
import { useSetSubregistry } from '@/features/registry/hooks/useSetSubregistry'
import { useSubregistryWriteGuard } from '@/features/registry/hooks/useSubregistryWriteGuard'
import { getIsRegistryPendingUpgradeQueryOptions } from '@/features/registry/queries/getIsRegistryPendingUpgrade'
import {
  getUpgradeGate,
  settledData,
} from '@/features/registry/utils/pendingUpgradeRegistry'
import { isRootRoleHolder } from '@/features/registry/utils/registryRoleAccess'
import { RoleAccountBadge } from '@/features/roles/components/RoleAccountBadge'
import {
  getRegistryRootRolesQueryOptions,
  type RegistryRootRoles,
} from '@/features/roles/hooks/useRegistryRootRoleHolders'
import { TransactionModal } from '@/features/transaction-manager/components/TransactionModal'
import { useFlowAttempt } from '@/features/transaction-manager/hooks/useFlowAttempt'
import { useTransactionModal } from '@/features/transaction-manager/hooks/useTransactionModal'
import { UntrustedRegistryAlert } from './UntrustedRegistryWarning'

const RESTORE_SUBREGISTRY_TX_ID = 'tx-restore-subregistry'

type RestorePreviousRegistryProps = {
  readonly name: string
  readonly previousRegistry: Address
}

/**
 * Points a detached name back at the registry it was cleared from. Only ever
 * into an empty slot: the write guard re-reads it before each write, so a
 * registry configured since the page loaded is never replaced.
 */
export const RestorePreviousRegistry = ({
  name,
  previousRegistry,
}: RestorePreviousRegistryProps) => {
  const {
    hasRole,
    isLoading,
    error,
    parentRegistry,
    connectedAddress,
    resourceId,
  } = useHasSetSubregistryRole(name)

  const pendingUpgrade = useQuery(
    getIsRegistryPendingUpgradeQueryOptions({
      registryAddress: previousRegistry,
    }),
  )
  const upgradeGate = getUpgradeGate(settledData(pendingUpgrade))
  const rootRoles = useQuery(
    getRegistryRootRolesQueryOptions({ registryAddress: previousRegistry }),
  )

  const { writeBlock, assertUnset } = useSubregistryWriteGuard({
    name,
    parentRegistry,
    resourceId,
  })

  const { closeModal, clearTransaction } = useTransactionModal()
  const attempt = useFlowAttempt()
  const txId = scopeTransactionId(RESTORE_SUBREGISTRY_TX_ID, attempt.scope)
  const { setSubregistry } = useSetSubregistry({
    name,
    resourceId,
    parentRegistry: parentRegistry ?? zeroAddress,
    id: txId,
  })
  // A landed restore swaps this view out before Done can be clicked, and the
  // last step never auto-advances, so the shared modal is closed on success too.
  const endRestore = () => {
    closeModal()
    clearTransaction()
    attempt.end()
  }

  if (isLoading) return <LoadingSpinner title="Checking permissions..." />

  if (error)
    return (
      <ErrorMessage
        compact
        description="Couldn't check whether you can restore this registry. Refresh the page to try again."
      />
    )

  if (!parentRegistry || parentRegistry === zeroAddress)
    return (
      <ErrorMessage
        compact
        description="Couldn't find the registry this name is in, so it can't be restored here. Refresh the page to try again."
      />
    )

  return (
    <>
      {match(rootRoles)
        .with({ data: P.nonNullable }, ({ data }) => (
          <PreviousRegistryControl
            name={name}
            rootRoles={data}
            connectedAddress={connectedAddress}
          />
        ))
        .with({ error: P.nonNullable }, () => (
          <ErrorMessage
            compact
            description="Couldn't check who controls the previous registry. Refresh the page to try again."
          />
        ))
        .otherwise(() => (
          <LoadingSpinner title="Checking who controls the previous registry..." />
        ))}
      <UntrustedRegistryAlert address={previousRegistry}>
        Restore it only if you trust whoever can upgrade it.
      </UntrustedRegistryAlert>
      {match({
        connectedAddress,
        hasRole,
        upgradeGate,
        areHoldersLoading: rootRoles.isPending,
      })
        .with({ upgradeGate: 'needs-upgrade' }, () => (
          <RestoreUnavailable reason="This registry has to be upgraded before a name can use it, so it can't be restored." />
        ))
        .with({ upgradeGate: 'checking' }, () => (
          <RestoreUnavailable
            reason={
              pendingUpgrade.error
                ? "Couldn't check whether the previous registry has to be upgraded. Refresh the page to try again."
                : 'Checking the previous registry...'
            }
          />
        ))
        .with({ connectedAddress: P.nullish }, () => (
          <RestoreUnavailable reason="Connect a wallet holding the Set Subregistry role to restore it." />
        ))
        .with({ hasRole: P.not(true) }, () => (
          <RestoreUnavailable reason="You need the Set Subregistry role to restore it. Ask an admin to grant it." />
        ))
        // Waits for the list so it is read before restoring; a failed read doesn't block.
        .with({ areHoldersLoading: true }, () => (
          <RestoreUnavailable reason="Checking the previous registry..." />
        ))
        .with({ connectedAddress: P.string }, ({ connectedAddress }) => (
          <Button
            type="button"
            className="w-full"
            variant="default"
            onClick={async () => {
              if (await assertUnset()) attempt.start(connectedAddress)
            }}
          >
            <RotateCcw className="size-3" />
            Restore previous registry
          </Button>
        ))
        .exhaustive()}
      {writeBlock?.kind === 'unverified' && (
        <ErrorMessage
          compact
          description={`Could not confirm this name still has no registry, so nothing was submitted: ${writeBlock.message}`}
        />
      )}
      <TransactionModal
        transactions={[
          {
            id: txId,
            title: 'Restore registry',
            transactionName: `Restore registry for ${name}`,
            intent: {
              prepare: resourceId
                ? ({ walletClient, chainId }) =>
                    prepareSetSubregistryTransaction({
                      resourceId,
                      parentRegistry,
                      subregistryAddress: previousRegistry,
                      walletClient,
                      chainId,
                    })
                : undefined,
            },
            onStart: async () => {
              // The gate can close while the dialog is open; the page then says why.
              if (upgradeGate !== 'open') return endRestore()
              if (await assertUnset())
                setSubregistry(previousRegistry, { onSuccess: endRestore })
            },
            onDone: endRestore,
          },
        ]}
      />
    </>
  )
}

/** Who holds the previous registry's root roles, and so controls the registry a restore points the name at. */
const PreviousRegistryControl = ({
  name,
  rootRoles,
  connectedAddress,
}: {
  readonly name: string
  readonly rootRoles: RegistryRootRoles
  readonly connectedAddress: Address | undefined
}) => (
  <div className="flex flex-col gap-2 text-p">
    {rootRoles.holders.length === 0 ? (
      <p>No account holds root roles on the previous registry.</p>
    ) : (
      <>
        <p>
          These accounts hold root roles on the previous registry, so they
          control it:
        </p>
        <ul className="flex flex-wrap gap-2">
          {rootRoles.holders.map(({ account }) => (
            <li key={account}>
              <RoleAccountBadge account={account} />
            </li>
          ))}
        </ul>
        {connectedAddress &&
        !isRootRoleHolder(rootRoles.holders, connectedAddress) ? (
          <p className="font-medium">
            Your connected account is not one of them. If you restore it, the
            subnames of {name} will be in a registry you don't control.
          </p>
        ) : null}
      </>
    )}
    {rootRoles.areOperatorRolesUnlisted ? (
      <p className="text-muted-foreground">
        Some roles inherited from a parent registry or granted by this
        registry's contract may not be listed.
      </p>
    ) : null}
  </div>
)

const RestoreUnavailable = ({ reason }: { readonly reason: string }) => (
  <div className="flex flex-col gap-2">
    <Button type="button" className="w-full" variant="default" disabled>
      <RotateCcw className="size-3" />
      Restore previous registry
    </Button>
    <p className="text-p text-muted-foreground">{reason}</p>
  </div>
)
