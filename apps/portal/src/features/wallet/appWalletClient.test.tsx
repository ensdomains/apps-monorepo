import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { type Config, connect, disconnect, getConnection } from '@wagmi/core'
import type { ReactNode } from 'react'
import { base } from 'viem/chains'
import { afterEach, expect, it, vi } from 'vitest'
import { WagmiProvider } from 'wagmi'
import { ensChain, wagmiConfig } from '@/lib/wagmi'
import { getAppWalletClient, useAppWalletClient } from './appWalletClient'

const ACCOUNT = '0x1111111111111111111111111111111111111111'

// The app chain and Base, with a mock wallet in place of the app's connectors.
vi.mock('@/lib/wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/wagmi')>()
  const { createConfig, http, mock } = await import('@wagmi/core')
  return {
    ...actual,
    wagmiConfig: createConfig({
      chains: [actual.ensChain, base],
      connectors: [
        mock({ accounts: ['0x1111111111111111111111111111111111111111'] }),
      ],
      syncConnectedChain: false,
      // The provider would otherwise rehydrate an empty connection on mount.
      storage: null,
      transports: { [actual.ensChain.id]: http(), [base.id]: http() },
    }),
  }
})

// Typed for any chain: the mock config also has Base.
const config: Config = wagmiConfig

const connectOnBase = async () => {
  const [connector] = config.connectors
  if (!connector) throw new Error('No mock connector')
  await connect(config, { connector, chainId: base.id })
}

afterEach(() => disconnect(wagmiConfig))

it('hands out a wallet on another chain as the app chain, moving it there to send', async () => {
  await connectOnBase()
  const client = await getAppWalletClient(wagmiConfig, { account: ACCOUNT })
  expect(client.chain.id).toBe(ensChain.id)
  expect(getConnection(wagmiConfig).chainId).toBe(base.id)

  // `sendTransaction` reads the wallet's chain first.
  await client.getChainId()
  expect(getConnection(wagmiConfig).chainId).toBe(ensChain.id)
})

it('does the same from the hook', async () => {
  await connectOnBase()
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <QueryClientProvider client={new QueryClient()}>
        {children}
      </QueryClientProvider>
    </WagmiProvider>
  )
  const { result } = renderHook(() => useAppWalletClient(), { wrapper })
  await waitFor(() => expect(result.current.data?.chain.id).toBe(ensChain.id))
  expect(getConnection(wagmiConfig).chainId).toBe(base.id)

  await result.current.data?.getChainId()
  expect(getConnection(wagmiConfig).chainId).toBe(ensChain.id)
})
