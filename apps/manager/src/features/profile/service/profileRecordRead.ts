import { fromThrowable } from 'neverthrow'
import { match } from 'ts-pattern'
import {
  type Address,
  decodeErrorResult,
  type Hex,
  isAddressEqual,
  parseAbi,
} from 'viem'

const NAME_REJECTION_ABI = parseAbi([
  'error HttpError(uint16 status, string message)',
  'error UnreachableName(bytes name)',
])
// Statuses a gateway answers for a name it does not know (World answers 400).
const UNKNOWN_NAME_STATUSES: ReadonlySet<number> = new Set([400, 404])

// A resolver that reverts with no reason or UnreachableName (the ENSv2 resolver
// for a reserved name with no v1 resolver), or a gateway that answers 400 or
// 404, does not know the name. viem encodes every other gateway failure as an
// HttpError or Error(string).
export const isNameRejection = (returnData: Hex): boolean =>
  returnData === '0x' ||
  fromThrowable(() =>
    decodeErrorResult({ abi: NAME_REJECTION_ABI, data: returnData }),
  )()
    .map((error) =>
      match(error)
        .with({ errorName: 'UnreachableName' }, () => true)
        .with({ errorName: 'HttpError' }, ({ args: [status] }) =>
          UNKNOWN_NAME_STATUSES.has(status),
        )
        .otherwise(() => false),
    )
    .unwrapOr(false)

type ResolvedItem = { readonly success: boolean; readonly returnData: Hex }

export type RecordFromRead<T> =
  | { readonly source: 'chain'; readonly record: T | null }
  | { readonly source: 'shown'; readonly record: T }

/** A failed read is not an empty record: keep what the profile shows, if the same resolver produced it. */
export const selectRecordFromRead = <T>({
  item,
  decode,
  shown,
  isSameResolver,
}: {
  readonly item: ResolvedItem | undefined
  readonly decode: (data: Hex) => T | null
  readonly shown: T | undefined
  readonly isSameResolver: boolean
}): RecordFromRead<T> => {
  if (item?.success) return { source: 'chain', record: decode(item.returnData) }
  const isFailedRead = item !== undefined && !isNameRejection(item.returnData)
  if (isFailedRead && shown && isSameResolver)
    return { source: 'shown', record: shown }
  return { source: 'chain', record: null }
}

type TextRecord = { readonly key: string; readonly value: string }
type CoinRecord = {
  readonly coinType: number
  readonly value: string
  readonly symbol?: string
}

/** The text and address records a universal-resolver read returns, with failed reads resolved against what is shown. */
export const selectReadRecords = ({
  texts,
  coins,
  resolution,
  shown,
  decodeText,
  decodeCoin,
}: {
  readonly texts: readonly string[]
  readonly coins: readonly number[]
  readonly resolution:
    | {
        readonly resolverAddress: Address
        readonly resolvedData: readonly ResolvedItem[]
      }
    | null
    | undefined
  readonly shown:
    | {
        readonly texts: readonly TextRecord[]
        readonly coins: readonly CoinRecord[]
        readonly resolverAddress?: Address
      }
    | undefined
  readonly decodeText: (data: Hex) => string | null
  readonly decodeCoin: (coin: number, data: Hex) => CoinRecord | null
}) => {
  const isSameResolver = Boolean(
    shown?.resolverAddress &&
      resolution?.resolverAddress &&
      isAddressEqual(shown.resolverAddress, resolution.resolverAddress),
  )
  const textReads = texts.map((key, index) =>
    selectRecordFromRead({
      item: resolution?.resolvedData[index],
      decode: (data) => {
        const value = decodeText(data)
        return value ? { key, value } : null
      },
      shown: shown?.texts.find((text) => text.key === key),
      isSameResolver,
    }),
  )
  const coinReads = coins.map((coin, index) =>
    selectRecordFromRead({
      item: resolution?.resolvedData[texts.length + index],
      decode: (data) => decodeCoin(coin, data),
      shown: shown?.coins.find(({ coinType }) => coinType === coin),
      isSameResolver,
    }),
  )
  return {
    texts: textReads.flatMap(({ record }) => (record ? [{ ...record }] : [])),
    coins: coinReads.flatMap(({ record }) => (record ? [{ ...record }] : [])),
  }
}
