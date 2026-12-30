import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  holdPendingRecords,
  mergePendingWrites,
  type PendingProfileRecords,
  recordsAfterWrite,
} from './pendingProfileRecords'
import type { ProfileRecordsResult } from './profileRecords'

const NOW = 1_000
const RESOLVER: Address = '0x2222222222222222222222222222222222222222'
const OTHER_RESOLVER: Address = '0x3333333333333333333333333333333333333333'
// The EIP-55 test vector.
const CHECKSUMMED = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
const pending = (
  overrides: Partial<PendingProfileRecords> = {},
): PendingProfileRecords => ({
  texts: [],
  coins: [],
  until: NOW + 1,
  resolverAddress: RESOLVER,
  ...overrides,
})

describe('holdPendingRecords', () => {
  it.each([
    {
      state: 'a read that has caught up is used as is and the hold stays',
      read: { texts: [{ key: 'description', value: 'New' }], coins: [] },
      held: pending({ texts: [{ key: 'description', value: 'New' }] }),
      result: {
        texts: [{ key: 'description', value: 'New' }],
        coins: [],
        pending: pending({ texts: [{ key: 'description', value: 'New' }] }),
      },
    },
    {
      state: 'a stale old value gives way to the written one',
      read: { texts: [{ key: 'description', value: 'Old' }], coins: [] },
      held: pending({ texts: [{ key: 'description', value: 'New' }] }),
      result: {
        texts: [{ key: 'description', value: 'New' }],
        coins: [],
        pending: pending({ texts: [{ key: 'description', value: 'New' }] }),
      },
    },
    {
      state: 'a cleared record stays cleared while a stale read still has it',
      read: {
        texts: [
          { key: 'com.twitter', value: 'old' },
          { key: 'url', value: 'https://a.com' },
        ],
        coins: [],
      },
      held: pending({ texts: [{ key: 'com.twitter', value: null }] }),
      result: {
        texts: [{ key: 'url', value: 'https://a.com' }],
        coins: [],
        pending: pending({ texts: [{ key: 'com.twitter', value: null }] }),
      },
    },
    {
      state: 'a written address a stale read misses is put back',
      read: { texts: [], coins: [{ coinType: 60, value: '0x1' }] },
      held: pending({ coins: [{ coinType: 0, value: 'bc1q' }] }),
      result: {
        texts: [],
        coins: [
          { coinType: 60, value: '0x1' },
          { coinType: 0, value: 'bc1q' },
        ],
        pending: pending({ coins: [{ coinType: 0, value: 'bc1q' }] }),
      },
    },
  ])('$state', ({ read, held, result }) => {
    expect(
      holdPendingRecords({ ...read, resolverAddress: RESOLVER }, held, NOW),
    ).toEqual({ ...result, resolverAddress: RESOLVER })
  })

  it('keeps a write through a stale read that follows a caught-up one', () => {
    const written = { key: 'com.instagram', value: 'ig' }
    const caughtUp = holdPendingRecords(
      { texts: [written], coins: [], resolverAddress: RESOLVER },
      pending({ texts: [written] }),
      NOW,
    )

    const afterStale = holdPendingRecords(
      { texts: [], coins: [], resolverAddress: RESOLVER },
      caughtUp.pending,
      NOW,
    )

    expect(afterStale.texts).toEqual([written])
  })

  it.each([
    {
      state: 'matches the checksummed chain value',
      read: [{ coinType: 60, value: CHECKSUMMED }],
    },
    { state: 'is put back checksummed when a stale read misses it', read: [] },
  ])('an address written in lowercase $state', ({ read }) => {
    const result = holdPendingRecords(
      { texts: [], coins: read, resolverAddress: RESOLVER },
      pending({ coins: [{ coinType: 60, value: CHECKSUMMED.toLowerCase() }] }),
      NOW,
    )

    expect(result.coins).toEqual([{ coinType: 60, value: CHECKSUMMED }])
  })

  it.each([
    {
      state: 'a stale old content hash gives way to the written one',
      read: { contentHash: 'ipfs://old' },
      held: { contentHash: 'ipfs://new' },
      result: { contentHash: 'ipfs://new' },
    },
    {
      state: 'a cleared ABI stays cleared while a stale read still has it',
      read: { abi: '[]' },
      held: { abi: null },
      result: { abi: undefined },
    },
    {
      state: 'a content hash the save did not write is left to the read',
      read: { contentHash: 'ipfs://read' },
      held: {},
      result: { contentHash: 'ipfs://read' },
    },
  ])('$state', ({ read, held, result }) => {
    const output = holdPendingRecords(
      { texts: [], coins: [], resolverAddress: RESOLVER, ...read },
      pending(held),
      NOW,
    )

    expect({ contentHash: output.contentHash, abi: output.abi }).toEqual({
      contentHash: undefined,
      abi: undefined,
      ...result,
    })
  })

  it('drops the hold for a read from another resolver', () => {
    const read = { texts: [], coins: [], resolverAddress: OTHER_RESOLVER }

    expect(
      holdPendingRecords(
        read,
        pending({ coins: [{ coinType: 60, value: CHECKSUMMED }] }),
        NOW,
      ),
    ).toEqual(read)
  })

  it('keeps the hold for a read that reports no resolver, as a lagging node can', () => {
    const result = holdPendingRecords(
      { texts: [], coins: [], resolverAddress: undefined },
      pending({ coins: [{ coinType: 60, value: CHECKSUMMED }] }),
      NOW,
    )

    expect(result.coins).toEqual([{ coinType: 60, value: CHECKSUMMED }])
  })
})

describe('mergePendingWrites', () => {
  const earlier = pending({
    texts: [
      { key: 'com.instagram', value: 'first_ig' },
      { key: 'description', value: 'first bio' },
    ],
  })
  const writes = {
    texts: [{ key: 'description', value: 'second bio' }],
    coins: [{ coinType: 60, value: CHECKSUMMED }],
  }
  const run = (
    previous: PendingProfileRecords | undefined,
    resolverAddress: Address = RESOLVER,
  ) =>
    mergePendingWrites({
      previous,
      writes,
      resolverAddress,
      now: NOW,
      until: NOW + 60_000,
    })

  it.each([
    {
      state:
        'keeps the earlier save’s writes, the newer save winning a shared key',
      previous: earlier,
      resolverAddress: RESOLVER,
      texts: [
        { key: 'com.instagram', value: 'first_ig' },
        { key: 'description', value: 'second bio' },
      ],
    },
    {
      state: 'drops an earlier hold that has ended',
      previous: { ...earlier, until: NOW },
      resolverAddress: RESOLVER,
      texts: writes.texts,
    },
    {
      state: 'drops an earlier hold on another resolver',
      previous: earlier,
      resolverAddress: OTHER_RESOLVER,
      texts: writes.texts,
    },
  ])('$state', ({ previous, resolverAddress, texts }) => {
    expect(run(previous, resolverAddress)).toEqual({
      texts,
      coins: writes.coins,
      until: NOW + 60_000,
      resolverAddress,
    })
  })

  it('keeps the earlier save’s content hash when the newer save does not write one', () => {
    expect(
      mergePendingWrites({
        previous: pending({ contentHash: 'ipfs://first' }),
        writes: { texts: [], coins: [], abi: null },
        resolverAddress: RESOLVER,
        now: NOW,
        until: NOW + 60_000,
      }),
    ).toEqual({
      texts: [],
      coins: [],
      contentHash: 'ipfs://first',
      abi: null,
      until: NOW + 60_000,
      resolverAddress: RESOLVER,
    })
  })
})

describe('recordsAfterWrite', () => {
  const AGENT_KEY = 'agent-registration[0x01][1]'
  const OTHER_ADDRESS = '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359'
  const writes = {
    texts: [
      { key: 'com.instagram', value: 'new_ig' },
      { key: 'description', value: null },
    ],
    coins: [{ coinType: 60, value: CHECKSUMMED.toLowerCase() }],
  }
  const held = { ...writes, until: NOW + 60_000, resolverAddress: RESOLVER }
  const snapshot = {
    texts: [{ key: 'com.instagram', value: 'new_ig' }],
    coins: [{ coinType: 60, value: CHECKSUMMED.toLowerCase() }],
    resolverAddress: undefined,
  }
  const fromSnapshot = {
    texts: [{ key: 'com.instagram', value: 'new_ig' }],
    coins: [{ coinType: 60, value: CHECKSUMMED }],
    resolverAddress: RESOLVER,
    pending: held,
  }
  const cachedRead = (resolverAddress: Address): ProfileRecordsResult => ({
    texts: [
      { key: AGENT_KEY, value: '1' },
      { key: 'com.instagram', value: 'old_ig' },
      { key: 'description', value: 'old bio' },
    ],
    coins: [],
    contentHash: 'ipfs://kept',
    resolverAddress,
  })
  const run = (
    previous: ProfileRecordsResult | undefined,
    overrides: { readonly hasSnapshot?: boolean } = {},
  ) =>
    recordsAfterWrite<ProfileRecordsResult>({
      previous,
      snapshot: overrides.hasSnapshot === false ? undefined : snapshot,
      writes,
      resolverAddress: RESOLVER,
      now: NOW,
    })

  it.each([
    {
      state:
        'applies the writes to the cached read, keeping what the save did not touch',
      previous: cachedRead(RESOLVER),
      result: {
        texts: [
          { key: AGENT_KEY, value: '1' },
          { key: 'com.instagram', value: 'new_ig' },
        ],
        coins: [{ coinType: 60, value: CHECKSUMMED }],
        contentHash: 'ipfs://kept',
        resolverAddress: RESOLVER,
        pending: held,
      },
    },
    {
      state: 'uses the editor snapshot when nothing is cached',
      previous: undefined,
      result: fromSnapshot,
    },
    {
      state:
        'uses the editor snapshot when the cached read is from another resolver',
      previous: cachedRead(OTHER_RESOLVER),
      result: fromSnapshot,
    },
  ])('$state', ({ previous, result }) => {
    expect(run(previous)).toEqual(result)
  })

  it('replaces an address an earlier save still holds with the one written now', () => {
    const earlier = pending({
      coins: [{ coinType: 60, value: OTHER_ADDRESS }],
      texts: [{ key: 'url', value: 'https://held.example' }],
    })
    const result = run({
      texts: [{ key: 'url', value: 'https://held.example' }],
      coins: [{ coinType: 60, value: OTHER_ADDRESS }],
      resolverAddress: RESOLVER,
      pending: earlier,
    })

    expect(result?.coins).toEqual([{ coinType: 60, value: CHECKSUMMED }])
    expect(result?.pending?.coins).toEqual(writes.coins)
    expect(result?.pending?.texts).toEqual([...earlier.texts, ...writes.texts])
  })

  it.each([
    { state: 'nothing cached', previous: undefined },
    {
      state: 'a read from another resolver',
      previous: cachedRead(OTHER_RESOLVER),
    },
  ])(
    'leaves the cache alone without a snapshot and with $state',
    ({ previous }) => {
      expect(run(previous, { hasSnapshot: false })).toBe(previous)
    },
  )
})
