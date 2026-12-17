import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { getAddress } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeDefaultResolver } from '@/features/resolver/defaultResolver/defaultResolver'
import { ensChain } from '@/lib/wagmi'
import { TEST_ACCOUNTS } from '@/test-utils'
import { useRegistrationResolverChoice } from './useRegistrationResolverChoice'

const reads = vi.hoisted(() => ({
  canSetAddress: vi.fn<(name?: string) => Promise<boolean>>(),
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
vi.mock(
  '@/features/resolver/queries/getCanSetEthAddressOnResolver',
  async (original) => ({
    ...(await original<
      typeof import('@/features/resolver/queries/getCanSetEthAddressOnResolver')
    >()),
    getCanSetEthAddressOnResolverQueryOptions: (params: {
      readonly name: string
    }) => ({
      queryKey: ['can-set-eth-address-on-resolver', params],
      queryFn: () => reads.canSetAddress(params.name),
    }),
  }),
)
vi.mock('@/features/resolver/queries/getWalletResolvers', () => ({
  getWalletResolversQueryOptions: (params: object) => ({
    queryKey: ['wallet-resolvers', params],
    queryFn: async () => [],
  }),
}))

const PICKED = getAddress('0x00000000000000000000000000000000000000bb')
const picked = { kind: 'existing', address: PICKED } as const

afterEach(() => {
  localStorage.clear()
  reads.canSetAddress.mockReset()
})

describe('useRegistrationResolverChoice', () => {
  it('checks a mixed-case name as its normalized form', async () => {
    const name = 'Alice.eth'
    const checked = ['alice.eth']
    reads.canSetAddress.mockReset()
    reads.canSetAddress.mockResolvedValue(true)
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const { result } = renderHook(
      () => useRegistrationResolverChoice({ name, isAttemptOpen: false }),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    )

    await waitFor(() => expect(result.current.outcome).not.toBeNull())
    await waitFor(() =>
      expect(reads.canSetAddress.mock.calls.map(([n]) => n)).toEqual(checked),
    )
  })

  it('keeps the confirmed default for the open attempt when another tab saves a new one', async () => {
    const SAVED_A = getAddress('0x00000000000000000000000000000000000000aa')
    const SAVED_B = getAddress('0x00000000000000000000000000000000000000cc')
    writeDefaultResolver(
      localStorage,
      ensChain.id,
      TEST_ACCOUNTS.alice,
      SAVED_A,
    )
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    reads.canSetAddress.mockResolvedValueOnce(true)
    const { result } = renderHook(
      () =>
        useRegistrationResolverChoice({
          name: 'leon.eth',
          isAttemptOpen: true,
        }),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    )
    const confirmedA = { kind: 'existing', address: SAVED_A } as const
    await waitFor(() =>
      expect(result.current.resolverChoice).toEqual(confirmedA),
    )
    act(() => result.current.confirmResolverChoice())

    // Another tab saves default B; its check never answers while the dialog is open.
    reads.canSetAddress.mockReturnValue(new Promise(() => {}))
    act(() => {
      writeDefaultResolver(
        localStorage,
        ensChain.id,
        TEST_ACCOUNTS.alice,
        SAVED_B,
      )
      window.dispatchEvent(new StorageEvent('storage'))
    })

    await waitFor(() =>
      expect(result.current.defaultResolver?.address).toBe(SAVED_B),
    )
    expect(result.current.resolverChoice).toBeUndefined()
    // Not the wallet's own resolver, and not B: the run keeps what was confirmed.
    expect(result.current.runResolverChoice).toEqual(confirmedA)
  })

  it('keeps the resolver confirmed at Start while its checks are re-read', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    reads.canSetAddress.mockResolvedValueOnce(true)
    const { result } = renderHook(
      () =>
        useRegistrationResolverChoice({
          name: 'leon.eth',
          isAttemptOpen: false,
        }),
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
