type Provider = { request(body: unknown): Promise<string> }
declare const walletClient: Provider
declare function request(body: unknown): Promise<string>
declare function rpcCall(url: string, method: string, params: unknown): Promise<string>

// A transport that forwards whatever method it is given.
export const forward = (body: { readonly method: string; readonly params: unknown }) =>
  walletClient.request({ method: body.method, params: body.params })
export const forwardShorthand = (method: string, params: unknown) => request({ method, params })
const sendMethod = 'eth_sendTransaction'
export const held = () => request({ method: sendMethod, params: [] })

// Reads, signatures and wallet settings are not sends.
export const call = () => request({ method: 'eth_call', params: [] })
export const chain = () => request({ method: 'eth_chainId' })
export const typedData = () => request({ method: 'eth_signTypedData_v4', params: [] })
export const sign = () => request({ method: 'personal_sign', params: [] })
export const signOnly = () => request({ method: 'eth_signTransaction', params: [] })
export const switchChain = () => request({ method: 'wallet_switchEthereumChain', params: [] })
export const callsStatus = () => request({ method: 'wallet_getCallsStatus', params: [] })
export const capabilities = () => request({ method: 'wallet_getCapabilities', params: [] })

// Only the first argument's own method counts.
export const nested = () => request({ method: 'eth_call', params: [{ method: 'eth_sendTransaction' }] })
export const second = () => walletClient.request({ id: 1 } as never)

// Names in a list, a comment or a plain string are not calls.
export const sendingMethods = ['eth_sendTransaction', 'wallet_sendCalls']
export const sendingSet = new Set(['eth_sendRawTransaction', 'eth_sendUserOperation'])
// eth_sendTransaction is sent by the transaction manager.
export const label = 'wallet_sendTransaction'

// Another function with the method as a string argument, and a request whose first
// argument is not an object literal.
export const helper = () => rpcCall('https://rpc.invalid', 'eth_sendTransaction', [])
export const notObject = () => request('eth_sendTransaction')
export const built = (body: unknown) => request(body)
