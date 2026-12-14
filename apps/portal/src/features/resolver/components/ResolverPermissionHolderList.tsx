import type { Address } from 'viem'
import type { ResolverPermissionHolder } from '@/features/resolver/helpers/resolverPermissionHolders'
import { RoleAccountBadge } from '@/features/roles/components/RoleAccountBadge'

/** Each account with a role on a resolver, and what its roles allow. */
export const ResolverPermissionHolderList = ({
  holders,
}: {
  readonly holders: readonly ResolverPermissionHolder[]
}) => (
  <ul className="flex flex-col gap-3 mt-2" aria-label="Permission holders">
    {holders.map((holder) => (
      <li key={holder.account} className="flex flex-col gap-1 min-w-0">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <RoleAccountBadge account={holder.account as Address} />
          {holder.isYou && <span className="text-sm font-medium">You</span>}
        </div>
        {holder.grants.map((grant) => (
          <p key={grant.id} className="text-sm wrap-anywhere">
            {grant.scope}: {grant.permissions.join(', ')}
          </p>
        ))}
      </li>
    ))}
  </ul>
)
