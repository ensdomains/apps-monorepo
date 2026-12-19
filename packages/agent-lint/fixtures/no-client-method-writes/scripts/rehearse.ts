// A script run by hand against a fork.
declare const client: { sendTransaction(request: object): Promise<string> }

export const rehearse = () => client.sendTransaction({})
