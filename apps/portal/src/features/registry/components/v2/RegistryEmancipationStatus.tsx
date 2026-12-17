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
          <p>These registry-wide roles keep it from being emancipated:</p>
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
          Some accounts hold registry-wide roles that keep it from being
          emancipated.
          {isHoldersError && " Couldn't load which accounts they are."}
        </p>
      )}
      <p>
        Unregister, Set Resolver and Set Subregistry let their holders delete or
        change any name here. To emancipate the registry, an admin turns these
        roles off with Edit on each account. Upgrade can stay: it doesn't stop
        emancipation.
      </p>
    </AlertDescription>
  </Alert>
)

const Emancipated = () => (
  <Alert className="p-5 gap-2" variant="success">
    <AlertTitle>Emancipated</AlertTitle>
    <AlertDescription>
      Nobody holds registry-wide Unregister, Set Resolver or Set Subregistry, so
      only each name's owner and the accounts they add can change it.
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
  const emancipated = useQuery(
    getIsRegistryEmancipatedQueryOptions({ registryAddress: address }),
  )
  const holders = useQuery(
    getRegistryRootRoleHoldersQueryOptions({ registryAddress: address }),
  )

  return (
    match(
      getRegistryEmancipation({
        isPendingUpgrade: settledData(pendingUpgrade),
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
