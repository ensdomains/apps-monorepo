import type { HistoryEvent } from '@ens-apps/indexer/reads'
import { ResultAsync } from 'neverthrow'
import type { Address } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const getNameHistory = vi.fn()
vi.mock('@/lib/indexer', () => ({
  indexer: {
    getNameHistory: (...args: unknown[]) =>
      ResultAsync.fromPromise(getNameHistory(...args), (e) => e),
  },
}))

const { dropUnassignedRecords, isAssignedRecord, toResolverTimeline } =
  await import('./assignedResolvers')

const V1_REGISTRY: Address = '0x00000000000c2e074ec69a0dfb2997ba6c7d2e1e'
const V2_REGISTRY: Address = '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4'
const PARENT_REGISTRY: Address = '0x1111111111111111111111111111111111111111'
const NAME_WRAPPER: Address = '0xd4416b13d2b3a9abae7acd5d6c2bbdbe25686401'
const V1_CONTROLLER: Address = '0x283af0b28c62c092c9727f1ee09c02ca627eb7f5'
const PUBLIC_RESOLVER: Address = '0x8fade66b79cc9f707ab26799354482eb93a5b7dd'
const OTHER_RESOLVER: Address = '0xe99638b40e4fff0129d56f03b55b6bbc4bbe49b5'
const FORGER: Address = '0xd04773f7dfecc572a12f492e37942bfb03eb624a'

const base = {
  id: 'a'.repeat(64),
  name: 'alice.eth',
  registrationId: null,
  timestamp: new Date(1_700_000_000_000),
  transactionHash: '0xabc',
  kind: null,
} as const

const pointedAt = (
  resolver: Address | null,
  block: number,
  logIndex = 0,
  registry: Address = V1_REGISTRY,
): HistoryEvent => ({
  ...base,
  type: 'resolver',
  blockNumber: block,
  logIndex,
  contractAddress: registry,
  data: {
    action: 'resolver_changed',
    ...(resolver && { resolver: { chain_id: 11155111, address: resolver } }),
  },
})

const fromState = (
  resolver: Address | null,
  block: number,
): HistoryEvent => ({
  ...pointedAt(resolver, block),
  logIndex: null,
  contractAddress: null,
})

const recordFrom = (
  resolver: Address,
  block: number | null,
  logIndex = 0,
  name = 'alice.eth',
): HistoryEvent => ({
  ...base,
  name,
  type: 'record',
  blockNumber: block,
  logIndex,
  contractAddress: resolver,
  data: {
    action: 'record_changed',
    key: 'addr:60',
    resolver: { chain_id: 11155111, address: resolver },
  },
})

const inV2 = (
  type: 'registration' | 'reservation',
  block: number,
): HistoryEvent => ({
  ...base,
  type,
  blockNumber: block,
  logIndex: 0,
  contractAddress: V2_REGISTRY,
  data: { token_id: '1' },
})

const reachableAgain = (block: number): HistoryEvent => ({
  ...base,
  type: 'registration',
  blockNumber: block,
  logIndex: 0,
  contractAddress: PARENT_REGISTRY,
  data: { token_id: '1', action_role: 'reachable' },
})

const isKept = (
  record: HistoryEvent,
  assignments: readonly HistoryEvent[],
) => isAssignedRecord(record, toResolverTimeline(assignments))

describe('isAssignedRecord', () => {
  const assigned = [pointedAt(PUBLIC_RESOLVER, 10)]

  it('drops a write from a contract the registry never pointed the name at', () => {
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 11), assigned)).toBe(true)
    expect(isKept(recordFrom(FORGER, 20), assigned)).toBe(false)
  })

  it('drops a write from before the resolver was assigned', () => {
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 9), assigned)).toBe(false)
  })

  it('orders by log index inside the assigning block', () => {
    const inBlock = [pointedAt(PUBLIC_RESOLVER, 10, 5)]
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 10, 6), inBlock)).toBe(true)
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 10, 4), inBlock)).toBe(false)
  })

  it('drops writes on a resolver the name has moved off', () => {
    const moved = [
      pointedAt(PUBLIC_RESOLVER, 10),
      pointedAt(OTHER_RESOLVER, 30),
    ]
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 20), moved)).toBe(true)
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 40), moved)).toBe(false)
    expect(isKept(recordFrom(OTHER_RESOLVER, 40), moved)).toBe(true)
  })

  it('drops writes after the resolver was unset', () => {
    const unset = [pointedAt(PUBLIC_RESOLVER, 10), pointedAt(null, 20)]
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 25), unset)).toBe(false)
  })

  it('drops ENSv1 pointers once the name is registered in ENSv2', () => {
    const migrated = [
      pointedAt(PUBLIC_RESOLVER, 10),
      inV2('registration', 30),
      pointedAt(OTHER_RESOLVER, 30, 1, V2_REGISTRY),
      pointedAt(FORGER, 50),
    ]
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 20), migrated)).toBe(true)
    expect(isKept(recordFrom(OTHER_RESOLVER, 40), migrated)).toBe(true)
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 40), migrated)).toBe(false)
    expect(isKept(recordFrom(FORGER, 60), migrated)).toBe(false)
  })

  it("drops a former holder's ENSv2 pointer once the name is registered again", () => {
    const reRegistered = [
      inV2('registration', 10),
      pointedAt(PUBLIC_RESOLVER, 10, 1, V2_REGISTRY),
      inV2('registration', 30),
    ]
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 20), reRegistered)).toBe(true)
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 40), reRegistered)).toBe(false)
  })

  it('keeps the pointer a subname had before its parent made it reachable again', () => {
    const relinked = [
      inV2('registration', 10),
      pointedAt(PUBLIC_RESOLVER, 10, 1, V2_REGISTRY),
      reachableAgain(20),
    ]
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 30), relinked)).toBe(true)
  })

  it('starts a name only ever made reachable in ENSv2 at its first grant', () => {
    const linked = [
      pointedAt(FORGER, 10, 0, V1_CONTROLLER),
      pointedAt(PUBLIC_RESOLVER, 15),
      reachableAgain(20),
    ]
    expect(isKept(recordFrom(FORGER, 30), linked)).toBe(false)
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 30), linked)).toBe(false)
  })

  it('keeps the resolver a reachable grant restates after ENSv1 clears its pointer', () => {
    const linked = [
      pointedAt(PUBLIC_RESOLVER, 10),
      reachableAgain(20),
      pointedAt(OTHER_RESOLVER, 20, 0, PARENT_REGISTRY),
      pointedAt(null, 30),
    ]
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 25), linked)).toBe(false)
    expect(isKept(recordFrom(OTHER_RESOLVER, 40), linked)).toBe(true)
  })

  it('ignores a pointer row with no contract on an ENSv1 name', () => {
    const cleared = [pointedAt(PUBLIC_RESOLVER, 10), fromState(null, 20)]
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 30), cleared)).toBe(true)
  })

  it('counts a pointer row with no contract that sets an ENSv1 name its resolver', () => {
    const restated = [fromState(PUBLIC_RESOLVER, 20)]
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 30), restated)).toBe(true)
  })

  it('keeps the order bigname serves for rows at the same position', () => {
    const released = [
      inV2('registration', 10),
      fromState(OTHER_RESOLVER, 20),
      fromState(null, 20),
    ]
    expect(isKept(recordFrom(OTHER_RESOLVER, 30), released)).toBe(false)
  })

  it('drops a former resolver that a wrapper or registrar row still echoes', () => {
    const repointed = [
      pointedAt(PUBLIC_RESOLVER, 10, 0, NAME_WRAPPER),
      pointedAt(PUBLIC_RESOLVER, 10, 1),
      pointedAt(OTHER_RESOLVER, 30),
    ]
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 40), repointed)).toBe(false)
    expect(isKept(recordFrom(OTHER_RESOLVER, 40), repointed)).toBe(true)
  })

  it('keeps the ENSv1 pointer of a name ENSv2 only reserves', () => {
    const reserved = [
      pointedAt(PUBLIC_RESOLVER, 10),
      inV2('reservation', 20),
      pointedAt(OTHER_RESOLVER, 20, 1, V2_REGISTRY),
    ]
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 30), reserved)).toBe(true)
  })

  it('takes a resolver from a registration that names one', () => {
    const registered: HistoryEvent = {
      ...base,
      type: 'registration',
      blockNumber: 10,
      logIndex: 0,
      contractAddress: V2_REGISTRY,
      data: {
        action: 'registration_granted',
        resolver: { chain_id: 11155111, address: PUBLIC_RESOLVER },
      },
    }
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 11), [registered])).toBe(true)
  })

  it('compares addresses case-insensitively', () => {
    const mixed = [
      pointedAt(
        PUBLIC_RESOLVER.toUpperCase().replace('0X', '0x') as Address,
        10,
      ),
    ]
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 11), mixed)).toBe(true)
  })

  it('drops every write on a name that never had a resolver', () => {
    expect(isKept(recordFrom(PUBLIC_RESOLVER, 11), [])).toBe(false)
  })

  it('drops a write it cannot place on chain', () => {
    expect(isKept(recordFrom(PUBLIC_RESOLVER, null), assigned)).toBe(false)
  })

  it('keeps every row that is not a record write', () => {
    expect(isKept(pointedAt(FORGER, 5), [])).toBe(true)
  })
})

describe('dropUnassignedRecords', () => {
  beforeEach(() => {
    getNameHistory.mockReset()
    getNameHistory.mockResolvedValue({
      items: [pointedAt(PUBLIC_RESOLVER, 10)],
      nextCursor: null,
      totalCount: null,
    })
  })

  it("hides a forged address and url from the name's history", async () => {
    const real = recordFrom(PUBLIC_RESOLVER, 11)
    const forged = recordFrom(FORGER, 20)
    const transfer: HistoryEvent = {
      ...pointedAt(null, 21),
      type: 'transfer',
      data: { action: 'token_transferred' },
    }

    const result = await dropUnassignedRecords([forged, transfer, real])

    expect(result._unsafeUnwrap()).toEqual([transfer, real])
    expect(getNameHistory).toHaveBeenCalledOnce()
    expect(getNameHistory).toHaveBeenCalledWith(
      {
        name: 'alice.eth',
        types: ['resolver', 'registration', 'reservation'],
        order: 'asc',
        pageSize: 200,
      },
      expect.anything(),
    )
  })

  it('reads one timeline per name with a record write', async () => {
    await dropUnassignedRecords([
      recordFrom(PUBLIC_RESOLVER, 11),
      recordFrom(PUBLIC_RESOLVER, 12),
      recordFrom(PUBLIC_RESOLVER, 13, 0, 'bob.eth'),
    ])

    expect(getNameHistory.mock.calls.map(([{ name }]) => name)).toEqual([
      'alice.eth',
      'bob.eth',
    ])
  })

  it('reads nothing for a page with no record writes', async () => {
    const rows = [pointedAt(PUBLIC_RESOLVER, 10)]

    expect((await dropUnassignedRecords(rows))._unsafeUnwrap()).toEqual(rows)
    expect(getNameHistory).not.toHaveBeenCalled()
  })

  it('fails when the timeline cannot be read', async () => {
    getNameHistory.mockRejectedValue(new Error('down'))

    const result = await dropUnassignedRecords([
      recordFrom(PUBLIC_RESOLVER, 11),
    ])

    expect(result.isErr()).toBe(true)
  })

  it('fails when the name is not indexed, rather than dropping its writes', async () => {
    getNameHistory.mockResolvedValue(null)

    const result = await dropUnassignedRecords([
      recordFrom(PUBLIC_RESOLVER, 11),
    ])

    expect(result._unsafeUnwrapErr().kind).toBe('unavailable')
  })
})
