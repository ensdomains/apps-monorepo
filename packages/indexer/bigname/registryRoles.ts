import { type Role, registryRoles } from '@ensdomains/ensjs/utils/v2'
import type { RegistryPower } from './types'

/** Additional registry roles not listed by ensjs. */
const EXTRA_REGISTRY_ROLES = {
  ROLE_CAN_TRANSFER: 1n << 28n,
  ROLE_CAN_NAME: 1n << 120n,
  ROLE_CAN_NAME_ADMIN: 1n << 248n,
} as const

export type RegistryRole = Role | keyof typeof EXTRA_REGISTRY_ROLES

/** Every registry role in bit order, ensjs's first. */
export const REGISTRY_ROLE_ORDER = [
  ...Object.keys(registryRoles),
  ...Object.keys(EXTRA_REGISTRY_ROLES),
] as readonly RegistryRole[]

const REGISTRY_ROLE_BITS: Readonly<Record<RegistryRole, bigint>> = {
  ...registryRoles,
  ...EXTRA_REGISTRY_ROLES,
}

/**
 * Decodes a registry role bitmap into {@link REGISTRY_ROLE_ORDER}, including
 * the roles ensjs does not list. `decodeRoleBitmap` only knows ensjs's set, so
 * a root change carrying just `ROLE_CAN_NAME` would decode to nothing.
 */
export const decodeRegistryRoleBitmap = (
  bitmap: bigint | string,
): RegistryRole[] => {
  const value = typeof bitmap === 'string' ? BigInt(bitmap) : bitmap
  return REGISTRY_ROLE_ORDER.filter(
    (role) => (value & REGISTRY_ROLE_BITS[role]) !== 0n,
  )
}

/**
 * bigname's ENSv2 registry powers, keyed to the ensjs role each one is. The
 * role tables, the role history and the "N Roles" badges all speak ensjs
 * roles, so bigname's powers are folded back into them rather than giving
 * those components a second vocabulary.
 */
const REGISTRY_POWER_ROLES: Readonly<Record<RegistryPower, RegistryRole>> = {
  registrar: 'ROLE_REGISTRAR',
  admin_registrar: 'ROLE_REGISTRAR_ADMIN',
  register_reserved: 'ROLE_REGISTER_RESERVED',
  admin_register_reserved: 'ROLE_REGISTER_RESERVED_ADMIN',
  set_parent: 'ROLE_SET_PARENT',
  admin_set_parent: 'ROLE_SET_PARENT_ADMIN',
  unregister: 'ROLE_UNREGISTER',
  admin_unregister: 'ROLE_UNREGISTER_ADMIN',
  renew: 'ROLE_RENEW',
  admin_renew: 'ROLE_RENEW_ADMIN',
  set_subregistry: 'ROLE_SET_SUBREGISTRY',
  admin_set_subregistry: 'ROLE_SET_SUBREGISTRY_ADMIN',
  set_resolver: 'ROLE_SET_RESOLVER',
  admin_set_resolver: 'ROLE_SET_RESOLVER_ADMIN',
  can_transfer: 'ROLE_CAN_TRANSFER',
  can_transfer_admin: 'ROLE_CAN_TRANSFER_ADMIN',
  was_reserved: 'ROLE_WAS_RESERVED',
  set_uri: 'ROLE_SET_URI',
  admin_set_uri: 'ROLE_SET_URI_ADMIN',
  upgrade: 'ROLE_UPGRADE',
  admin_upgrade: 'ROLE_UPGRADE_ADMIN',
  can_name: 'ROLE_CAN_NAME',
  admin_can_name: 'ROLE_CAN_NAME_ADMIN',
}

const isRegistryPower = (power: string): power is RegistryPower =>
  Object.hasOwn(REGISTRY_POWER_ROLES, power)

/** Registry powers as registry roles; powers with no registry role are dropped. */
export const registryPowersToRoles = (
  powers: readonly string[],
): RegistryRole[] =>
  powers.flatMap((power) =>
    isRegistryPower(power) ? [REGISTRY_POWER_ROLES[power]] : [],
  )
