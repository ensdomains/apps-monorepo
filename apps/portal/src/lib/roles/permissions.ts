/**
 * Permission definitions based on RegistryRolesLib contract constants
 * @see https://github.com/ensdomains/contracts-v2/blob/main/contracts/src/registry/libraries/RegistryRolesLib.sol
 */

import { type Role, registryRoles } from '@ensdomains/ensjs/utils/v2'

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

/** Grantable on a name but ignored: the registry checks these on its root only (`renew` since contracts-v2 #505). */
const IGNORED_NAME_ROLES: ReadonlySet<Role> = new Set<Role>([
  'ROLE_RENEW',
  'ROLE_RENEW_ADMIN',
  'ROLE_REGISTRAR',
  'ROLE_REGISTRAR_ADMIN',
  'ROLE_REGISTER_RESERVED',
  'ROLE_REGISTER_RESERVED_ADMIN',
  'ROLE_SET_PARENT',
  'ROLE_SET_PARENT_ADMIN',
  'ROLE_SET_URI',
  'ROLE_SET_URI_ADMIN',
  'ROLE_UPGRADE',
  'ROLE_UPGRADE_ADMIN',
])

/** Whether a role held on a name is one the registry and the apps ignore there. */
export const isIgnoredNameRole = (role: Role): boolean =>
  IGNORED_NAME_ROLES.has(role)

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
    key: 'ROLE_UNREGISTER',
    adminKey: 'ROLE_UNREGISTER_ADMIN',
    title: 'Unregister',
    description: 'Can delete any name in the registry',
  },
  {
    key: null,
    adminKey: 'ROLE_CAN_TRANSFER_ADMIN',
    title: 'Can Transfer',
    description:
      "Admin only. While anyone holds it, the registry can't be emancipated",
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

/** The rows Add user offers: an admin-only row (Can Transfer) grants nothing at the root but blocks emancipation. */
export const registryRootGrantPermissions: readonly RegistryRootPermission[] =
  registryRootPermissions.filter(({ key }) => key !== null)

/** Whether a caller holding `callerAdminRoles` at the registry root can grant any root role through Add user. */
export const canGrantRegistryRootRoles = (
  callerAdminRoles: ReadonlySet<Role>,
): boolean =>
  registryRootGrantPermissions.some(({ adminKey }) =>
    callerAdminRoles.has(adminKey),
  )

/** Whether a caller holding `callerAdminRoles` at the registry root can manage any root role. */
export const canManageRegistryRootRoles = (
  callerAdminRoles: ReadonlySet<Role>,
): boolean =>
  registryRootPermissions.some(({ adminKey }) => callerAdminRoles.has(adminKey))
