import { assert, describe, expect, it } from 'vitest'
import { DEFAULT_EVM_COIN_TYPE } from '@/lib/coinType'
import {
  createNewRecord,
  type EditableRecord,
  type EditableTypes,
  getAddressRecordCoinType,
  getRecordId,
  hasDisallowedChanges,
  isRecordSlotTaken,
  mergeRecordsWithChanges,
  NO_EDITABLE_TYPES,
} from './editRecordUtils'

describe('getRecordId', () => {
  it('returns "contentHash" for contentHash records without _uid', () => {
    expect(getRecordId({ type: 'contentHash', value: 'ipfs://abc' })).toBe(
      'contentHash',
    )
  })

  it('returns "contentHash-{_uid}" for contentHash records with _uid', () => {
    expect(
      getRecordId({ type: 'contentHash', value: 'ipfs://abc', _uid: 'abc123' }),
    ).toBe('contentHash-abc123')
  })

  it('returns "abi" for abi records without _uid', () => {
    expect(getRecordId({ type: 'abi', value: '[{"type":"function"}]' })).toBe(
      'abi',
    )
  })

  it('returns "abi-{_uid}" for abi records with _uid', () => {
    expect(
      getRecordId({
        type: 'abi',
        value: '[{"type":"function"}]',
        _uid: 'xyz789',
      }),
    ).toBe('abi-xyz789')
  })

  it('returns "address-{id}" for address records without _uid', () => {
    expect(
      getRecordId({ type: 'address', key: 'ETH', value: '0x123', id: 60 }),
    ).toBe('address-60')
    expect(
      getRecordId({ type: 'address', key: 'BTC', value: 'bc1...', id: 0 }),
    ).toBe('address-0')
  })

  it('returns "address-{id}-{_uid}" for address records with _uid', () => {
    expect(
      getRecordId({
        type: 'address',
        key: 'ETH',
        value: '0x123',
        id: 60,
        _uid: 'def456',
      }),
    ).toBe('address-60-def456')
  })

  it('keys distinct coin types with the same display symbol apart (WEB-1447)', () => {
    // Both render as "Unknown Chain (84532)".
    const baseSepolia = {
      type: 'address',
      key: 'Unknown Chain (84532)',
      value: '0x123',
      id: 2147568180,
    } as const
    const oversizedAlias = {
      type: 'address',
      key: 'Unknown Chain (84532)',
      value: '0x123',
      id: 6442535476,
    } as const

    expect(getRecordId(baseSepolia)).toBe('address-2147568180')
    expect(getRecordId(oversizedAlias)).toBe('address-6442535476')
  })

  it('returns "text-{key}" for text records without _uid', () => {
    expect(getRecordId({ type: 'text', key: 'name', value: 'John' })).toBe(
      'text-name',
    )
    expect(
      getRecordId({ type: 'text', key: 'description', value: 'Hello' }),
    ).toBe('text-description')
  })

  it('returns "text-{key}-{_uid}" for text records with _uid', () => {
    expect(
      getRecordId({
        type: 'text',
        key: 'name',
        value: 'John',
        _uid: 'ghi012',
      }),
    ).toBe('text-name-ghi012')
  })
})

describe('mergeRecordsWithChanges', () => {
  const originalRecords = [
    { type: 'text' as const, key: 'name', value: 'John' },
    { type: 'text' as const, key: 'bio', value: 'Hello' },
    { type: 'address' as const, key: 'ETH', value: '0x123', id: 60 },
  ]

  it('returns original records unchanged when no changes', () => {
    const result = mergeRecordsWithChanges(
      originalRecords,
      [],
      new Map(),
      new Set(),
    )

    expect(result).toHaveLength(3)
    expect(result[0]).toEqual({ type: 'text', key: 'name', value: 'John' })
    expect(result[1]).toEqual({ type: 'text', key: 'bio', value: 'Hello' })
  })

  it('marks edited records with isEdited flag and updates value', () => {
    const editedValues = new Map([['text-name', 'Jane']])

    const result = mergeRecordsWithChanges(
      originalRecords,
      [],
      editedValues,
      new Set(),
    )

    expect(result[0]).toEqual({
      type: 'text',
      key: 'name',
      value: 'Jane',
      isEdited: true,
    })
    expect(result[1]).toEqual({ type: 'text', key: 'bio', value: 'Hello' })
  })

  it('marks deleted records with isDeleted flag', () => {
    const deletedIds = new Set(['text-bio'])

    const result = mergeRecordsWithChanges(
      originalRecords,
      [],
      new Map(),
      deletedIds,
    )

    expect(result[1]).toEqual({
      type: 'text',
      key: 'bio',
      value: 'Hello',
      isDeleted: true,
    })
  })

  it('adds new records with isNew flag', () => {
    const newRecords: EditableRecord[] = [
      { type: 'text', key: 'twitter', value: '@john' },
    ]

    const result = mergeRecordsWithChanges(
      originalRecords,
      newRecords,
      new Map(),
      new Set(),
    )

    expect(result).toHaveLength(4)
    expect(result[3]).toEqual({
      type: 'text',
      key: 'twitter',
      value: '@john',
      isNew: true,
    })
  })

  it('handles multiple changes at once', () => {
    const newRecords: EditableRecord[] = [
      { type: 'text', key: 'twitter', value: '@john' },
    ]
    const editedValues = new Map([['text-name', 'Jane']])
    const deletedIds = new Set(['text-bio'])

    const result = mergeRecordsWithChanges(
      originalRecords,
      newRecords,
      editedValues,
      deletedIds,
    )

    expect(result).toHaveLength(4)
    expect(result[0]).toMatchObject({ value: 'Jane', isEdited: true })
    expect(result[1]).toMatchObject({ isDeleted: true })
    expect(result[3]).toMatchObject({ key: 'twitter', isNew: true })
  })

  it('prioritizes deletion over edit', () => {
    const editedValues = new Map([['text-name', 'Jane']])
    const deletedIds = new Set(['text-name'])

    const result = mergeRecordsWithChanges(
      originalRecords,
      [],
      editedValues,
      deletedIds,
    )

    expect(result[0]).toMatchObject({ isDeleted: true })
    expect(result[0]).not.toHaveProperty('isEdited')
  })
})

describe('getAddressRecordCoinType', () => {
  it.each([
    ['', 'missing'],
    ['   ', 'missing'],
    ['UNKNOWN', 'unsupported'],
    ['constructor', 'unsupported'],
    ['__proto__', 'unsupported'],
  ] as const)('refuses coin %j as %s', (key, kind) => {
    const result = getAddressRecordCoinType(key)
    assert(result.isErr())
    expect(result.error.kind).toBe(kind)
  })
})

describe('createNewRecord', () => {
  it('creates a text record with unique _uid', () => {
    const recordResult = createNewRecord('text', 'name', 'John')
    assert(recordResult.isOk())
    const record = recordResult.value

    expect(record).toMatchObject({
      type: 'text',
      key: 'name',
      value: 'John',
    })
    expect(record._uid).toBeDefined()
    expect(typeof record._uid).toBe('string')
  })

  it('creates unique _uids for multiple records', () => {
    const record1Result = createNewRecord('text', 'name', 'John')
    assert(record1Result.isOk())
    const record1 = record1Result.value
    const record2Result = createNewRecord('text', 'name', 'Jane')
    assert(record2Result.isOk())
    const record2 = record2Result.value

    expect(record1._uid).not.toBe(record2._uid)
  })

  it('creates an ETH address record with coin type 60', () => {
    const recordResult = createNewRecord('address', 'ETH', '0x123')
    assert(recordResult.isOk())
    const record = recordResult.value

    expect(record).toMatchObject({
      type: 'address',
      key: 'ETH',
      value: '0x123',
      id: 60,
    })
    expect(record._uid).toBeDefined()
  })

  it('creates a BTC address record with coin type 0', () => {
    const recordResult = createNewRecord('address', 'btc', 'bc1...')
    assert(recordResult.isOk())
    const record = recordResult.value

    expect(record).toMatchObject({
      type: 'address',
      key: 'btc',
      value: 'bc1...',
      id: 0,
    })
    expect(record._uid).toBeDefined()
  })

  it('creates a SOL address record with correct coin type', () => {
    const recordResult = createNewRecord(
      'address',
      'sol',
      'So11111111111111111111111111111111111111112',
    )
    assert(recordResult.isOk())
    const record = recordResult.value

    expect(record).toMatchObject({
      type: 'address',
      key: 'sol',
      value: 'So11111111111111111111111111111111111111112',
      id: 501,
    })
    expect(record._uid).toBeDefined()
  })

  it('creates the ENSIP-19 default address record with coin type 0x80000000', () => {
    const recordResult = createNewRecord('address', 'DEFAULT', '0x123')
    assert(recordResult.isOk())
    const record = recordResult.value

    expect(record).toMatchObject({
      type: 'address',
      key: 'DEFAULT',
      value: '0x123',
      id: DEFAULT_EVM_COIN_TYPE,
    })
    expect(record._uid).toBeDefined()
  })

  it('refuses an unrecognized coin rather than creating an ETH record', () => {
    expect(
      createNewRecord(
        'address',
        'UNKNOWN',
        '0x1234567890123456789012345678901234567890',
      ).isErr(),
    ).toBe(true)
  })

  it('creates a contentHash record', () => {
    const recordResult = createNewRecord('contentHash', '', 'ipfs://abc')
    assert(recordResult.isOk())
    const record = recordResult.value

    expect(record).toMatchObject({
      type: 'contentHash',
      value: 'ipfs://abc',
    })
    expect(record._uid).toBeDefined()
  })

  it('creates ABI record without key', () => {
    const recordResult = createNewRecord('abi', '', '[{"type":"function"}]')
    assert(recordResult.isOk())
    const record = recordResult.value

    expect(record).toMatchObject({
      type: 'abi',
      value: '[{"type":"function"}]',
    })
    expect(record._uid).toBeDefined()
  })
})

describe('isRecordSlotTaken', () => {
  const rows: readonly EditableRecord[] = [
    { type: 'address', key: 'ETH', value: '0x1', id: 60 },
    {
      type: 'address',
      key: 'BTC',
      value: 'bc1',
      id: 0,
      _uid: 'a',
      isNew: true,
    },
    { type: 'text', key: 'avatar', value: 'ipfs://a' },
    { type: 'abi', value: '[]', _uid: 'b', isNew: true },
    { type: 'address', key: 'DOGE', value: 'D1', id: 3, isDeleted: true },
  ]

  it.each([
    { slot: { type: 'address', id: 60 }, isTaken: true },
    { slot: { type: 'address', id: 0 }, isTaken: true },
    // A deleted row frees its slot, so it can be added again.
    { slot: { type: 'address', id: 3 }, isTaken: false },
    { slot: { type: 'address', id: 2147483708 }, isTaken: false },
    { slot: { type: 'text', key: 'avatar' }, isTaken: true },
    { slot: { type: 'text', key: 'Avatar' }, isTaken: false },
    { slot: { type: 'abi' }, isTaken: true },
    { slot: { type: 'contentHash' }, isTaken: false },
  ] as const)('$slot is taken: $isTaken', ({ slot, isTaken }) => {
    expect(isRecordSlotTaken(rows, slot)).toBe(isTaken)
  })
})

describe('hasDisallowedChanges', () => {
  const textOnly: EditableTypes = { ...NO_EDITABLE_TYPES, text: 'all' }
  const address = { type: 'address' as const, key: 'ETH', value: '0x1', id: 60 }

  it('allows changes to types the wallet can still write', () => {
    expect(
      hasDisallowedChanges(
        [{ type: 'text', key: 'name', value: 'Jane', isEdited: true }],
        textOnly,
      ),
    ).toBe(false)
  })

  it('ignores untouched records of other types', () => {
    expect(hasDisallowedChanges([address], textOnly)).toBe(false)
  })

  it.each([{ isNew: true }, { isEdited: true }, { isDeleted: true }])(
    'flags a pending change of a type the wallet lost (%o)',
    (flag) => {
      expect(hasDisallowedChanges([{ ...address, ...flag }], textOnly)).toBe(
        true,
      )
    },
  )

  it('checks the key, not just the type, when a type is scoped', () => {
    const avatarOnly: EditableTypes = {
      ...NO_EDITABLE_TYPES,
      text: new Set(['avatar']),
    }
    const edit = (key: string) => [
      { type: 'text' as const, key, value: 'x', isEdited: true },
    ]

    expect(hasDisallowedChanges(edit('avatar'), avatarOnly)).toBe(false)
    expect(hasDisallowedChanges(edit('name'), avatarOnly)).toBe(true)
  })
})
