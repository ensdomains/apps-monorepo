import type { NameSummary } from '@ens-apps/indexer/reads'
import { describe, expect, it } from 'vitest'
import { heldRolesFor, toHeldRolesByName } from './heldRoles'

const summary = (name: string, heldPowers: readonly string[]): NameSummary => ({
  name,
  displayName: name,
  namehash: '0x01',
  protocol: 'v2',
  relations: ['role_holder'],
  isPrimary: false,
  isMigrated: false,
  isWrapped: false,
  registrationStatus: 'active',
  expiresAt: null,
  servedExpiry: null,
  graceEndsAt: null,
  registeredAt: null,
  createdAt: null,
  heldPowers,
})

describe('toHeldRolesByName', () => {
  it('distinguishes transfer from transfer admin', () => {
    const roles = toHeldRolesByName([
      summary('test.eth', ['can_transfer', 'can_transfer_admin']),
    ])
    expect(roles.get('test.eth')).toEqual({
      count: 2,
      roles: [{ role: 'ROLE_CAN_TRANSFER', isAdmin: true, isUser: true }],
    })
  })

  it('counts admin and user grants apart, as Explorer does', () => {
    const roles = toHeldRolesByName([
      summary('jringenberg.eth', [
        'can_transfer_admin',
        'set_resolver',
        'admin_set_resolver',
        'set_subregistry',
        'admin_set_subregistry',
        'was_reserved',
      ]),
    ])

    expect(roles.get('jringenberg.eth')).toEqual({
      count: 6,
      roles: [
        { role: 'ROLE_CAN_TRANSFER', isAdmin: true, isUser: false },
        { role: 'ROLE_SET_RESOLVER', isAdmin: true, isUser: true },
        { role: 'ROLE_SET_SUBREGISTRY', isAdmin: true, isUser: true },
        { role: 'ROLE_WAS_RESERVED', isAdmin: false, isUser: true },
      ],
    })
  })

  it('merges the connected addresses and drops powers with no registry role', () => {
    const roles = toHeldRolesByName([
      summary('a.eth', ['set_resolver', 'set_addr']),
      summary('a.eth', ['set_resolver', 'renew']),
    ])

    expect(roles.get('a.eth')).toEqual({
      count: 2,
      roles: [
        { role: 'ROLE_RENEW', isAdmin: false, isUser: true },
        { role: 'ROLE_SET_RESOLVER', isAdmin: false, isUser: true },
      ],
    })
  })
})

describe('heldRolesFor', () => {
  const roles = new Map([['a.eth', { count: 1, roles: [] }]])

  it.each([
    [{ data: roles, isError: false }, 'a.eth', { count: 1, roles: [] }],
    [{ data: roles, isError: false }, 'b.eth', 'unavailable'],
    [{ isError: false }, 'a.eth', 'loading'],
    [{ isError: true }, 'a.eth', 'unavailable'],
  ] as const)('%#', (query, name, expected) => {
    expect(heldRolesFor(query, name)).toEqual(expected)
  })
})
