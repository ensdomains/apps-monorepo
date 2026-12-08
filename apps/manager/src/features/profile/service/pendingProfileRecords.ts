// Covers an RPC that answers from a block before the save's receipt; bigname's lag is covered by the held keys.
export const PENDING_RECORDS_HOLD_MS = 60_000

export type PendingProfileRecords = {
  readonly texts: readonly {
    readonly key: string
    readonly value: string | null
  }[]
  readonly coins: readonly {
    readonly coinType: number
    readonly value: string | null
  }[]
  readonly until: number
}

type ReadRecords = {
  readonly texts: readonly { readonly key: string; readonly value: string }[]
  readonly coins: readonly {
    readonly coinType: number
    readonly value: string
  }[]
}

const putBack = <K, T>(
  read: readonly T[],
  keyOf: (record: T) => K,
  held: readonly { readonly key: K; readonly record: T | null }[],
): T[] => {
  const records = new Map<K, T | null>(
    read.map((record) => [keyOf(record), record]),
  )
  for (const { key, record } of held) records.set(key, record)
  return [...records.values()].flatMap((record) => (record ? [record] : []))
}

/** A read with the confirmed writes put back wherever it disagrees with them, until the hold ends. */
export const holdPendingRecords = <T extends ReadRecords>(
  read: T,
  pending: PendingProfileRecords | undefined,
  now: number,
): T & { readonly pending?: PendingProfileRecords } => {
  if (!pending || now >= pending.until) return read
  const readTexts = new Map(read.texts.map(({ key, value }) => [key, value]))
  const readCoins = new Map(
    read.coins.map(({ coinType, value }) => [coinType, value]),
  )
  // Every write stays held until the window ends: a caught-up read can still be followed by a stale one.
  const texts = pending.texts.filter(
    ({ key, value }) => (readTexts.get(key) ?? null) !== value,
  )
  const coins = pending.coins.filter(
    ({ coinType, value }) => (readCoins.get(coinType) ?? null) !== value,
  )
  return {
    ...read,
    texts: putBack(
      read.texts,
      ({ key }) => key,
      texts.map(({ key, value }) => ({
        key,
        record: value === null ? null : { key, value },
      })),
    ),
    coins: putBack(
      read.coins,
      ({ coinType }) => coinType,
      coins.map(({ coinType, value }) => ({
        key: coinType,
        record: value === null ? null : { coinType, value },
      })),
    ),
    pending,
  }
}
