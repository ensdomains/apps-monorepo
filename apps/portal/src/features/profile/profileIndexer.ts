import {
  type BignameClient,
  BignameError,
  type RecordInventory,
  toUnixSeconds,
} from '@ens-apps/indexer/bigname'
import { err, ok } from 'neverthrow'
import { bigname } from '@/lib/bigname'

const unreadable = (resource: string) =>
  err(
    new BignameError({
      code: 'malformed_response',
      message: `Unusable ${resource} response`,
    }),
  )

const hasInventory = (inventory: RecordInventory | undefined) =>
  Array.isArray(inventory?.known_keys) &&
  Array.isArray(inventory?.unsupported_keys) &&
  [...inventory.known_keys, ...inventory.unsupported_keys].every(
    (key) => typeof key === 'string',
  )

// The client checks the envelope. A successful response can still contain a failed read.
export const profileIndexer: BignameClient = {
  ...bigname,
  name: (...args) =>
    bigname.name(...args).andThen((response) => {
      const status = response.data?.read_status
      if (status === 'ok' || status === 'not_found') return ok(response)
      if (status === 'stale')
        return err(
          new BignameError({ code: 'stale', message: 'Stale name detail' }),
        )
      return unreadable('name detail')
    }),
  nameRecords: (...args) =>
    bigname
      .nameRecords(...args)
      .andThen((response) =>
        hasInventory(response.data?.inventory)
          ? ok(response)
          : unreadable('name inventory'),
      ),
  resolverRecords: (...args) =>
    bigname
      .resolverRecords(...args)
      .andThen((response) =>
        hasInventory(response.data?.inventory)
          ? ok(response)
          : unreadable('resolver inventory'),
      ),
  nameHistory: (...args) =>
    bigname
      .nameHistory(...args)
      .andThen((response) =>
        Array.isArray(response.data) &&
        response.data.every(
          (row) =>
            typeof row?.type === 'string' &&
            (row.timestamp === null ||
              (typeof row.timestamp === 'string' &&
                toUnixSeconds(row.timestamp) !== null)),
        )
          ? ok(response)
          : unreadable('name history'),
      ),
  subnames: (...args) =>
    bigname
      .subnames(...args)
      .andThen((response) =>
        Array.isArray(response.data) &&
        response.data.every((row) => typeof row?.name === 'string')
          ? ok(response)
          : unreadable('subnames'),
      ),
}
