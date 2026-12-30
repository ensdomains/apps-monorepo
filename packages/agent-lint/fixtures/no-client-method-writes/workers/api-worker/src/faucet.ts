// A worker sends from its own server-held key; the transaction manager serves the apps' users.
declare const walletClient: { sendTransaction(request: object): Promise<string> }

export const drip = () => walletClient.sendTransaction({})
