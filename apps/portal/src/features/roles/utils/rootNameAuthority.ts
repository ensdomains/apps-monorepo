import type { Role } from '@ensdomains/ensjs/utils/v2'
import type { RootRoleHolder } from '@/features/roles/hooks/useRegistryRootRoleHolders'

/**
 * The root-held powers that can act against a name's owner.
 *
 * A role held at `ROOT_RESOURCE` applies to every resource in the registry,
 * because `EnhancedAccessControl` ORs an account's root roles with its
 * per-resource ones. Only the powers below act on a name; the rest of the root
 * set (registrar, register-reserved, set-parent, set-uri, can-name) governs the
 * registry itself and says nothing about who can touch this name.
 *
 * Upgrade counts only on a current UserRegistry not yet emancipated, the one registry that then takes any new code.
 *
 * Each power counts the regular role or its `_ADMIN` variant. Holding the admin
 * variant at root is the same authority in practice: it authorises granting the
 * regular role, and root holders are exempt from the registry's rule that only
 * regular roles may be granted on a registered name, so an admin can hand
 * itself the power whenever it likes.
 *
 * `ROLE_CAN_TRANSFER_ADMIN` is deliberately absent. The transfer gate checks
 * that role on the token's owner, not on the caller, and ERC-1155 still
 * requires the caller to be that owner or an approved operator, so a root
 * holder has no power over anyone else's token. `hasRoles` still answers true
 * for them through the root OR, which makes a capability read misleading here.
 *
 * `ROLE_RENEW` is absent for the opposite reason: renewal can only extend an
 * expiry, never shorten it, so it is not authority against the owner. The
 * `.eth` registry root holds it, so including it would put ENS's renewal
 * controllers on every 2LD's page and bury the powers that matter.
 */
const NAME_AUTHORITY: readonly {
  readonly power: Role
  readonly admin: Role
}[] = [
  { power: 'ROLE_UNREGISTER', admin: 'ROLE_UNREGISTER_ADMIN' },
  { power: 'ROLE_SET_RESOLVER', admin: 'ROLE_SET_RESOLVER_ADMIN' },
  { power: 'ROLE_SET_SUBREGISTRY', admin: 'ROLE_SET_SUBREGISTRY_ADMIN' },
]

const UPGRADE_AUTHORITY = {
  power: 'ROLE_UPGRADE',
  admin: 'ROLE_UPGRADE_ADMIN',
} as const satisfies (typeof NAME_AUTHORITY)[number]

export type RootAuthorityHolder = {
  readonly account: RootRoleHolder['account']
  /** The powers this account can exercise over the name, by regular role name. */
  readonly powers: readonly Role[]
  /** The variants of those powers it holds, regular and `_ADMIN`. */
  readonly roles: readonly Role[]
}

/**
 * Narrow registry-root holders to those who can act against this name, and to
 * the powers that do so. Empty when nobody can, which is the case for a `.eth`
 * 2LD, as the `.eth` registry can't be upgraded.
 */
export const rootNameAuthority = (
  holders: readonly RootRoleHolder[] | undefined,
  {
    isUpgradeAuthority = false,
  }: {
    /** Whether Upgrade can reach the name, see `getRegistryWideRoles`. */
    readonly isUpgradeAuthority?: boolean
  } = {},
): readonly RootAuthorityHolder[] => {
  const authority = isUpgradeAuthority
    ? [...NAME_AUTHORITY, UPGRADE_AUTHORITY]
    : NAME_AUTHORITY
  return (holders ?? [])
    .map(({ account, roles }) => {
      const held = authority.filter(
        ({ power, admin }) => roles.includes(power) || roles.includes(admin),
      )
      return {
        account,
        powers: held.map(({ power }) => power),
        roles: held.flatMap(({ power, admin }) =>
          [power, admin].filter((role) => roles.includes(role)),
        ),
      }
    })
    .filter(({ powers }) => powers.length > 0)
}

/** What a name page's registry-wide section lists, from the chain's answers and the indexed holders. */
export const getRegistryWideRoles = ({
  holders,
  isPendingUpgrade,
  isEmancipated,
  isVerifiedUserRegistry,
}: {
  readonly holders: readonly RootRoleHolder[] | undefined
  /** Undefined while unknown. */
  readonly isPendingUpgrade: boolean | undefined
  /** On-chain `isEmancipated()`; undefined while unknown. */
  readonly isEmancipated: boolean | undefined
  /** Whether it runs the current UserRegistry code; undefined while unknown. */
  readonly isVerifiedUserRegistry: boolean | undefined
}): {
  readonly isEmancipated: boolean
  readonly holders: readonly RootAuthorityHolder[]
} =>
  // Once the chain says emancipated, a holder the indexer still lists is indexing lag.
  isPendingUpgrade === false && isEmancipated === true
    ? { isEmancipated: true, holders: [] }
    : {
        isEmancipated: false,
        holders: rootNameAuthority(holders, {
          isUpgradeAuthority:
            isPendingUpgrade === false &&
            isEmancipated === false &&
            isVerifiedUserRegistry === true,
        }),
      }
