import { createStore, useSelector } from '@xstate/store-react'
import {
  type Account,
  type Chain,
  createWalletClient,
  custom,
  type EIP1193RequestFn,
  type Transport,
  type WalletClient,
} from 'viem'
import {
  type WalletRequestListener,
  whileWalletAsks,
} from './walletSignaturePrompt'

// The requests a wallet answers only once the user signs or sends.
const SIGNING_METHODS: ReadonlySet<string> = new Set([
  'eth_sendTransaction',
  'wallet_sendTransaction',
  'wallet_sendCalls',
  'eth_sign',
  'personal_sign',
  'eth_signTypedData',
  'eth_signTypedData_v3',
  'eth_signTypedData_v4',
])

export const isSigningMethod = (method: string): boolean =>
  SIGNING_METHODS.has(method)

/** How many signing requests the connected wallet holds right now. */
export const walletPromptStore = createStore({
  context: { open: 0 },
  on: {
    opened: (context) => ({ open: context.open + 1 }),
    closed: (context) => ({ open: Math.max(0, context.open - 1) }),
  },
})

export const reportWalletPrompt: WalletRequestListener = (isOpen) =>
  isOpen
    ? walletPromptStore.trigger.opened()
    : walletPromptStore.trigger.closed()

export const useIsWalletPromptOpen = (): boolean =>
  useSelector(walletPromptStore, (state) => state.context.open > 0)

/**
 * The same wallet client, reporting each signing request as open from the
 * moment it is sent to the wallet until the wallet answers or refuses.
 */
export const trackWalletPrompts = <TChain extends Chain | undefined>(
  client: WalletClient<Transport, TChain, Account>,
  onChange: WalletRequestListener,
): WalletClient<Transport, TChain, Account> => {
  const forward = client.request as EIP1193RequestFn
  return createWalletClient({
    account: client.account,
    chain: client.chain,
    transport: custom(
      {
        request: ({ method, params }) =>
          isSigningMethod(method)
            ? whileWalletAsks(onChange, () => forward({ method, params }))
            : forward({ method, params }),
      },
      { retryCount: 0 },
    ),
  })
}
