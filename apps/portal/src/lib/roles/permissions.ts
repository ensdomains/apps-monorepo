/**
 * Permission definitions based on RegistryRolesLib contract constants
 * @see https://github.com/ensdomains/contracts-v2/blob/main/contracts/src/registry/libraries/RegistryRolesLib.sol
 */

import { type Role, registryRoles } from '@ensdomains/ensjs/utils/v2'
import type { Address } from 'viem'

/**
 * Whether a raw string names a registry role. Worth checking before a value
 * reaches `encodeRoleBitmap`, which indexes `registryRoles` directly and would
 * throw on anything else.
 */
export const isRegistryRole = (role: string): role is Role =>
  Object.hasOwn(registryRoles, role)

/** A role is an "admin" variant when it carries the `_ADMIN` suffix. */
export const isAdminRole = (role: string): boolean => role.endsWith('_ADMIN')

type PermissionKey = Exclude<Role, `${string}_ADMIN`>

type Permission = {
  key: PermissionKey
  title: string
  description: string
}

export const permissions: Permission[] = [
  {
    key: 'ROLE_SET_SUBREGISTRY',
    title: 'Set Subregistry',
    description: 'Can change subregistry addresses',
  },
  {
    key: 'ROLE_SET_RESOLVER',
    title: 'Set Resolver',
    description: 'Can change the resolver addresses',
  },
  {
    key: 'ROLE_UNREGISTER',
    title: 'Unregister',
    description: 'Can unregister (delete) the name',
  },
] as const

const nonSettableManagerRoles = new Set<Role>(['ROLE_REGISTRAR'])

/** Grantable on a name but ignored: since contracts-v2 #505 `renew` checks ROLE_RENEW on the registry root only. */
const IGNORED_NAME_ROLES: ReadonlySet<Role> = new Set<Role>([
  'ROLE_RENEW',
  'ROLE_RENEW_ADMIN',
])

/** A name's role holders without the roles it ignores; an account left with none is dropped. */
export const withoutIgnoredNameRoles = (
  holders: ReadonlyMap<Address, readonly Role[]>,
): Map<Address, Role[]> =>
  new Map(
    Array.from(
      holders,
      ([account, roles]) =>
        [
          account,
          roles.filter((role) => !IGNORED_NAME_ROLES.has(role)),
        ] as const,
    ).filter(([, roles]) => roles.length > 0),
  )

/**
 * The .eth registry rejects ROLE_UNREGISTER grants for 2LDs because only the
 * registrar is permitted to unregister .eth 2LDs. Disable it in the UI to
 * avoid a guaranteed revert at grant time.
 */
const nonSettableManagerRolesFor2LD = new Set<Role>(['ROLE_UNREGISTER'])

export type IsManagerRoleSettableContext = {
  is2LD?: boolean
}

export const isManagerRoleSettable = (
  role: Role,
  { is2LD = false }: IsManagerRoleSettableContext = {},
) => {
  if (nonSettableManagerRoles.has(role)) return false
  if (is2LD && nonSettableManagerRolesFor2LD.has(role)) return false
  return true
}

/** Whether a caller holding `callerAdminRoles` (name and root) can grant or revoke `role` on a name. */
export const canCallerSetManagerRole = (
  role: Role,
  callerAdminRoles: ReadonlySet<Role>,
  context?: IsManagerRoleSettableContext,
) =>
  isManagerRoleSettable(role, context) &&
  callerAdminRoles.has(`${role}_ADMIN` as Role)

export type RegistryRootPermission = {
  readonly key: PermissionKey | null
  readonly adminKey: Role
  readonly title: string
  readonly description: string
}

export const registryRootPermissions: readonly RegistryRootPermission[] = [
  {
    key: 'ROLE_SET_SUBREGISTRY',
    adminKey: 'ROLE_SET_SUBREGISTRY_ADMIN',
    title: 'Set Subregistry',
    description: 'Can change subregistry addresses',
  },
  {
    key: 'ROLE_SET_RESOLVER',
    adminKey: 'ROLE_SET_RESOLVER_ADMIN',
    title: 'Set Resolver',
    description: 'Can change the resolver address',
  },
  {
    key: 'ROLE_RENEW',
    adminKey: 'ROLE_RENEW_ADMIN',
    title: 'Renew',
    description: 'Can extend name expiration',
  },
  {
    key: 'ROLE_REGISTRAR',
    adminKey: 'ROLE_REGISTRAR_ADMIN',
    title: 'Registrar',
    description: 'Can register new labels',
  },
  {
    key: 'ROLE_REGISTER_RESERVED',
    adminKey: 'ROLE_REGISTER_RESERVED_ADMIN',
    title: 'Register Reserved',
    description: 'Can register reserved labels',
  },
  {
    key: 'ROLE_SET_PARENT',
    adminKey: 'ROLE_SET_PARENT_ADMIN',
    title: 'Set Parent',
    description: 'Can update canonical parent',
  },
] as const

/** Whether a caller holding `callerAdminRoles` at the registry root can manage any root role. */
export const canManageRegistryRootRoles = (
  callerAdminRoles: ReadonlySet<Role>,
): boolean =>
  registryRootPermissions.some(({ adminKey }) => callerAdminRoles.has(adminKey))
