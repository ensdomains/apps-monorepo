import { describe, expect, it } from 'vitest'
import {
  holdPendingRecords,
  type PendingProfileRecords,
} from './pendingProfileRecords'

const NOW = 1_000
const pending = (
  overrides: Partial<PendingProfileRecords> = {},
): PendingProfileRecords => ({
  texts: [],
  coins: [],
  until: NOW + 1,
  ...overrides,
})

describe('holdPendingRecords', () => {
  it.each([
    {
      state: 'a read that has caught up ends the hold',
      read: { texts: [{ key: 'description', value: 'New' }], coins: [] },
      held: pending({ texts: [{ key: 'description', value: 'New' }] }),
      result: { texts: [{ key: 'description', value: 'New' }], coins: [] },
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
      state:
        'a value kept from the screen after a failed read does not end the hold',
      read: {
        texts: [{ key: 'com.instagram', value: 'ig' }],
        coins: [],
        unconfirmed: { texts: ['com.instagram'], coins: [] },
      },
      held: pending({ texts: [{ key: 'com.instagram', value: 'ig' }] }),
      result: {
        texts: [{ key: 'com.instagram', value: 'ig' }],
        coins: [],
        unconfirmed: { texts: ['com.instagram'], coins: [] },
        pending: pending({ texts: [{ key: 'com.instagram', value: 'ig' }] }),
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
    expect(holdPendingRecords(read, held, NOW)).toEqual(result)
  })
})
