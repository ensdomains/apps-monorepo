type Address = `0x${string}`

// Unions with undefined or null.
export type Holder = {
  readonly ownerAddress: string | undefined // expect: address-type
  readonly walletAddress?: string | null // expect: address-type
  readonly hcaAddress: null | string | undefined // expect: address-type
  readonly resolverAddress: Address | undefined
  readonly ownerName: string | undefined
}
export const label = (address: string | null) => address ?? 'none' // expect: address-type

// More role names, and a name that ends in one.
export type Roles = {
  readonly renewerAddress: string // expect: address-type
  readonly registrarAddress: string // expect: address-type
  readonly nftOwnerAddress: string // expect: address-type
  readonly v1ResolverAddress: string // expect: address-type
  readonly paymentTokenAddress: string // expect: address-type
  readonly vaultAddress: string // expect: address-type
  readonly poolAddress: string // expect: address-type
}

// Names that are not an on-chain role pass.
export type Text = {
  readonly nameOrAddress: string
  readonly shortAddress: string
  readonly remoteAddress: string
  readonly inputAddress: string
  readonly nextEthAddress: string
  readonly emailAddress: string | undefined
}

// A class field and a parameter whose string comes from a default.
export class Session {
  address: string = '' // expect: address-type
  private readonly ownerAddress = '' // expect: address-type
  readonly signerAddress: Address = '0x0'
  readonly host = ''
}
export const connect = (address = '') => address // expect: address-type
export const open = (address = DEFAULT_ADDRESS) => address
const DEFAULT_ADDRESS: Address = '0x0'

// A local typed string.
export const read = (raw: string) => {
  const ownerAddress: string = raw.trim() // expect: address-type
  const resolverAddress = raw as Address
  return { ownerAddress, resolverAddress }
}

// A function named for a role whose declared return type is string.
export const getConnectedWalletAddress = (): string | null | undefined => null // expect: address-type
export function ownerAddress(): string | undefined { // expect: address-type
  return undefined
}
export const getResolverAddress = (): Address => '0x0'
export const getPreviewAddress = (owner?: Address): string => owner ?? ''
// Formatting returns text, not an address.
export const formatProfileAddress = (value: string): string => value
export const formatOwnerAddress = (owner: Address): string => owner.slice(0, 6)
