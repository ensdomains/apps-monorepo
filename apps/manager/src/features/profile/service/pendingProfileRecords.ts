import { getCoderFromCoin } from '@ensdomains/ensjs/utils'
import { fromThrowable } from 'neverthrow'
import { type Address, isAddressEqual } from 'viem'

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
  // Absent when the save did not write it, `null` when it cleared it.
  readonly contentHash?: string | null
  readonly abi?: string | null
  readonly until: number
  // The resolver the writes went to: a read from any other resolver does not get them back.
  readonly resolverAddress: Address | undefined
}

type RecordWrites = Pick<
  PendingProfileRecords,
  'texts' | 'coins' | 'contentHash' | 'abi'
>

// A read that names another resolver ends the hold; one that names none is a node that has not caught up.
const isOtherResolver = (
  held: Address | undefined,
  read: Address | undefined,
): boolean => Boolean(read && !(held && isAddressEqual(held, read)))

const isSameResolver = (
  a: Address | undefined,
  b: Address | undefined,
): boolean => Boolean(a && b && isAddressEqual(a, b))

// The read returns an address re-encoded by its coder (checksummed for EVM coins), so hold writes in that form.
const toDecodedForm = (coinType: number, value: string): string =>
  fromThrowable(() => {
    const coder = getCoderFromCoin(coinType)
    return coder.encode(coder.decode(value))
  })().unwrapOr(value)

type ReadRecords = {
  readonly texts: readonly { readonly key: string; readonly value: string }[]
  readonly coins: readonly {
    readonly coinType: number
    readonly value: string
  }[]
  readonly contentHash?: string
  readonly abi?: string
  readonly resolverAddress?: Address
}

const holdValue = (
  written: string | null | undefined,
  read: string | undefined,
): string | undefined => (written === undefined ? read : (written ?? undefined))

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
  if (
    !pending ||
    now >= pending.until ||
    isOtherResolver(pending.resolverAddress, read.resolverAddress)
  )
    return read
  const readTexts = new Map(read.texts.map(({ key, value }) => [key, value]))
  const readCoins = new Map(
    read.coins.map(({ coinType, value }) => [coinType, value]),
  )
  // Every write stays held until the window ends: a caught-up read can still be followed by a stale one.
  const texts = pending.texts.filter(
    ({ key, value }) => (readTexts.get(key) ?? null) !== value,
  )
  const coins = pending.coins
    .map(({ coinType, value }) => ({
      coinType,
      value: value === null ? null : toDecodedForm(coinType, value),
    }))
    .filter(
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
    ...(pending.contentHash === undefined
      ? {}
      : { contentHash: holdValue(pending.contentHash, read.contentHash) }),
    ...(pending.abi === undefined
      ? {}
      : { abi: holdValue(pending.abi, read.abi) }),
    pending,
  }
}

// `null` is a cleared record, a write like any other; only `undefined` means not written.
const newerWrite = (
  write: string | null | undefined,
  earlier: string | null | undefined,
): string | null | undefined => (write === undefined ? earlier : write)

/** A save's writes held on top of an earlier save's hold that is still running on the same resolver; the newer write wins a shared key. */
export const mergePendingWrites = ({
  previous,
  writes,
  resolverAddress,
  now,
  until,
}: {
  readonly previous: PendingProfileRecords | undefined
  readonly writes: RecordWrites
  readonly resolverAddress: Address | undefined
  readonly now: number
  readonly until: number
}): PendingProfileRecords => {
  const earlier =
    previous &&
    now < previous.until &&
    isSameResolver(previous.resolverAddress, resolverAddress)
      ? previous
      : undefined
  const contentHash = newerWrite(writes.contentHash, earlier?.contentHash)
  const abi = newerWrite(writes.abi, earlier?.abi)
  const writtenTexts = new Set(writes.texts.map(({ key }) => key))
  const writtenCoins = new Set(writes.coins.map(({ coinType }) => coinType))
  return {
    texts: [
      ...(earlier?.texts.filter(({ key }) => !writtenTexts.has(key)) ?? []),
      ...writes.texts,
    ],
    coins: [
      ...(earlier?.coins.filter(
        ({ coinType }) => !writtenCoins.has(coinType),
      ) ?? []),
      ...writes.coins,
    ],
    ...(contentHash === undefined ? {} : { contentHash }),
    ...(abi === undefined ? {} : { abi }),
    until,
    resolverAddress,
  }
}

/** The cached records after any confirmed record write: its writes merged into the hold and applied to the cached read, or to the editor snapshot when no read from that resolver is cached. */
export const recordsAfterWrite = <T extends ReadRecords>({
  previous,
  snapshot,
  writes,
  resolverAddress,
  now,
}: {
  readonly previous:
    | (T & { readonly pending?: PendingProfileRecords })
    | undefined
  readonly snapshot: T | undefined
  readonly writes: RecordWrites
  readonly resolverAddress: Address | undefined
  readonly now: number
}) => {
  const base =
    previous && isSameResolver(previous.resolverAddress, resolverAddress)
      ? previous
      : snapshot && { ...snapshot, resolverAddress }
  // With nothing from this resolver to apply the writes to, leave the cache as it is.
  if (!base) return previous
  return holdPendingRecords(
    base,
    mergePendingWrites({
      previous: previous?.pending,
      writes,
      resolverAddress,
      now,
      until: now + PENDING_RECORDS_HOLD_MS,
    }),
    now,
  )
}
