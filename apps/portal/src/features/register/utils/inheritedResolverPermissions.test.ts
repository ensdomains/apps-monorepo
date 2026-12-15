import { describe, expect, it } from 'vitest'
import type {
  ResolverOverview,
  ResolverRole,
} from '@/features/resolver/hooks/useResolverOverview'
import {
  computeResolverResource,
  encodeResolverRoleBitmap,
  type ResolverRole as RoleName,
} from '@/lib/roles/resolverRoles'
import { TEST_ACCOUNTS } from '@/test-utils/wagmi.mock'
import {
  summarizeInheritedResolver,
  toInheritedResolverCodeRead,
  toInheritedResolverRolesRead,
} from './inheritedResolverPermissions'

const RESOLVER = '0x00000000000000000000000000000000000000aa'
const wallet = TEST_ACCOUNTS.alice

const role = (
  account: string,
  roles: readonly RoleName[],
  resource: string | null = '0',
): ResolverRole => ({
  account,
  resource,
  roleBitmap: encodeResolverRoleBitmap([...roles]).toString(),
  blockNumber: 1,
  transactionHash: null,
  timestamp: null,
  name: null,
})

const overview = (
  roles: readonly ResolverRole[],
  rolesStatus: ResolverOverview['rolesStatus'] = 'full',
): ResolverOverview => ({
  address: RESOLVER,
  nodeCount: 1,
  nodeCountIsLowerBound: false,
  mirrorRegistry: null,
  linkCount: 0,
  linksStatus: 'full',
  rolesStatus,
  roleHolderCount: null,
  links: [],
  namedResources: [],
  roles,
  events: null,
  eventsHasMore: false,
})

const deployed = { status: 'success', isDeployed: true } as const

type Reads = Parameters<typeof summarizeInheritedResolver>[0]

const summarize = (roles: Reads['roles'], code: Reads['code'] = deployed) =>
  summarizeInheritedResolver({ resolver: RESOLVER, wallet, code, roles })

describe('summarizeInheritedResolver', () => {
  it('marks nobody as you when no wallet is connected', () => {
    const summary = summarizeInheritedResolver({
      resolver: RESOLVER,
      wallet: undefined,
      code: deployed,
      roles: {
        status: 'success',
        overview: overview([role(wallet, ['ROLE_SET_TEXT'])]),
      },
    })

    expect(summary).toMatchObject({
      kind: 'existing',
      exposure: 'others',
      holders: [{ isYou: false }],
    })
  })

  it.each([
    ['the code read is pending', { status: 'pending' }, 'loading'],
    ['the code read failed', { status: 'error' }, 'unavailable'],
    [
      'no resolver is deployed yet',
      { status: 'success', isDeployed: false },
      'new',
    ],
  ] as const)('reports %s without reading roles', (_, code, kind) => {
    expect(summarize({ status: 'pending' }, code)).toEqual({
      kind,
      resolver: RESOLVER,
    })
  })

  it.each([
    ['are loading', { status: 'pending' }, 'loading'],
    ['failed to load', { status: 'error' }, 'unavailable'],
    [
      'are unknown to the indexer',
      { status: 'success', overview: null },
      'unavailable',
    ],
    [
      'are unsupported by the indexer',
      { status: 'success', overview: overview([], 'unsupported') },
      'unavailable',
    ],
  ] as const)(
    'never reports an empty list while roles %s',
    (_, roles, kind) => {
      expect(summarize(roles).kind).toBe(kind)
    },
  )

  it('lists every other holder before the wallet, with its permissions', () => {
    const summary = summarize({
      status: 'success',
      overview: overview([
        role(wallet, ['ROLE_SET_TEXT', 'ROLE_SET_TEXT_ADMIN']),
        role(TEST_ACCOUNTS.bob, ['ROLE_SET_ADDRESS', 'ROLE_SET_TEXT']),
        role(TEST_ACCOUNTS.charlie, ['ROLE_UPGRADE']),
      ]),
    })

    expect(summary).toEqual({
      kind: 'existing',
      resolver: RESOLVER,
      exposure: 'others',
      isComplete: true,
      holders: [
        {
          account: TEST_ACCOUNTS.bob,
          isYou: false,
          grants: [
            {
              id: '0',
              isRoot: true,
              scope: 'All names',
              access: {
                type: 'listed',
                permissions: ['Set Address', 'Set Text'],
              },
            },
          ],
        },
        {
          account: TEST_ACCOUNTS.charlie.toLowerCase(),
          isYou: false,
          grants: [
            {
              id: '0',
              isRoot: true,
              scope: 'All names',
              access: { type: 'listed', permissions: ['Upgrade'] },
            },
          ],
        },
        {
          account: wallet.toLowerCase(),
          isYou: true,
          grants: [
            {
              id: '0',
              isRoot: true,
              scope: 'All names',
              access: {
                type: 'listed',
                permissions: ['Set Text', 'Set Text (admin)'],
              },
            },
          ],
        },
      ],
    })
  })

  it('keeps a narrower grant apart from the resolver-wide one', () => {
    const avatar = computeResolverResource({ kind: 'text', key: 'avatar' })
    const summary = summarize({
      status: 'success',
      overview: overview([
        role(TEST_ACCOUNTS.bob, ['ROLE_SET_ADDRESS']),
        role(TEST_ACCOUNTS.bob, ['ROLE_SET_TEXT'], avatar.toString()),
      ]),
    })

    expect(summary.kind === 'existing' && summary.holders[0]?.grants).toEqual([
      {
        id: '0',
        isRoot: true,
        scope: 'All names',
        access: { type: 'listed', permissions: ['Set Address'] },
      },
      {
        id: avatar.toString(),
        isRoot: false,
        scope: 'text "avatar"',
        access: { type: 'listed', permissions: ['Set Text'] },
      },
    ])
  })

  it.each([
    [
      'only the wallet holds roles',
      [role(wallet, ['ROLE_SET_TEXT'])],
      'full',
      'only-you',
    ],
    ['nobody holds roles', [], 'full', 'nobody'],
    [
      'the list is partial',
      [role(wallet, ['ROLE_SET_TEXT'])],
      'partial',
      'unconfirmed',
    ],
    ['the list is partial', [], 'partial', 'unconfirmed'],
  ] as const)(
    'reports no other holder as confirmed only when %s',
    (_, roles, status, exposure) => {
      const summary = summarize({
        status: 'success',
        overview: overview(roles, status),
      })

      expect(summary).toMatchObject({
        kind: 'existing',
        exposure,
        isComplete: status === 'full',
      })
    },
  )
})

describe('toInheritedResolverCodeRead', () => {
  it.each([
    [
      { status: 'success', data: '0x6080' },
      { status: 'success', isDeployed: true },
    ],
    [
      { status: 'success', data: '0x' },
      { status: 'success', isDeployed: false },
    ],
    [
      { status: 'success', data: null },
      { status: 'success', isDeployed: false },
    ],
    [{ status: 'error', data: undefined }, { status: 'error' }],
    [{ status: 'pending', data: undefined }, { status: 'pending' }],
  ] as const)('reads %o as %o', (query, read) => {
    expect(toInheritedResolverCodeRead(query)).toEqual(read)
  })
})

describe('toInheritedResolverRolesRead', () => {
  it.each([
    [
      { status: 'success', data: null },
      { status: 'success', overview: null },
    ],
    [{ status: 'error', data: undefined }, { status: 'error' }],
    [{ status: 'pending', data: undefined }, { status: 'pending' }],
  ] as const)('reads %o as %o', (query, read) => {
    expect(toInheritedResolverRolesRead(query)).toEqual(read)
  })
})
