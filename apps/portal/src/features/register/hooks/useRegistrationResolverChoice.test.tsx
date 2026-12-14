import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { getAddress } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { TEST_ACCOUNTS } from '@/test-utils'
import { useRegistrationResolverChoice } from './useRegistrationResolverChoice'

const reads = vi.hoisted(() => ({
  canSetAddress: vi.fn<() => Promise<boolean>>(),
}))

vi.mock('wagmi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useConnection: () => ({ address: TEST_ACCOUNTS.alice }),
}))
vi.mock('@/features/resolver/queries/getResolverHasCode', () => ({
  getResolverHasCodeQueryOptions: (params: object) => ({
    queryKey: ['resolver-has-code', params],
    queryFn: async () => true,
  }),
}))
vi.mock('@/features/resolver/queries/getCanSetEthAddressOnResolver', () => ({
  getCanSetEthAddressOnResolverQueryOptions: (params: object) => ({
    queryKey: ['can-set-eth-address-on-resolver', params],
    queryFn: reads.canSetAddress,
  }),
}))
vi.mock('@/features/resolver/queries/getWalletResolvers', () => ({
  getWalletResolversQueryOptions: (params: object) => ({
    queryKey: ['wallet-resolvers', params],
    queryFn: async () => [],
  }),
}))

const PICKED = getAddress('0x00000000000000000000000000000000000000bb')
const picked = { kind: 'existing', address: PICKED } as const

describe('useRegistrationResolverChoice', () => {
  it('keeps the resolver confirmed at Start while its checks are re-read', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    reads.canSetAddress.mockResolvedValueOnce(true)
    const { result } = renderHook(
      () => useRegistrationResolverChoice({ name: 'leon.eth' }),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    )
    act(() => result.current.setDraft(picked))
    await waitFor(() => expect(result.current.resolverChoice).toEqual(picked))
    act(() => result.current.confirmResolverChoice())

    // The re-read never answers, as on a window refocus with a slow RPC.
    reads.canSetAddress.mockReturnValue(new Promise(() => {}))
    act(() => {
      void client.invalidateQueries()
    })

    await waitFor(() => expect(result.current.resolverChoice).toBeUndefined())
    expect(result.current.runResolverChoice).toEqual(picked)

    // Picking again drops the hold: the run follows the new pick's checks.
    act(() => result.current.setDraft({ kind: 'create' }))
    expect(result.current.runResolverChoice).toMatchObject({ kind: 'new' })
  })
})
