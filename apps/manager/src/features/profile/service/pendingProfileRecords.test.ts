import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  holdPendingRecords,
  mergePendingWrites,
  type PendingProfileRecords,
} from './pendingProfileRecords'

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
    { state: 'another resolver', resolverAddress: OTHER_RESOLVER },
    { state: 'no resolver', resolverAddress: undefined },
  ])('drops the hold for a read from $state', ({ resolverAddress }) => {
    const read = { texts: [], coins: [], resolverAddress }

    expect(
      holdPendingRecords(
        read,
        pending({ coins: [{ coinType: 60, value: CHECKSUMMED }] }),
        NOW,
      ),
    ).toEqual(read)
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
})
