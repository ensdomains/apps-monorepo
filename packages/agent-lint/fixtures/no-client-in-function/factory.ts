declare const createPublicClient: (config: object) => unknown
declare const createWalletClient: (config: object) => unknown

// Every source file is checked, not only components and hooks.
export const client = createPublicClient({})
export const readerFor = (chain: object) => createPublicClient({ chain }) // expect: no-client-in-function

export const factory = {
  make() {
    return createPublicClient({}) // expect: no-client-in-function
  },
  get wallet() {
    return createWalletClient({}) // expect: no-client-in-function
  },
}

export class Reader {
  client() {
    return createWalletClient({}) // expect: no-client-in-function
  }
  get current() {
    return createPublicClient({}) // expect: no-client-in-function
  }
}
