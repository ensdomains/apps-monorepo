import type { BignameClient } from '@ens-apps/indexer/bigname'
import { bigname } from '@/lib/bigname'
import {
  validateDetail,
  validateHistory,
  validateInventory,
  validateSubnames,
} from './profileResponses'

// The client checks the envelope. A successful response can still contain a failed read.
export const profileIndexer: BignameClient = {
  ...bigname,
  name: (...args) => bigname.name(...args).andThen(validateDetail),
  nameRecords: (...args) =>
    bigname.nameRecords(...args).andThen(validateInventory('name')),
  resolverRecords: (...args) =>
    bigname.resolverRecords(...args).andThen(validateInventory('resolver')),
  nameHistory: (...args) =>
    bigname.nameHistory(...args).andThen(validateHistory),
  subnames: (...args) => bigname.subnames(...args).andThen(validateSubnames),
}
