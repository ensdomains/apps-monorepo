// A module at the app boundary builds one client per chain it lists.
declare const createPublicClient: (config: object) => unknown

export const sourcesFor = (chains: ReadonlyArray<object>) =>
  chains.map((chain) => createPublicClient({ chain }))
