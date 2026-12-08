import type { Role } from '@ensdomains/ensjs/utils/v2'
import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  canCallerSetManagerRole,
  canManageRegistryRootRoles,
  isManagerRoleSettable,
  permissions,
  withoutIgnoredNameRoles,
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

  it('lets any root _ADMIN holder manage registry roles, not only the registrar admin', () => {
    expect(
      canManageRegistryRootRoles(new Set<Role>(['ROLE_SET_RESOLVER_ADMIN'])),
    ).toBe(true)
    expect(
      canManageRegistryRootRoles(new Set<Role>(['ROLE_SET_RESOLVER'])),
    ).toBe(false)
    expect(canManageRegistryRootRoles(new Set<Role>())).toBe(false)
  })
})

describe('withoutIgnoredNameRoles', () => {
  const ALICE: Address = '0x000000000000000000000000000000000000a11c'
  const BOB: Address = '0x0000000000000000000000000000000000000b0b'

  it.each<[string, readonly Role[], Role[] | undefined]>([
    [
      'drops ROLE_RENEW and its admin, keeping the other roles',
      ['ROLE_RENEW', 'ROLE_RENEW_ADMIN', 'ROLE_SET_RESOLVER'],
      ['ROLE_SET_RESOLVER'],
    ],
    [
      'drops an account that holds only those',
      ['ROLE_RENEW', 'ROLE_RENEW_ADMIN'],
      undefined,
    ],
    [
      'leaves an account without them as it is',
      ['ROLE_SET_SUBREGISTRY', 'ROLE_UNREGISTER_ADMIN'],
      ['ROLE_SET_SUBREGISTRY', 'ROLE_UNREGISTER_ADMIN'],
    ],
  ])('%s', (_, roles, expected) => {
    const result = withoutIgnoredNameRoles(
      new Map([
        [ALICE, roles],
        [BOB, ['ROLE_SET_RESOLVER']],
      ]),
    )

    expect(result.get(ALICE)).toEqual(expected)
    expect(result.get(BOB)).toEqual(['ROLE_SET_RESOLVER'])
  })
})
