import type { Role } from '@ensdomains/ensjs/utils/v2'
import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import type { RootRoleHolder } from '@/features/roles/hooks/useRegistryRootRoleHolders'
import { registryRootPermissions } from '@/lib/roles/permissions'
import {
  EMANCIPATION_BLOCKING_ROLES,
  getRegistryEmancipation,
  hasListedBlocker,
  isEmancipationBlockingRole,
} from './registryEmancipation'

const ALICE: Address = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

const run = (
  overrides: Partial<Parameters<typeof getRegistryEmancipation>[0]> = {},
) =>
  getRegistryEmancipation({
    isPendingUpgrade: false,
    isEmancipated: false,
    ...overrides,
  })

describe('getRegistryEmancipation', () => {
  it.each<[string, Partial<Parameters<typeof getRegistryEmancipation>[0]>]>([
    ['must be upgraded first', { isPendingUpgrade: true, isEmancipated: true }],
    [
      'may need an upgrade',
      { isPendingUpgrade: undefined, isEmancipated: true },
    ],
    ['has not answered yet', { isEmancipated: undefined }],
    [
      'must be upgraded first, even when the chain could not be asked',
      {
        isPendingUpgrade: true,
        isEmancipated: undefined,
        isEmancipationUnreadable: true,
      },
    ],
  ])('says nothing while the registry %s', (_, overrides) => {
    expect(run(overrides)).toBe('unknown')
  })

  it('says the chain could not be asked about a current registry', () => {
    expect(
      run({ isEmancipated: undefined, isEmancipationUnreadable: true }),
    ).toBe('unreadable')
  })

  it.each<[boolean, string]>([
    [true, 'emancipated'],
    [false, 'not-emancipated'],
  ])('trusts the chain when it answers %s', (isEmancipated, status) => {
    expect(run({ isEmancipated })).toBe(status)
  })

  it('has a switch for every role that blocks emancipation', () => {
    const switchable = registryRootPermissions.flatMap(({ key, adminKey }) =>
      key ? [key, adminKey] : [adminKey],
    )
    expect(
      EMANCIPATION_BLOCKING_ROLES.filter((role) => !switchable.includes(role)),
    ).toEqual([])
  })
})

describe('isEmancipationBlockingRole', () => {
  it.each<[Role, boolean]>([
    ['ROLE_UNREGISTER', true],
    ['ROLE_SET_RESOLVER_ADMIN', true],
    ['ROLE_SET_SUBREGISTRY', true],
    ['ROLE_CAN_TRANSFER_ADMIN', true],
    ['ROLE_UPGRADE', false],
    ['ROLE_UPGRADE_ADMIN', false],
    ['ROLE_REGISTRAR', false],
    ['ROLE_RENEW', false],
  ])('%s blocks emancipation: %s', (role, blocks) => {
    expect(isEmancipationBlockingRole(role)).toBe(blocks)
  })
})

describe('hasListedBlocker', () => {
  it.each<[string, readonly RootRoleHolder[] | undefined, boolean]>([
    ['no answer from the indexer', undefined, false],
    ['no holders listed yet', [], false],
    [
      'only roles that keep the registry open to emancipation',
      [{ account: ALICE, roles: ['ROLE_REGISTRAR', 'ROLE_UPGRADE'] }],
      false,
    ],
    [
      'a blocking admin role',
      [{ account: ALICE, roles: ['ROLE_RENEW', 'ROLE_CAN_TRANSFER_ADMIN'] }],
      true,
    ],
  ])('with %s: %s', (_, holders, listed) => {
    expect(hasListedBlocker(holders)).toBe(listed)
  })
})
