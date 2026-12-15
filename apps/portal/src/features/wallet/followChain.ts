import {
  type Account,
  type Chain,
  createWalletClient,
  custom,
  type EIP1193RequestFn,
  type Transport,
  type WalletClient,
} from 'viem'

// The manager's `lib/wallet/followChain`, without its typed-data retry.

// Answered for the wallet's active chain, so it must be on the client's chain.
// Wallets run a `wallet_sendCalls` bundle there too, whatever chain it names.
const CHAIN_BOUND_METHODS = new Set([
  'eth_chainId',
  'eth_sendTransaction',
  'wallet_sendTransaction',
  'wallet_sendCalls',
])

/**
 * A wallet client for `chain` over a connector client that may be on another
 * chain. Transactions first move the wallet to `chain`.
 */
export const followChain = <TChain extends Chain>(
  client: Readonly<{ account: Account; request: unknown }>,
  chain: TChain,
  ensureChain: (chainId: number) => Promise<void>,
): WalletClient<Transport, TChain, Account> => {
  const forward = client.request as EIP1193RequestFn
  return createWalletClient({
    account: client.account,
    chain,
    transport: custom(
      {
        async request({ method, params }) {
          if (CHAIN_BOUND_METHODS.has(method)) await ensureChain(chain.id)
          return forward({ method, params })
        },
      },
      { retryCount: 0 },
    ),
  })
}
