import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { okAsync } from 'neverthrow'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import {
  getResolverOverviewQueryOptions,
  type ResolverOverview,
} from '@/features/resolver/hooks/useResolverOverview'
import { createTestQueryClient, TEST_ACCOUNTS } from '@/test-utils'
import { useInheritedResolverSummary } from './useInheritedResolverSummary'

const bigname = vi.hoisted(() => ({
  resolver: vi.fn(),
  resolverLinks: vi.fn(),
  resolverRoles: vi.fn(),
  events: vi.fn(),
}))
vi.mock('@/lib/bigname', () => ({ bigname }))

const RESOLVER = '0x00000000000000000000000000000000000000aa'
const page = {
  cursor: null,
  next_cursor: null,
  page_size: 100,
  total_count: 0,
  has_more: false,
}
const envelope = <T,>(data: T) => okAsync({ data, page, meta: {} })

const wrapper = ({ children }: { readonly children: ReactNode }) => (
  <QueryClientProvider client={createTestQueryClient()}>
    {children}
  </QueryClientProvider>
)

const deployed = { status: 'success', isDeployed: true } as const

describe('useInheritedResolverSummary', () => {
  it('lists the role holders the indexer serves for the resolver', async () => {
    bigname.resolver.mockReturnValue(
      envelope({
        chain_id: 11155111,
        address: RESOLVER,
        bound_names: { data: [], page },
      }),
    )
    bigname.resolverLinks.mockReturnValue(envelope([]))
    bigname.resolverRoles.mockReturnValue(
      envelope([
        {
          address: TEST_ACCOUNTS.bob,
          registration_id: '1',
          powers: ['set_text'],
          eac_resource: '0',
        },
      ]),
    )
    bigname.events.mockReturnValue(envelope([]))

    const { result } = renderHook(
      () =>
        useInheritedResolverSummary({
          resolver: RESOLVER,
          wallet: TEST_ACCOUNTS.alice,
          code: deployed,
          isRunActive: false,
          isChoiceResolved: true,
        }),
      { wrapper },
    )

    expect(result.current?.kind).toBe('loading')
    await waitFor(() =>
      expect(result.current).toMatchObject({
        kind: 'existing',
        exposure: 'others',
        holders: [{ account: TEST_ACCOUNTS.bob, isYou: false }],
      }),
    )
    expect(bigname.resolverRoles).toHaveBeenCalledWith(
      expect.any(Number),
      RESOLVER,
      expect.anything(),
      expect.anything(),
    )
  })

  it('reads the roles again at checkout instead of trusting a cached list', async () => {
    // The app's client keeps data fresh for an hour; checkout must not rely on that.
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 60 * 60 * 1000, retry: false } },
    })
    const cachedOnlyYou: ResolverOverview = {
      address: RESOLVER,
      nodeCount: 0,
      nodeCountIsLowerBound: false,
      mirrorRegistry: null,
      linkCount: 0,
      linksStatus: 'full',
      rolesStatus: 'full',
      roleHolderCount: 0,
      links: [],
      namedResources: [],
      roles: [],
      events: [],
      eventsHasMore: false,
    }
    client.setQueryData(
      getResolverOverviewQueryOptions({ address: RESOLVER }).queryKey,
      cachedOnlyYou,
    )
    bigname.resolver.mockReturnValue(
      envelope({
        chain_id: 11155111,
        address: RESOLVER,
        bound_names: { data: [], page },
      }),
    )
    bigname.resolverLinks.mockReturnValue(envelope([]))
    bigname.resolverRoles.mockReturnValue(
      envelope([
        {
          address: TEST_ACCOUNTS.bob,
          registration_id: '1',
          powers: ['set_text'],
          eac_resource: '0',
        },
      ]),
    )
    bigname.events.mockReturnValue(envelope([]))

    const { result } = renderHook(
      () =>
        useInheritedResolverSummary({
          resolver: RESOLVER,
          wallet: TEST_ACCOUNTS.alice,
          code: deployed,
          isRunActive: false,
          isChoiceResolved: true,
        }),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    )

    await waitFor(() =>
      expect(result.current).toMatchObject({ exposure: 'others' }),
    )
  })

  it('reads the roles again after the first registration deployed the resolver', async () => {
    // Before the deploy the indexer did not know the resolver, and that answer was cached.
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 60 * 60 * 1000, retry: false } },
    })
    client.setQueryData(
      getResolverOverviewQueryOptions({ address: RESOLVER }).queryKey,
      null,
    )
    bigname.resolver.mockReturnValue(
      envelope({
        chain_id: 11155111,
        address: RESOLVER,
        bound_names: { data: [], page },
      }),
    )
    bigname.resolverLinks.mockReturnValue(envelope([]))
    bigname.resolverRoles.mockReturnValue(
      envelope([
        {
          address: TEST_ACCOUNTS.alice,
          registration_id: '1',
          powers: ['set_text'],
          eac_resource: '0',
        },
      ]),
    )
    bigname.events.mockReturnValue(envelope([]))

    const { result } = renderHook(
      () =>
        useInheritedResolverSummary({
          resolver: RESOLVER,
          wallet: TEST_ACCOUNTS.alice,
          code: deployed,
          isRunActive: false,
          isChoiceResolved: true,
        }),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    )

    await waitFor(() =>
      expect(result.current).toMatchObject({
        kind: 'existing',
        exposure: 'only-you',
      }),
    )
  })

  it.each([
    [
      'no wallet is connected',
      { wallet: undefined, isRunActive: false, isChoiceResolved: true },
    ],
    [
      'a registration run is active',
      {
        wallet: TEST_ACCOUNTS.alice,
        isRunActive: true,
        isChoiceResolved: true,
      },
    ],
    [
      'a picked resolver is still checked or refused',
      {
        wallet: TEST_ACCOUNTS.alice,
        isRunActive: false,
        isChoiceResolved: false,
      },
    ],
  ])('shows nothing while %s', (_, props) => {
    const { result } = renderHook(
      () =>
        useInheritedResolverSummary({
          resolver: RESOLVER,
          code: deployed,
          ...props,
        }),
      { wrapper },
    )

    expect(result.current).toBeNull()
  })
})
