import { describe, expect, it } from 'vitest'
import type { ResolverOverview } from '@/features/resolver/hooks/useResolverOverview'
import {
  computeResolverResource,
  encodeResolverRoleBitmap,
  type ResolverRole,
  resolverAdminRoleOf,
  resolverPermissions,
} from '@/lib/roles/resolverRoles'
import { TEST_ACCOUNTS } from '@/test-utils/wagmi.mock'
import {
  grantAccessOf,
  grantScopeLine,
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

  const setterRoles: readonly ResolverRole[] = [
    'ROLE_SET_ADDRESS',
    'ROLE_SET_TEXT',
    'ROLE_SET_CONTENTHASH',
    'ROLE_SET_ABI',
    'ROLE_SET_INTERFACE',
    'ROLE_SET_NAME',
    'ROLE_SET_DATA',
  ]

  it.each([
    [
      'every user and admin role',
      [...userRoles, ...adminRoles],
      { type: 'full' },
    ],
    [
      'every user role and no admin role',
      userRoles,
      { type: 'all-records', also: ['Link', 'Name Contract', 'Upgrade'] },
    ],
    [
      'every role but one',
      [...userRoles.filter((role) => role !== 'ROLE_UPGRADE'), ...adminRoles],
      { type: 'all-records' },
    ],
    [
      'every setter role plus Upgrade',
      [...setterRoles, 'ROLE_UPGRADE'],
      { type: 'all-records', also: ['Upgrade'] },
    ],
    [
      'every setter role and nothing else',
      setterRoles,
      { type: 'all-records', also: [] },
    ],
    [
      'every setter role but one',
      setterRoles.filter((role) => role !== 'ROLE_SET_TEXT'),
      { type: 'listed' },
    ],
    ['admin roles only', adminRoles, { type: 'listed' }],
    ['no role', [], { type: 'listed', permissions: [] }],
  ] as const)('reads %s', (_, roles, access) => {
    expect(grantAccessOf(roles)).toMatchObject(access)
  })

  it('names the admin roles next to the records, never hides them', () => {
    const access = grantAccessOf([
      ...userRoles.filter((role) => role !== 'ROLE_UPGRADE'),
      ...adminRoles,
    ])

    expect(access.type === 'all-records' && access.also).toContain(
      'Set Text (admin)',
    )
    expect(access.type === 'all-records' && access.also).not.toContain(
      'Set Text',
    )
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

describe('grantScopeLine', () => {
  it.each([
    [
      'a resolver-wide grant',
      { isRoot: true, scope: 'All names' },
      'On every name',
    ],
    [
      'a grant on one record key',
      { isRoot: false, scope: 'text "avatar"' },
      'The text "avatar" record, on every name',
    ],
    [
      'a grant whose scope cannot be read',
      { isRoot: false, scope: 'Unreadable scope' },
      'A scope that could not be read, on every name',
    ],
  ] as const)('words %s', (_, grant, line) => {
    expect(grantScopeLine(grant)).toBe(line)
  })
})

describe('summarizeResolverHolders, scoped grants', () => {
  it('lists every role of a scoped grant instead of calling it full control', () => {
    const avatar = computeResolverResource({ kind: 'text', key: 'avatar' })
    const userRoles: readonly ResolverRole[] = resolverPermissions.map(
      ({ key }) => key,
    )
    const every = [...userRoles, ...userRoles.map(resolverAdminRoleOf)]
    const summary = summarizeResolverHolders(
      {
        ...overview('full'),
        roles: [
          {
            account: TEST_ACCOUNTS.bob,
            resource: avatar.toString(),
            roleBitmap: encodeResolverRoleBitmap(every).toString(),
            blockNumber: 1,
            transactionHash: null,
            timestamp: null,
            name: null,
          },
        ],
      },
      undefined,
    )

    expect(
      summary.kind === 'listed' && summary.holders[0]?.grants[0]?.access.type,
    ).toBe('listed')
  })
})
