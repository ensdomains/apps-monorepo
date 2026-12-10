import {
  type Power,
  REGISTRY_ROLE_ORDER,
  type RegistryRole,
  registryPowersToRoles,
} from '@ens-apps/indexer/bigname'
import type { NameSummary } from '@ens-apps/indexer/reads'

type RoleName<Role> = Role extends `${infer Name}_ADMIN` ? Name : Role

/** A registry role without its admin bit, e.g. `ROLE_SET_RESOLVER` for both grants. */
export type RegistryRoleName = RoleName<RegistryRole>

/** One ENSv2 registry role, as Explorer's roles table shows it: admin, user or both. */
export type HeldRole = {
  readonly role: RegistryRoleName
  readonly isAdmin: boolean
  readonly isUser: boolean
}

export type HeldRoles = {
  /** Explorer's "N Roles": admin and user grants count apart. */
  readonly count: number
  readonly roles: readonly HeldRole[]
}

const toName = (role: RegistryRole) => role.replace(/_ADMIN$/, '')

const ROLE_NAMES: ReadonlySet<string> = new Set(REGISTRY_ROLE_ORDER.map(toName))

const isRoleName = (name: string): name is RegistryRoleName =>
  ROLE_NAMES.has(name)

const toHeldRoles = (powers: ReadonlySet<Power>): HeldRoles => {
  const held: ReadonlySet<string> = new Set(registryPowersToRoles([...powers]))
  const ordered = REGISTRY_ROLE_ORDER.filter((role) => held.has(role))
  const names = Array.from(new Set(ordered.map(toName))).filter(isRoleName)
  return {
    count: ordered.length,
    roles: names.map((role) => ({
      role,
      isAdmin: held.has(`${role}_ADMIN`),
      isUser: held.has(role),
    })),
  }
}

/** The registry roles the connected addresses hold on each ENSv2 name, by name. */
export const toHeldRolesByName = (
  names: readonly NameSummary[],
): ReadonlyMap<string, HeldRoles> => {
  const powersByName = new Map<string, Set<Power>>()
  for (const { name, heldPowers = [] } of names) {
    const powers = powersByName.get(name) ?? new Set<Power>()
    for (const power of heldPowers) powers.add(power)
    powersByName.set(name, powers)
  }
  return new Map(
    [...powersByName].map(([name, powers]) => [name, toHeldRoles(powers)]),
  )
}

/** A row's roles, or why the count is not there to show. */
export type HeldRolesState = HeldRoles | 'loading' | 'unavailable'

export const heldRolesFor = (
  query: {
    readonly data?: ReadonlyMap<string, HeldRoles>
    readonly isError: boolean
  },
  name: string,
): HeldRolesState =>
  query.data?.get(name) ??
  (query.data || query.isError ? 'unavailable' : 'loading')
