// A test sends a raw request to a stub wallet.
declare const walletClient: { request(body: unknown): Promise<string> }

export const sent = () => walletClient.request({ method: 'eth_sendTransaction', params: [] })
