import { useQuery } from '@tanstack/react-query'
import { match } from 'ts-pattern'
import type { Address } from 'viem'
import { ErrorMessage } from '@/components/ErrorMessage'
import { AddressDisplay } from '@/components/table/EventsDataTable/AddressDisplay'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { getRegistryRootRoleHoldersQueryOptions } from '@/features/roles/hooks/useRegistryRootRoleHolders'
import { getIsRegistryEmancipatedQueryOptions } from '@/features/transfer/queries/getIsRegistryEmancipated'
import { getIsRegistryPendingUpgradeQueryOptions } from '../../queries/getIsRegistryPendingUpgrade'
import { settledData } from '../../utils/pendingUpgradeRegistry'
import {
  type EmancipationBlocker,
  getRegistryEmancipation,
} from '../../utils/registryEmancipation'

const NotEmancipated = ({
  blockers,
  isHoldersError,
}: {
  readonly blockers: readonly EmancipationBlocker[]
  readonly isHoldersError: boolean
}) => (
  <Alert className="p-5 gap-2" variant="neutral">
    <AlertTitle>Not emancipated</AlertTitle>
    <AlertDescription className="flex flex-col gap-3">
      {blockers.length > 0 ? (
        <>
          <p>These registry-wide roles block emancipation:</p>
          <ul className="flex flex-col gap-2">
            {blockers.map(({ account, switches }) => (
              <li key={account} className="flex flex-col gap-1">
                <AddressDisplay address={account} />
                <span className="text-muted-foreground">
                  {switches.join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>
          Some accounts hold registry-wide roles that block emancipation.
          {isHoldersError && " Couldn't load which accounts they are."}
        </p>
      )}
      <p>
        Unregister, Set Resolver and Set Subregistry let their holders delete or
        change any name in this registry.
      </p>
      <p>
        To emancipate it, turn these roles off with Edit on each account. Turn
        off User before Admin: once no one has a role's Admin, its User can't be
        turned off. Upgrade can stay, as it doesn't block emancipation.
      </p>
    </AlertDescription>
  </Alert>
)

const Emancipated = () => (
  <Alert className="p-5 gap-2" variant="success">
    <AlertTitle>Emancipated</AlertTitle>
    <AlertDescription>
      No one holds registry-wide Unregister, Set Resolver or Set Subregistry.
      Only roles granted on a name can delete it or change its resolver or
      subregistry.
    </AlertDescription>
  </Alert>
)

/** Whether the registry is emancipated, and which roles stop it if not. */
export const RegistryEmancipationStatus = ({
  address,
}: {
  readonly address: Address
}) => {
  const pendingUpgrade = useQuery(
    getIsRegistryPendingUpgradeQueryOptions({ registryAddress: address }),
  )
  const isPendingUpgrade = settledData(pendingUpgrade)
  const emancipated = useQuery({
    ...getIsRegistryEmancipatedQueryOptions({ registryAddress: address }),
    // Only a registry confirmed not to need an upgrade gets a card.
    enabled: isPendingUpgrade === false,
  })
  const holders = useQuery({
    ...getRegistryRootRoleHoldersQueryOptions({ registryAddress: address }),
    // Fresh on each visit, not on focus, so an open edit sheet isn't reset.
    refetchOnMount: 'always',
  })

  return (
    match(
      getRegistryEmancipation({
        isPendingUpgrade,
        isEmancipated: emancipated.data,
        isEmancipationUnreadable:
          Boolean(emancipated.error) && emancipated.data === undefined,
        holders: settledData(holders),
      }),
    )
      .with({ status: 'unknown' }, () => null)
      .with({ status: 'unreadable' }, () => (
        <ErrorMessage
          compact
          description="Couldn't check whether this registry is emancipated. Please refresh the page."
        />
      ))
      .with({ status: 'emancipated' }, () => <Emancipated />)
      // Waits for the holders, so the card doesn't flash the wording for unlisted accounts.
      .with({ status: 'not-emancipated' }, ({ blockers }) =>
        holders.isLoading ? null : (
          <NotEmancipated
            blockers={blockers}
            isHoldersError={Boolean(holders.error)}
          />
        ),
      )
      .exhaustive()
  )
}
