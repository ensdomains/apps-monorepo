// The transaction manager is where writes are sent.
declare const walletClient: { request(body: unknown): Promise<string> }

export const send = () => walletClient.request({ method: 'wallet_sendCalls', params: [] })
