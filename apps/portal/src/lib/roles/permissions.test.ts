import type { Role } from '@ensdomains/ensjs/utils/v2'
import { describe, expect, it } from 'vitest'
import {
  canCallerSetManagerRole,
  canGrantRegistryRootRoles,
  canManageRegistryRootRoles,
  isIgnoredNameRole,
  isManagerRoleSettable,
  permissions,
} from './permissions'

describe('permissions', () => {
  it('should match snapshot with all permissions, titles, and descriptions', () => {
    expect(permissions).toMatchInlineSnapshot(`
      [
        {
          "description": "Can change subregistry addresses",
          "key": "ROLE_SET_SUBREGISTRY",
          "title": "Set Subregistry",
        },
        {
          "description": "Can change the resolver addresses",
          "key": "ROLE_SET_RESOLVER",
          "title": "Set Resolver",
        },
        {
          "description": "Can unregister (delete) the name",
          "key": "ROLE_UNREGISTER",
          "title": "Unregister",
        },
      ]
    `)
  })

  it('should only allow manager assignment for settable roles', () => {
    expect(isManagerRoleSettable('ROLE_SET_RESOLVER')).toBe(true)
    expect(isManagerRoleSettable('ROLE_SET_SUBREGISTRY')).toBe(true)
    expect(isManagerRoleSettable('ROLE_RENEW')).toBe(true)
    expect(isManagerRoleSettable('ROLE_REGISTRAR')).toBe(false)
    expect(isManagerRoleSettable('ROLE_UNREGISTER')).toBe(true)
  })

  it('should disable ROLE_UNREGISTER for 2LDs', () => {
    expect(isManagerRoleSettable('ROLE_UNREGISTER', { is2LD: true })).toBe(
      false,
    )
    expect(isManagerRoleSettable('ROLE_UNREGISTER', { is2LD: false })).toBe(
      true,
    )
    // other roles unaffected by 2LD context
    expect(isManagerRoleSettable('ROLE_SET_RESOLVER', { is2LD: true })).toBe(
      true,
    )
    expect(isManagerRoleSettable('ROLE_SET_SUBREGISTRY', { is2LD: true })).toBe(
      true,
    )
  })

  it('should only allow a role whose _ADMIN the caller holds', () => {
    const callerAdminRoles = new Set<Role>(['ROLE_CAN_TRANSFER_ADMIN'])
    expect(
      canCallerSetManagerRole('ROLE_SET_SUBREGISTRY', callerAdminRoles),
    ).toBe(false)
    expect(
      canCallerSetManagerRole(
        'ROLE_SET_SUBREGISTRY',
        new Set<Role>(['ROLE_SET_SUBREGISTRY_ADMIN']),
      ),
    ).toBe(true)
    // A held _ADMIN does not override a role the registry won't accept.
    expect(
      canCallerSetManagerRole(
        'ROLE_UNREGISTER',
        new Set<Role>(['ROLE_UNREGISTER_ADMIN']),
        { is2LD: true },
      ),
    ).toBe(false)
  })

  it.each<[Role, boolean]>([
    ['ROLE_RENEW', true],
    ['ROLE_RENEW_ADMIN', true],
    ['ROLE_UPGRADE', true],
    ['ROLE_UPGRADE_ADMIN', true],
    ['ROLE_REGISTRAR', true],
    ['ROLE_REGISTER_RESERVED_ADMIN', true],
    ['ROLE_SET_PARENT', true],
    ['ROLE_SET_URI', true],
    ['ROLE_SET_RESOLVER', false],
    ['ROLE_SET_SUBREGISTRY_ADMIN', false],
    ['ROLE_UNREGISTER', false],
    ['ROLE_CAN_TRANSFER_ADMIN', false],
    ['ROLE_WAS_RESERVED', false],
  ])(
    'ignores %s on a name: %s, as only the registry root checks it',
    (role, ignored) => {
      expect(isIgnoredNameRole(role)).toBe(ignored)
    },
  )

  it('lets any root _ADMIN holder manage registry roles, not only the registrar admin', () => {
    expect(
      canManageRegistryRootRoles(new Set<Role>(['ROLE_SET_RESOLVER_ADMIN'])),
    ).toBe(true)
    expect(
      canManageRegistryRootRoles(new Set<Role>(['ROLE_SET_RESOLVER'])),
    ).toBe(false)
    expect(canManageRegistryRootRoles(new Set<Role>())).toBe(false)
  })

  it.each<[Role, boolean]>([
    ['ROLE_UNREGISTER_ADMIN', true],
    ['ROLE_CAN_TRANSFER_ADMIN', false],
  ])(
    'offers Add user to a holder of only %s: %s, as Can Transfer is not granted there',
    (role, canGrant) => {
      expect(canGrantRegistryRootRoles(new Set<Role>([role]))).toBe(canGrant)
    },
  )

  it.each<Role>(['ROLE_UNREGISTER_ADMIN', 'ROLE_CAN_TRANSFER_ADMIN'])(
    'lets a holder of only %s manage registry roles, so it can turn its role off',
    (role) => {
      expect(canManageRegistryRootRoles(new Set<Role>([role]))).toBe(true)
    },
  )
})
