import type { RecordKeys } from '@ens-apps/indexer/reads'
import { type Address, isAddressEqual } from 'viem'
import type { SupplementalResolverRecords } from './resolverRecordCalls'

export const selectResolverInventory = (
  keys: RecordKeys | null,
  resolver: Address,
) =>
  keys?.resolver && isAddressEqual(keys.resolver, resolver)
    ? keys.inventory
    : null

export const getUneditableRecordWarnings = (
  records: SupplementalResolverRecords,
): readonly string[] => {
  const keys = [
    ...(records.data ?? []).map(({ key }) => `data:${key}`),
    ...(records.interfaces ?? []).map(
      ({ interfaceId }) => `interface:${interfaceId}`,
    ),
  ]
  return keys.length
    ? [
        `These records cannot be edited here and will not be copied to the replacement resolver: ${keys.join(', ')}.`,
      ]
    : []
}
