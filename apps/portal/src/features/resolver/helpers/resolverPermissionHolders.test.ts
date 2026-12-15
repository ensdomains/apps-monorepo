import { describe, expect, it } from 'vitest'
import type { ResolverOverview } from '@/features/resolver/hooks/useResolverOverview'
import {
  encodeResolverRoleBitmap,
  type ResolverRole,
  resolverAdminRoleOf,
  resolverPermissions,
} from '@/lib/roles/resolverRoles'
import { TEST_ACCOUNTS } from '@/test-utils/wagmi.mock'
import {
  grantAccessOf,
  summarizeResolverHolders,
} from './resolverPermissionHolders'

const overview = (
  rolesStatus: ResolverOverview['rolesStatus'],
): ResolverOverview => ({
  address: '0x00000000000000000000000000000000000000aa',
  nodeCount: 1,
  nodeCountIsLowerBound: false,
  mirrorRegistry: null,
  linkCount: 0,
  linksStatus: 'full',
  rolesStatus,
  roleHolderCount: null,
  links: [],
  namedResources: [],
  roles: [
    {
      account: TEST_ACCOUNTS.alice,
      resource: '0',
      roleBitmap: encodeResolverRoleBitmap(['ROLE_SET_TEXT']).toString(),
      blockNumber: 1,
      transactionHash: null,
      timestamp: null,
      name: null,
    },
  ],
  events: null,
  eventsHasMore: false,
})

describe('summarizeResolverHolders', () => {
  it.each([
    ['the indexer does not know the resolver', null],
    ['the indexer cannot list its roles', overview('unsupported')],
  ])('is unavailable, not empty, when %s', (_, read) => {
    expect(summarizeResolverHolders(read, TEST_ACCOUNTS.alice)).toEqual({
      kind: 'unavailable',
    })
  })

  it('marks the connected wallet as you, and nobody for a visitor', () => {
    expect(
      summarizeResolverHolders(overview('full'), TEST_ACCOUNTS.alice),
    ).toMatchObject({ exposure: 'only-you', holders: [{ isYou: true }] })
    expect(summarizeResolverHolders(overview('full'), undefined)).toMatchObject(
      { exposure: 'others', holders: [{ isYou: false }] },
    )
  })
})

describe('grantAccessOf', () => {
  const userRoles: readonly ResolverRole[] = resolverPermissions.map(
    ({ key }) => key,
  )
  const adminRoles: readonly ResolverRole[] = userRoles.map(resolverAdminRoleOf)

  it.each([
    [
      'every user and admin role',
      [...userRoles, ...adminRoles],
      { type: 'full' },
    ],
    ['every user role and no admin role', userRoles, { type: 'all-records' }],
    [
      'every role but one',
      [...userRoles.filter((role) => role !== 'ROLE_UPGRADE'), ...adminRoles],
      { type: 'listed' },
    ],
    ['admin roles only', adminRoles, { type: 'listed' }],
    ['no role', [], { type: 'listed', permissions: [] }],
  ] as const)('reads %s', (_, roles, access) => {
    expect(grantAccessOf(roles)).toMatchObject(access)
  })

  it('lists each role once, admin roles marked, when the grant is not complete', () => {
    expect(
      grantAccessOf([
        'ROLE_SET_TEXT',
        'ROLE_SET_TEXT',
        'ROLE_SET_ADDRESS_ADMIN',
      ]),
    ).toEqual({
      type: 'listed',
      permissions: ['Set Text', 'Set Address (admin)'],
    })
  })
})
