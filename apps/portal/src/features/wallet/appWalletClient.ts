import { getWalletClient } from '@wagmi/core/actions'
import { useMemo } from 'react'
import type { Address } from 'viem'
import { type Config, useWalletClient } from 'wagmi'
import { ensChain, wagmiConfig } from '@/lib/wagmi'
import { ensureWalletChain } from './ensureWalletChain'
import { followChain } from './followChain'

// A wallet left on another chain (Coinbase Wallet starts on Base) is moved to
// the app chain before it sends, instead of failing the chain check.

/** The connected wallet's client on the app chain, wherever the wallet is. */
export const getAppWalletClient = async (
  config: Config,
  params: { readonly account?: Address },
) =>
  followChain(
    await getWalletClient(config, {
      ...params,
      chainId: ensChain.id,
      assertChainId: false,
    }),
    ensChain,
    (chainId) => ensureWalletChain(config, chainId),
  )

/** {@link getAppWalletClient} as a hook. */
export const useAppWalletClient = () => {
  const { data } = useWalletClient({
    chainId: ensChain.id,
    assertChainId: false,
  })
  // One per connector client: a request wrapper over wagmi's, as in the manager.
  const walletClient = useMemo(
    () =>
      data &&
      followChain(data, ensChain, (chainId) =>
        ensureWalletChain(wagmiConfig, chainId),
      ),
    [data],
  )
  return { data: walletClient }
}
