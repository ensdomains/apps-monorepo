import { QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { okAsync } from 'neverthrow'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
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

  it.each([
    ['no wallet is connected', { wallet: undefined, isRunActive: false }],
    [
      'a registration run is active',
      { wallet: TEST_ACCOUNTS.alice, isRunActive: true },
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
