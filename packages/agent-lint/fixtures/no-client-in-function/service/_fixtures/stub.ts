// Test fixtures build a client per case.
declare const createPublicClient: (config: object) => unknown

export const stubClient = () => createPublicClient({})
