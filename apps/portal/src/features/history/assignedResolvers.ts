import {
  type HistoryEvent,
  type IndexerReadError,
  readAllItems,
} from '@ens-apps/indexer/reads'
import { okAsync, ResultAsync } from 'neverthrow'
import { indexer } from '@/lib/indexer'
import { normalizeOrLower } from '@/utils/ens/normalizeOrLower'
import { addressesOf } from './historyTokenId'
import { requireIndexed } from './requireIndexed'

type HistoryRow = HistoryEvent

/** The indexer's largest history page. */
const MAX_PAGE_SIZE = 200

/** The ENSv1 contracts that write or echo a name's resolver pointer. */
const ENS_V1_SOURCES: ReadonlySet<string> = new Set([
  ...addressesOf('ensLegacyRegistry'),
  ...addressesOf('ensBaseRegistrarImplementation'),
  ...addressesOf('ensNameWrapper'),
])

/** A row's place on chain; a state-derived row with no log sorts first in its block. */
type Position = readonly [block: number, logIndex: number]

type Assignment = Readonly<{
  position: Position
  /** The contract that made the change, or `state`. */
  source: string
  /** Null when the pointer was cleared. */
  resolver: string | null
}>

/** An ENSv2 grant of the name; a `reachable` one keeps the holder it had. */
type Registration = Readonly<{ position: Position; isReachable: boolean }>

/** A name's pointer changes and ENSv2 registrations, oldest first. */
export type ResolverTimeline = Readonly<{
  assignments: readonly Assignment[]
  registrations: readonly Registration[]
  /** Contracts that registered or reserved the name in ENSv2. */
  v2Registries: ReadonlySet<string>
}>

const positionOf = (row: HistoryRow): Position | null =>
  row.blockNumber === null ? null : [row.blockNumber, row.logIndex ?? -1]

const isAtOrBefore = (a: Position, b: Position) =>
  a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1])

const byPosition = (
  a: Readonly<{ position: Position }>,
  b: Readonly<{ position: Position }>,
) => a.position[0] - b.position[0] || a.position[1] - b.position[1]

const sourceOf = (row: HistoryRow) =>
  row.contractAddress?.toLowerCase() ?? 'state'

/** ENSv2 registration rows carry a token id; ENSv1 ones don't. */
const isV2Registration = (row: HistoryRow) =>
  row.type === 'registration' && row.data?.token_id !== undefined

const toAssignment = (row: HistoryRow): Assignment | null => {
  const position = positionOf(row)
  if (!position) return null
  const source = sourceOf(row)
  if (row.type === 'resolver' && row.data?.action === 'resolver_changed')
    return {
      position,
      source,
      resolver: row.data.resolver?.address.toLowerCase() ?? null,
    }
  if (row.type === 'registration' && row.data?.resolver)
    return {
      position,
      source,
      resolver: row.data.resolver.address.toLowerCase(),
    }
  return null
}

const toV2Registration = (row: HistoryRow): Registration | null => {
  const position = positionOf(row)
  if (!position || row.type !== 'registration' || !isV2Registration(row))
    return null
  return { position, isReachable: row.data?.action_role === 'reachable' }
}

export const toResolverTimeline = (
  rows: readonly HistoryRow[],
): ResolverTimeline => ({
  assignments: rows
    .flatMap((row) => toAssignment(row) ?? [])
    .toSorted(byPosition),
  registrations: rows
    .flatMap((row) => toV2Registration(row) ?? [])
    .toSorted(byPosition),
  v2Registries: new Set(
    rows
      .filter((row) => row.type === 'reservation' || isV2Registration(row))
      .map(sourceOf),
  ),
})

/** In ENSv2, non-ENSv1 changes since the last registration or first grant; else ENSv1 contracts'. */
const governsAt = (timeline: ResolverTimeline, position: Position) => {
  const granted = timeline.registrations.filter((r) =>
    isAtOrBefore(r.position, position),
  )
  const start = granted.findLast((r) => !r.isReachable) ?? granted[0]
  return start
    ? (assignment: Assignment) =>
        !ENS_V1_SOURCES.has(assignment.source) &&
        isAtOrBefore(start.position, assignment.position)
    : (assignment: Assignment) =>
        (assignment.source !== 'state' || assignment.resolver !== null) &&
        !timeline.v2Registries.has(assignment.source)
}

/**
 * Whether a record write landed on the resolver the name pointed at when it
 * was written. Any contract can emit a record event for any node, and the
 * indexer attributes it to the name, so a write is kept only from that resolver. A
 * row it cannot place is dropped.
 */
export const isAssignedRecord = (
  row: HistoryRow,
  timeline: ResolverTimeline,
): boolean => {
  if (row.type !== 'record') return true
  const position = positionOf(row)
  const resolver = (
    row.data?.resolver?.address ?? row.contractAddress
  )?.toLowerCase()
  if (!position || !resolver) return false
  const governs = governsAt(timeline, position)
  const current = timeline.assignments.findLast(
    (assignment) =>
      governs(assignment) && isAtOrBefore(assignment.position, position),
  )
  return current?.resolver === resolver
}

/** Every resolver pointer change and registration of one name, oldest first. */
const readResolverTimeline = (name: string, signal?: AbortSignal) =>
  readAllItems(
    (cursor, pageSignal) =>
      indexer
        .getNameHistory(
          {
            name: normalizeOrLower(name),
            types: ['resolver', 'registration', 'reservation'],
            order: 'asc',
            pageSize: MAX_PAGE_SIZE,
            ...(cursor && { cursor }),
          },
          { signal: pageSignal },
        )
        .andThen(requireIndexed(name)),
    { signal },
  ).map(toResolverTimeline)

/**
 * Drops record writes from contracts that were not the name's resolver. A row
 * with no name stays: it is shown as what its contract emitted, for no name.
 */
export const dropUnassignedRecords = <Row extends HistoryRow>(
  rows: readonly Row[],
  signal?: AbortSignal,
): ResultAsync<Row[], IndexerReadError> => {
  const names = [
    ...new Set(
      rows.flatMap((row) =>
        row.type === 'record' && row.name ? row.name : [],
      ),
    ),
  ]
  if (names.length === 0) return okAsync([...rows])
  return ResultAsync.combine(
    names.map((name) =>
      readResolverTimeline(name, signal).map(
        (timeline) => [name, timeline] as const,
      ),
    ),
  ).map((entries) => {
    const timelines = new Map(entries)
    return rows.filter((row) => {
      if (row.type !== 'record' || !row.name) return true
      const timeline = timelines.get(row.name)
      return timeline ? isAssignedRecord(row, timeline) : false
    })
  })
}
