import { match } from 'ts-pattern'
import type { Address } from 'viem'
import type { ResolverPermissionHolder } from '@/features/resolver/helpers/resolverPermissionHolders'
import { RoleAccountBadge } from '@/features/roles/components/RoleAccountBadge'

/** Each account with a role on a resolver, and what its roles allow. */
export const ResolverPermissionHolderList = ({
  holders,
}: {
  readonly holders: readonly ResolverPermissionHolder[]
}) => (
  // The badge's hover chips are wider than a phone screen; clipped here so the page does not scroll sideways.
  <ul
    className="flex flex-col gap-3 mt-2 overflow-x-clip"
    aria-label="Permission holders"
  >
    {holders.map((holder) => (
      <li key={holder.account} className="flex flex-col gap-1 min-w-0">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <RoleAccountBadge account={holder.account as Address} />
          {holder.isYou && <span className="text-sm font-medium">You</span>}
        </div>
        {holder.grants.map((grant) => (
          <p key={grant.id} className="text-sm wrap-anywhere">
            {grant.isRoot ? 'On every name' : `On ${grant.scope}`}:{' '}
            {match(grant.access)
              .with({ type: 'full' }, () => 'Full control')
              .with({ type: 'all-records' }, ({ also }) =>
                also.length === 0
                  ? 'Can edit every record'
                  : `Can edit every record, and also: ${also.join(', ')}`,
              )
              .with({ type: 'listed' }, ({ permissions }) =>
                permissions.join(', '),
              )
              .exhaustive()}
          </p>
        ))}
      </li>
    ))}
  </ul>
)
