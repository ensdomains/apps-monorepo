import { useQuery } from '@tanstack/react-query'
import { match } from 'ts-pattern'
import type { Address } from 'viem'
import { ErrorMessage } from '@/components/ErrorMessage'
import { MessageCard } from '@/components/ui/message-card'
import { getRegistryRootRoleHoldersQueryOptions } from '@/features/roles/hooks/useRegistryRootRoleHolders'
import { useRegistryEmancipation } from '../../hooks/useRegistryEmancipation'
import { settledData } from '../../utils/pendingUpgradeRegistry'
import { hasListedBlocker } from '../../utils/registryEmancipation'

const NOT_EMANCIPATED =
  'This registry contract is not emancipated, which means accounts that manage this registry can delete, take back, or change any name in it, even names that belong to someone else.'

const StatusCard = ({
  title,
  description,
}: {
  readonly title: string
  readonly description: string
}) => (
  // Announces the status when it lands or changes after a revoke.
  <div role="status">
    <MessageCard
      className="max-w-none mx-0 my-0 rounded-lg"
      title={title}
      description={description}
    />
  </div>
)

/** Whether the registry is emancipated; the roles table marks what stops it. */
export const RegistryEmancipationStatus = ({
  address,
}: {
  readonly address: Address
}) => {
  const emancipation = useRegistryEmancipation(address)
  const holders = useQuery({
    ...getRegistryRootRoleHoldersQueryOptions({ registryAddress: address }),
    // Fresh on each visit, not on focus, so an open edit sheet isn't reset.
    refetchOnMount: 'always',
  })

  return (
    match(emancipation)
      .with('unknown', () => null)
      .with('unreadable', () => (
        <ErrorMessage
          compact
          description="Couldn't check whether this registry is emancipated. Please refresh the page."
        />
      ))
      .with('emancipated', () => (
        <StatusCard
          title="Emancipated"
          description="This registry contract is emancipated, which means no account can take back, delete or change a name in it except that name's owner."
        />
      ))
      // Waits for the holders, so the card doesn't flash the wording for unlisted blockers.
      .with('not-emancipated', () =>
        holders.isLoading ? null : (
          <StatusCard
            title="Not emancipated"
            description={
              hasListedBlocker(settledData(holders))
                ? `${NOT_EMANCIPATED} The permissions that confer that status are marked with a blue check; if those are removed this contract will be emancipated.`
                : `${NOT_EMANCIPATED} The accounts holding the roles that block it aren't listed below.`
            }
          />
        ),
      )
      .exhaustive()
  )
}
