export type Payment = {
  readonly amountWei: number // expect: chain-quantity-not-number
  readonly tokenId?: number // expect: chain-quantity-not-number
  readonly gasLimit: number | undefined // expect: chain-quantity-not-number
  readonly maxFeePerGas: bigint
  readonly priceWei: bigint
  readonly priceInGwei: number
  readonly chainId: number
  readonly blockNumber: number
  readonly durationSeconds: number
  readonly weight: number
  readonly tokenIdHex: string
}
export const toLabel = (salt: number): string => String(salt) // expect: chain-quantity-not-number
export const fromWei = (valueWei: bigint): string => valueWei.toString()
export const wei: number = 0 // expect: chain-quantity-not-number
export const nftTokenId: bigint = 1n
export class Bid {
  readonly roleBitmap: number = 0 // expect: chain-quantity-not-number
  readonly count: number = 0
}
export const display = (amountWei: bigint): number => Number(amountWei) / 1e18
