import { expect, it } from 'vitest'
import {
  validateDetail,
  validateHistory,
  validateInventory,
  validateSubnames,
} from './profileResponses'

it.each([
  ['ok', undefined],
  ['not_found', undefined],
  ['stale', 'stale'],
  ['mismatch', 'malformed_response'],
  ['failed', 'malformed_response'],
  ['unsupported', 'malformed_response'],
] as const)('classifies a %s name read', (read_status, expected) => {
  const result = validateDetail({ data: { read_status } })
  expect(result.isErr() ? result.error.code : undefined).toBe(expected)
})

it.each(['name', 'resolver'] as const)(
  'requires both key lists in the %s inventory',
  (source) => {
    const validate = validateInventory(source)
    expect(validate({ data: {} }).isErr()).toBe(true)
    expect(
      validate({
        data: { inventory: { known_keys: [], unsupported_keys: [null] } },
      }).isErr(),
    ).toBe(true)
    expect(
      validate({
        data: {
          inventory: { known_keys: ['text:custom'], unsupported_keys: [] },
        },
      }).isOk(),
    ).toBe(true)
  },
)

it('rejects a malformed resolver even with valid keys', () => {
  const inventory = { known_keys: [], unsupported_keys: [] }
  expect(
    validateInventory('name')({
      data: { inventory, resolver: { address: 'oops' } },
    }).isErr(),
  ).toBe(true)
})

it('rejects a non-string transaction hash before timeline grouping', () => {
  expect(
    validateHistory({
      data: [{ type: 'registration', timestamp: null, transaction_hash: 42 }],
    }).isErr(),
  ).toBe(true)
})

it('distinguishes undated events from unreadable history', () => {
  const row = { type: 'registration', timestamp: null }
  expect(validateHistory({ data: [row] }).isOk()).toBe(true)
  expect(
    validateHistory({ data: [row, { ...row, timestamp: 'garbage' }] }).isErr(),
  ).toBe(true)
  expect(validateHistory({ data: null }).isErr()).toBe(true)
})

it('accepts empty subname pages but rejects malformed rows', () => {
  expect(validateSubnames({ data: [] }).isOk()).toBe(true)
  expect(
    validateSubnames({ data: [{ name: 'child.eth' }, null] }).isErr(),
  ).toBe(true)
})
