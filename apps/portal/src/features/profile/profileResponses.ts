import { BignameError, toUnixSeconds } from '@ens-apps/indexer/bigname'
import { err, ok } from 'neverthrow'
import { match } from 'ts-pattern'
import { isAddress } from 'viem'

const unreadable = (resource: string) =>
  err(
    new BignameError({
      code: 'malformed_response',
      message: `Unusable ${resource} response`,
    }),
  )

export const validateDetail = <
  T extends { readonly data: { readonly read_status: string } },
>(
  response: T,
) =>
  match(response.data?.read_status)
    .with('ok', 'not_found', () => ok(response))
    .with('stale', () =>
      err(new BignameError({ code: 'stale', message: 'Stale name detail' })),
    )
    .otherwise(() => unreadable('name detail'))

const isKeyList = (value: unknown) =>
  Array.isArray(value) && value.every((key: unknown) => typeof key === 'string')

type InventoryResponse = {
  readonly data: {
    readonly resolver?: unknown
    readonly inventory?: {
      readonly known_keys: unknown
      readonly unsupported_keys: unknown
    }
  }
}

const validResolver = (resolver: unknown) =>
  resolver == null ||
  (typeof resolver === 'object' &&
    'address' in resolver &&
    (resolver.address === null ||
      (typeof resolver.address === 'string' &&
        isAddress(resolver.address, { strict: false }))))

export const validateInventory =
  (source: 'name' | 'resolver') =>
  <T extends InventoryResponse>(response: T) => {
    const inventory = response.data?.inventory
    return (source !== 'name' || validResolver(response.data?.resolver)) &&
      isKeyList(inventory?.known_keys) &&
      isKeyList(inventory?.unsupported_keys)
      ? ok(response)
      : unreadable(`${source} inventory`)
  }

const isHistoryRow = (row: unknown) =>
  typeof row === 'object' &&
  row !== null &&
  'type' in row &&
  typeof row.type === 'string' &&
  ('transaction_hash' in row === false ||
    row.transaction_hash === null ||
    typeof row.transaction_hash === 'string') &&
  'timestamp' in row &&
  (row.timestamp === null ||
    (typeof row.timestamp === 'string' &&
      toUnixSeconds(row.timestamp) !== null))

export const validateHistory = <T extends { readonly data: unknown }>(
  response: T,
) =>
  Array.isArray(response.data) && response.data.every(isHistoryRow)
    ? ok(response)
    : unreadable('name history')

export const validateSubnames = <T extends { readonly data: unknown }>(
  response: T,
) =>
  Array.isArray(response.data) &&
  response.data.every(
    (row: unknown) =>
      typeof row === 'object' &&
      row !== null &&
      'name' in row &&
      typeof row.name === 'string',
  )
    ? ok(response)
    : unreadable('subnames')
