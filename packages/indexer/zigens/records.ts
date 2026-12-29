import type { RecordKeys } from '../reads/records.types'
import { toAccount } from '../shared/values'

export const countRecords = (
  resolver: ResolverRecords | Readonly<{ address: string }> | null,
) => {
  if (resolver === null || !('texts' in resolver)) return 0
  const { inventory } = toRecordKeys(resolver)
  return (
    (inventory?.knownKeys.length ?? 0) +
    (inventory?.abiContentTypes?.length ?? 0)
  )
}

/** A resolver's record fields, as both zigens deployments serve them. */
export type ResolverRecords = Readonly<{
  address: string
  texts: readonly string[] | null
  dataKeys: readonly string[] | null
  interfaces: readonly Readonly<{ interfaceId: string }>[] | null
  coinTypes: readonly string[] | null
  contentHash: string | null
  abis?: readonly number[] | null
}>

/** The record keys set at a resolver, in bigname's record-key grammar. */
export const toRecordKeys = (resolver: ResolverRecords | null): RecordKeys => ({
  resolver: toAccount(resolver?.address),
  inventory: {
    knownKeys: [
      ...(resolver?.texts ?? []).map((key) => `text:${key}`),
      ...(resolver?.dataKeys ?? []).map((key) => `data:${key}`),
      ...(resolver?.interfaces ?? []).map(
        ({ interfaceId }) => `interface:${interfaceId}`,
      ),
      ...(resolver?.coinTypes ?? []).map((coinType) => `addr:${coinType}`),
      ...(resolver?.contentHash ? ['contenthash'] : []),
    ],
    // Neither indexer keeps cleared keys or keys it cannot serve.
    unsetKeys: [],
    unsupportedKeys: [],
    abiContentTypes:
      resolver?.abis === undefined
        ? null
        : (resolver.abis ?? [])
            .map((type) => BigInt(type))
            .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  },
})
