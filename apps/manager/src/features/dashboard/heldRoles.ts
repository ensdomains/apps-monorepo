import type { Power, RegistryPower } from '@ens-apps/indexer/bigname'
import type { NameSummary } from '@ens-apps/indexer/reads'

/** One ENSv2 registry role, as Explorer's roles table shows it: admin, user or both. */
export type HeldRole = {
  readonly label: string
  readonly isAdmin: boolean
  readonly isUser: boolean
}

export type HeldRoles = {
  /** Explorer's "N Roles": admin and user grants count apart. */
  readonly count: number
  readonly roles: readonly HeldRole[]
}

const REGISTRY_POWER_KEYS = {
  registrar: true,
  admin_registrar: true,
  register_reserved: true,
  admin_register_reserved: true,
  set_parent: true,
  admin_set_parent: true,
  unregister: true,
  admin_unregister: true,
  renew: true,
  admin_renew: true,
  set_subregistry: true,
  admin_set_subregistry: true,
  set_resolver: true,
  admin_set_resolver: true,
  can_transfer_admin: true,
  was_reserved: true,
  set_uri: true,
  admin_set_uri: true,
  upgrade: true,
  admin_upgrade: true,
  can_name: true,
  admin_can_name: true,
} as const satisfies Record<RegistryPower, true>

const REGISTRY_POWERS: readonly Power[] = Object.keys(REGISTRY_POWER_KEYS)

const toBaseRole = (power: Power) =>
  power.replace(/^admin_/, '').replace(/_admin$/, '')

const toLabel = (base: string) =>
  base
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')

const toHeldRoles = (powers: ReadonlySet<Power>): HeldRoles => {
  const held = REGISTRY_POWERS.filter((power) => powers.has(power))
  const bases = Array.from(new Set(held.map(toBaseRole)))
  return {
    count: held.length,
    roles: bases.map((base) => ({
      label: toLabel(base),
      isAdmin: held.some(
        (power) => power !== base && toBaseRole(power) === base,
      ),
      isUser: held.includes(base),
    })),
  }
}

/** The registry roles the connected addresses hold on each ENSv2 name, by name. */
export const toHeldRolesByName = (
  names: readonly NameSummary[],
): ReadonlyMap<string, HeldRoles> =>
  new Map(
    Array.from(new Set(names.map(({ name }) => name))).map((name) => [
      name,
      toHeldRoles(
        new Set(
          names
            .filter((summary) => summary.name === name)
            .flatMap((summary) => summary.heldPowers ?? []),
        ),
      ),
    ]),
  )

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
