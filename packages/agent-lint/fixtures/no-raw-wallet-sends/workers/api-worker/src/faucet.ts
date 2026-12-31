// A worker sends from its own server-held key; the transaction manager serves the apps' users.
declare const walletClient: { request(body: unknown): Promise<string> }

export const drip = () => walletClient.request({ method: 'eth_sendRawTransaction', params: [] })
