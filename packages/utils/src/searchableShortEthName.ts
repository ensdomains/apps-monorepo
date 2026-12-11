// .eth names under 3 characters that exist anyway, so search still offers them
const SEARCHABLE_SHORT_ETH_NAMES: ReadonlySet<string> = new Set(['on.eth'])

export const isSearchableShortEthName = (name: string): boolean =>
  SEARCHABLE_SHORT_ETH_NAMES.has(name)
