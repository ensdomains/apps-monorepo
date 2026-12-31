type Provider = { request(body: unknown, options?: unknown): Promise<string> }
declare const walletClient: Provider
declare const provider: Provider | undefined
declare function request(body: unknown): Promise<string>

export const send = () => walletClient.request({ method: 'eth_sendTransaction', params: [] }) // expect: no-raw-wallet-sends
export const raw = () => provider?.request({ method: "eth_sendRawTransaction", params: [] }) // expect: no-raw-wallet-sends
export const rawSync = () => request({ method: `eth_sendRawTransactionSync`, params: [] }) // expect: no-raw-wallet-sends
export const walletSend = () => request({ 'method': 'wallet_sendTransaction', params: [] }) // expect: no-raw-wallet-sends
export const calls = () => request({ "method": 'wallet_sendCalls' as const, params: [] }) // expect: no-raw-wallet-sends
export const userOperation = () => walletClient.request({ method: 'eth_sendUserOperation', params: [] }) // expect: no-raw-wallet-sends
export const optionalCall = () => provider?.request?.({ method: 'eth_sendTransaction', params: [] }) // expect: no-raw-wallet-sends
export const withOptions = () =>
  walletClient.request( // expect: no-raw-wallet-sends
    {
      method: 'eth_sendTransaction',
      params: [],
    },
    { retryDelay: 250 },
  )
