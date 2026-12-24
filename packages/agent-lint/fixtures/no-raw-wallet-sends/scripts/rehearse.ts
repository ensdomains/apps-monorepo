// A script run by hand against a fork.
declare const client: { request(body: unknown): Promise<string> }

export const rehearse = () => client.request({ method: 'eth_sendTransaction', params: [] })
