import type { RecordInventory } from '@ens-apps/indexer/bigname'
import { getCoderFromCoin } from '@ensdomains/ensjs/utils'
import { fromThrowable } from 'neverthrow'
import { mainProfileRecords } from '../data/records'

type ProfileRecordKeys = {
  readonly texts: readonly string[]
  readonly coins: readonly number[]
}

export type ShownProfileRecords = {
  readonly texts: readonly { readonly key: string }[]
  readonly coins: readonly { readonly coinType: number }[]
}

const parseKnownKeys = (keys: readonly string[]) => ({
  texts: keys.flatMap((key) =>
    key.startsWith('text:') ? [key.slice('text:'.length)] : [],
  ),
  coins: keys.flatMap((key) => {
    const coinType = key.startsWith('addr:')
      ? Number(key.slice('addr:'.length))
      : Number.NaN
    return Number.isSafeInteger(coinType) ? [coinType] : []
  }),
})

const unique = <T>(values: readonly T[]): T[] => Array.from(new Set(values))

const safeGetCoderFromCoin = fromThrowable(getCoderFromCoin, () => undefined)

const isSupportedCoinType = (coinType: number): boolean =>
  safeGetCoderFromCoin(coinType).isOk()

/** The main profile keys, the keys bigname vouches for, and the keys already shown. */
export const selectProfileRecordKeys = (
  inventory: RecordInventory | undefined,
  shown?: ShownProfileRecords,
): ProfileRecordKeys => {
  // bigname leaves known_keys empty when it can't vouch for the resolver's keys.
  const knownKeys = parseKnownKeys(inventory?.known_keys ?? [])
  // A key just saved stays read from the chain until bigname indexes it.
  const shownTexts = shown?.texts.map(({ key }) => key) ?? []
  const shownCoins = shown?.coins.map(({ coinType }) => coinType) ?? []
  return {
    texts: unique([
      ...mainProfileRecords.texts,
      ...knownKeys.texts,
      ...shownTexts,
    ]),
    coins: unique([
      ...mainProfileRecords.coins,
      ...knownKeys.coins,
      ...shownCoins,
    ]).filter(isSupportedCoinType),
  }
}
