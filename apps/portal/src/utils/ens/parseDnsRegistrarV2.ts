import { type Address, isAddress, isAddressEqual, zeroAddress } from 'viem'

/** The v2 DNS registrar from the build settings. An unset value keeps the v1 import. */
export const parseDnsRegistrarV2 = (
  value: string | undefined,
): Address | null => {
  if (!value) return null
  if (!isAddress(value) || isAddressEqual(value, zeroAddress)) {
    throw new Error(`VITE_DNS_REGISTRAR_V2 is not a contract address: ${value}`)
  }
  return value
}
