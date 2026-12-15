import type { QueryClient } from '@tanstack/react-query'
import type { Address } from 'viem'
import { recordsAfterWrite } from './pendingProfileRecords'
import {
  type ProfileRecordsResult,
  profileRecordsQuery,
} from './profileRecords'
import { getRecordWrites } from './profileRecordTransactions'

type RecordValues = Parameters<typeof getRecordWrites>[0]

/** Every confirmed record write goes through here, so no earlier save's hold can put an older value back over it. */
export const holdConfirmedRecordWrite = async ({
  queryClient,
  name,
  before,
  after,
  resolverAddress,
  snapshot,
}: {
  readonly queryClient: QueryClient
  readonly name: string
  readonly before: RecordValues
  readonly after: RecordValues
  readonly resolverAddress: Address
  /** The editor's view of the saved records, used when no read from this resolver is cached. */
  readonly snapshot?: ProfileRecordsResult
}): Promise<void> => {
  const { queryKey } = profileRecordsQuery(name)
  // A read started before the write must not land after it and undo it.
  await queryClient.cancelQueries({ queryKey })
  const now = Date.now()
  queryClient.setQueryData(queryKey, (previous) =>
    recordsAfterWrite<ProfileRecordsResult>({
      previous,
      snapshot,
      writes: getRecordWrites(before, after),
      resolverAddress,
      now,
    }),
  )
}
