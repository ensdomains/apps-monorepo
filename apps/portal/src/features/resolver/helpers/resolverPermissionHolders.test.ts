import { describe, expect, it } from 'vitest'
import type { ResolverOverview } from '@/features/resolver/hooks/useResolverOverview'
import { encodeResolverRoleBitmap } from '@/lib/roles/resolverRoles'
import { TEST_ACCOUNTS } from '@/test-utils/wagmi.mock'
import { summarizeResolverHolders } from './resolverPermissionHolders'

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
