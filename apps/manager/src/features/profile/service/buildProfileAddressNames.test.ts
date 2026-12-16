import type { NameSummary } from '@ens-apps/indexer/reads'
import { describe, expect, it } from 'vitest'
import {
  isDisplayableProfileName,
  toProfileAddressName,
} from './buildProfileAddressNames'

const summary = (
  name: string,
  overrides: Partial<NameSummary> = {},
): NameSummary => ({
  name,
  displayName: name,
  namehash: `0x${name.length.toString(16)}`,
  protocol: 'v2',
  relations: ['owner'],
  isPrimary: false,
  isMigrated: false,
  isWrapped: false,
  registrationStatus: 'active',
  expiresAt: null,
  servedExpiry: null,
  graceEndsAt: null,
  registeredAt: null,
  createdAt: null,
  ...overrides,
})

describe('isDisplayableProfileName', () => {
  it.each([
    ['alice.eth', true],
    ['abc.addr.reverse', false],
    ['[1234].eth', false],
    [`a.[${'1'.repeat(64)}].eth`, false],
    ['ALICE.eth', false],
  ])('%s -> %s', (name, expected) => {
    expect(isDisplayableProfileName(name)).toBe(expected)
  })
})

describe('toProfileAddressName', () => {
  it('maps a row to the profile shape', () => {
    expect(
      toProfileAddressName(
        summary('alice.eth', {
          namehash: '0xabc',
          protocol: 'v1',
          expiresAt: new Date('2030-01-01T00:00:00Z'),
          createdAt: new Date('2024-01-01T00:00:00Z'),
        }),
      ),
    ).toEqual({
      key: '0xabc',
      label: 'alice.eth',
      protocol: 'v1',
      expiryDate: 1_893_456_000,
      createdAt: 1_704_067_200,
      nameRoles: ['owner'],
      roleCategory: 'owned',
    })
  })

  it.each([
    ['v1', ['owner'], ['owner'], 'owned'],
    ['v1', ['role_holder'], ['manager'], 'managed'],
    ['v1', ['owner', 'manager'], ['owner', 'manager'], 'owned'],
    ['v1', ['manager'], ['manager'], 'managed'],
    ['v2', ['role_holder'], ['roles'], 'managed'],
  ] as const)(
    '%s: maps relations %j to roles %j (%s)',
    (protocol, relations, roles, category) => {
      const name = toProfileAddressName(
        summary('a.eth', { protocol, relations }),
      )

      expect(name?.nameRoles).toEqual(roles)
      expect(name?.roleCategory).toBe(category)
    },
  )

  it.each([
    summary('abc.addr.reverse'),
    summary('[1234].eth'),
    summary('none.eth', { relations: [] }),
  ])('hides $name', (row) => {
    expect(toProfileAddressName(row)).toBeNull()
  })

  it('hides a name no deployment answers for', () => {
    expect(
      toProfileAddressName(summary('a.eth', { protocol: null })),
    ).toBeNull()
  })
})
