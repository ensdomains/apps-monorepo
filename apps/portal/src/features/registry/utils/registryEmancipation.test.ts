import {
  decodeRoleCounts,
  type Role,
  registryRoles,
} from '@ensdomains/ensjs/utils/v2'
import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import { registryRootPermissions } from '@/lib/roles/permissions'
import {
  EMANCIPATION_BLOCKING_ROLES,
  getRegistryEmancipation,
} from './registryEmancipation'

const ALICE: Address = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const BOB: Address = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const CAROL: Address = '0xcccccccccccccccccccccccccccccccccccccccc'

const holder = (account: Address, ...roles: readonly Role[]) => ({
  account,
  roles,
})

// What the Explorer grants the account that deploys a subregistry.
const DEPLOYER = holder(
  ALICE,
  'ROLE_REGISTRAR',
  'ROLE_REGISTRAR_ADMIN',
  'ROLE_RENEW',
  'ROLE_SET_SUBREGISTRY',
  'ROLE_SET_SUBREGISTRY_ADMIN',
  'ROLE_SET_RESOLVER',
  'ROLE_SET_RESOLVER_ADMIN',
  'ROLE_UNREGISTER',
  'ROLE_UNREGISTER_ADMIN',
  'ROLE_CAN_TRANSFER_ADMIN',
  'ROLE_UPGRADE',
  'ROLE_UPGRADE_ADMIN',
)

const run = (
  overrides: Partial<Parameters<typeof getRegistryEmancipation>[0]> = {},
) =>
  getRegistryEmancipation({
    isPendingUpgrade: false,
    isEmancipated: false,
    holders: [DEPLOYER],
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
    expect(run(overrides)).toEqual({ status: 'unknown' })
  })

  it('says the chain could not be asked about a current registry', () => {
    expect(
      run({ isEmancipated: undefined, isEmancipationUnreadable: true }),
    ).toEqual({ status: 'unreadable' })
  })

  it('trusts the chain over an indexer that still lists the removed roles', () => {
    expect(run({ isEmancipated: true })).toEqual({ status: 'emancipated' })
  })

  it('lists each blocking role as the switches still on, leaving out Registrar, Renew and Upgrade', () => {
    expect(
      run({
        holders: [
          DEPLOYER,
          holder(CAROL, 'ROLE_REGISTRAR', 'ROLE_RENEW', 'ROLE_UPGRADE'),
          holder(BOB, 'ROLE_RENEW', 'ROLE_SET_RESOLVER_ADMIN'),
        ],
      }),
    ).toEqual({
      status: 'not-emancipated',
      blockers: [
        {
          account: ALICE,
          switches: [
            'Set Subregistry: Admin, User',
            'Set Resolver: Admin, User',
            'Unregister: Admin, User',
            'Can Transfer: Admin',
          ],
        },
        { account: BOB, switches: ['Set Resolver: Admin'] },
      ],
      stuckRoles: [],
    })
  })

  it.each<
    [
      string,
      Parameters<typeof getRegistryEmancipation>[0]['rootRoleCounts'],
      readonly string[],
    ]
  >([
    [
      'a role nobody holds the Admin of on-chain',
      {
        ...decodeRoleCounts(0n, registryRoles),
        ROLE_UNREGISTER: 1,
        ROLE_SET_RESOLVER: 1,
        ROLE_SET_RESOLVER_ADMIN: 1,
      },
      ['Unregister'],
    ],
    ['nothing while the on-chain counts are unknown', undefined, []],
  ])('flags %s as stuck', (_, rootRoleCounts, stuckRoles) => {
    expect(run({ rootRoleCounts })).toMatchObject({
      status: 'not-emancipated',
      stuckRoles,
    })
  })

  it('drops a switch the chain counts no holder of, while the indexer catches up', () => {
    expect(
      run({
        holders: [
          holder(ALICE, 'ROLE_UNREGISTER', 'ROLE_UNREGISTER_ADMIN'),
          holder(BOB, 'ROLE_UNREGISTER'),
        ],
        rootRoleCounts: {
          ...decodeRoleCounts(0n, registryRoles),
          ROLE_UNREGISTER: 2,
        },
      }),
    ).toMatchObject({
      blockers: [
        { account: ALICE, switches: ['Unregister: User'] },
        { account: BOB, switches: ['Unregister: User'] },
      ],
    })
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
