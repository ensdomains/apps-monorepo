import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { getAddress } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getCanSetEthAddressOnResolverQueryOptions } from '@/features/resolver/queries/getCanSetEthAddressOnResolver'
import { getResolverHasCodeQueryOptions } from '@/features/resolver/queries/getResolverHasCode'
import { TEST_ACCOUNTS } from '@/test-utils'
import { useResolverChoice } from './useResolverChoice'

const reads = vi.hoisted(() => ({
  hasCode: vi.fn<() => Promise<boolean>>(),
  canSetAddress: vi.fn<() => Promise<boolean>>(),
}))

vi.mock('@/features/resolver/queries/getResolverHasCode', () => ({
  getResolverHasCodeQueryOptions: (params: object) => ({
    queryKey: ['resolver-has-code', params],
    queryFn: reads.hasCode,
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

const wallet = TEST_ACCOUNTS.alice
const WALLET_RESOLVER = getAddress('0x00000000000000000000000000000000000000aa')
const SAVED_DEFAULT = getAddress('0x00000000000000000000000000000000000000bb')
const NAME = 'leon.eth'

/** The app's client: answers stay fresh for an hour unless a query says otherwise. */
const clientWithCachedChecks = (canSetAddress: boolean) => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: 60 * 60 * 1000, retry: false } },
  })
  client.setQueryData(
    getResolverHasCodeQueryOptions({ resolverAddress: SAVED_DEFAULT }).queryKey,
    true,
  )
  client.setQueryData(
    getCanSetEthAddressOnResolverQueryOptions({
      resolverAddress: SAVED_DEFAULT,
      name: NAME,
      account: wallet,
    }).queryKey,
    canSetAddress,
  )
  return client
}

const renderChoice = (client: QueryClient) =>
  renderHook(
    () =>
      useResolverChoice({
        wallet,
        walletResolver: WALLET_RESOLVER,
        defaultResolver: { address: SAVED_DEFAULT, source: 'saved' },
        probeName: NAME,
      }),
    {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  ).result

beforeEach(() => {
  reads.hasCode.mockResolvedValue(true)
})

describe('useResolverChoice', () => {
  it('does not start from a cached permission that has since been revoked', async () => {
    reads.canSetAddress.mockResolvedValue(false)
    const result = renderChoice(clientWithCachedChecks(true))

    // The cached "can write" is not trusted while it is re-read.
    expect(result.current.outcome).toEqual({
      kind: 'blocked',
      problem: 'checking',
    })
    await waitFor(() =>
      expect(result.current.outcome).toEqual({
        kind: 'blocked',
        problem: 'not-writable',
      }),
    )
  })

  it('unblocks once a refused wallet has been granted the role', async () => {
    reads.canSetAddress.mockResolvedValue(true)
    const result = renderChoice(clientWithCachedChecks(false))

    await waitFor(() =>
      expect(result.current.outcome).toEqual({
        kind: 'ready',
        selection: { kind: 'resolver', address: SAVED_DEFAULT },
      }),
    )
  })
})
