import { useQuery } from '@tanstack/react-query'
import { match } from 'ts-pattern'
import type { Address } from 'viem'
import { ErrorMessage } from '@/components/ErrorMessage'
import { AddressDisplay } from '@/components/table/EventsDataTable/AddressDisplay'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { getRegistryRootRoleHoldersQueryOptions } from '@/features/roles/hooks/useRegistryRootRoleHolders'
import { getIsRegistryEmancipatedQueryOptions } from '@/features/transfer/queries/getIsRegistryEmancipated'
import { getIsRegistryPendingUpgradeQueryOptions } from '../../queries/getIsRegistryPendingUpgrade'
import { getRegistryRootRoleCountsQueryOptions } from '../../queries/getRegistryRootRoleCounts'
import { settledData } from '../../utils/pendingUpgradeRegistry'
import {
  type EmancipationBlocker,
  getRegistryEmancipation,
} from '../../utils/registryEmancipation'

const NotEmancipated = ({
  blockers,
  stuckRoles,
  isHoldersError,
}: {
  readonly blockers: readonly EmancipationBlocker[]
  readonly stuckRoles: readonly string[]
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
        roles off with Edit on each account, User before the last Admin of the
        same role. Upgrade can stay: it doesn't stop emancipation.
      </p>
      {stuckRoles.length > 0 && (
        <p>
          No account holds the Admin role for{' '}
          {new Intl.ListFormat('en', { type: 'conjunction' }).format(
            stuckRoles,
          )}
          , so {stuckRoles.length === 1 ? 'it' : 'they'} can't be turned off and
          this registry can't be emancipated.
        </p>
      )}
    </AlertDescription>
  </Alert>
)

const Emancipated = () => (
  <Alert className="p-5 gap-2" variant="success">
    <AlertTitle>Emancipated</AlertTitle>
    <AlertDescription>
      No account holds registry-wide Unregister, Set Resolver or Set
      Subregistry, so no one can delete a name here or change its resolver or
      subregistry except through roles granted on that name.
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
  const holders = useQuery({
    ...getRegistryRootRoleHoldersQueryOptions({ registryAddress: address }),
    // Fresh on each visit, not on focus, so an open edit sheet isn't reset.
    refetchOnMount: 'always',
  })
  const rootRoleCounts = useQuery(
    getRegistryRootRoleCountsQueryOptions({ registryAddress: address }),
  )

  return (
    match(
      getRegistryEmancipation({
        isPendingUpgrade: settledData(pendingUpgrade),
        isEmancipated: emancipated.data,
        isEmancipationUnreadable:
          Boolean(emancipated.error) && emancipated.data === undefined,
        holders: settledData(holders),
        // A cached count is only trusted once its refresh has landed.
        rootRoleCounts: rootRoleCounts.isFetching
          ? undefined
          : settledData(rootRoleCounts),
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
      .with({ status: 'not-emancipated' }, ({ blockers, stuckRoles }) =>
        holders.isLoading ? null : (
          <NotEmancipated
            blockers={blockers}
            stuckRoles={stuckRoles}
            isHoldersError={Boolean(holders.error)}
          />
        ),
      )
      .exhaustive()
  )
}
