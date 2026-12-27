import { BignameError } from '@ens-apps/indexer/bigname'
import { IndexerReadError } from '@ens-apps/indexer/reads'
import { zeroAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  canOmitSubnameCount,
  canRecoverFromIndexer,
  canRecoverRegistration,
  canRecoverSubnames,
  chainGrace,
  expirySource,
  isNativeRegistration,
  registrationStep,
} from './registrationDecisions'

const stale = new BignameError({ code: 'stale', message: 'behind' })
const missing = new BignameError({ code: 'not_found', message: 'missing' })

it.each([
  [stale, false, false, true],
  [new BignameError({ code: 'network', message: 'down' }), false, false, true],
  [stale, true, false, false],
  [stale, false, true, false],
  [missing, false, false, false],
] as const)(
  'checks omitted count for %o, inclusive %s, cancelled %s',
  (error, includeExpired, isAborted, expected) => {
    expect(canOmitSubnameCount({ error, includeExpired, isAborted })).toBe(
      expected,
    )
  },
)

it.each([
  [new IndexerReadError({ kind: 'stale', cause: stale }), false, true],
  [new IndexerReadError({ kind: 'stale', cause: stale }), true, false],
  [new IndexerReadError({ kind: 'unavailable', cause: stale }), false, true],
  [new IndexerReadError({ kind: 'rejected', cause: stale }), false, true],
  [missing, false, false],
  [stale, true, false],
] as const)(
  'checks indexer recovery for %o, cancelled %s',
  (error, isAborted, expected) => {
    expect(canRecoverFromIndexer({ error, isAborted })).toBe(expected)
  },
)

it.each([
  [{}, true],
  [{ types: ['registration'], kinds: ['LabelRegistered'] }, true],
  [{ error: missing }, false],
  [{ isAborted: true }, false],
  [{ cursor: 'next' }, false],
  [{ order: 'asc' }, false],
  [{ types: ['record'] }, false],
  [{ kinds: [] }, false],
] as const)('checks registration recovery for %o', (overrides, expected) => {
  expect(canRecoverRegistration({ error: stale, ...overrides })).toBe(expected)
})

it.each([
  [{}, true],
  [{ error: missing }, false],
  [{ isAborted: true }, false],
  [{ cursor: 'next' }, false],
  [{ mode: 'count' }, false],
  [{ protocolVersion: 'ENSv1' }, false],
  [{ includeExpired: true }, false],
] as const)('checks subname recovery for %o', (overrides, expected) => {
  expect(
    canRecoverSubnames({
      error: stale,
      mode: 'list',
      protocolVersion: 'ENSv2',
      ...overrides,
    }),
  ).toBe(expected)
})

it.each([
  ['0x123', 'alice', 1n, true],
  ['0x456', 'alice', 1n, false],
  ['0x123', 'other', 1n, false],
  ['0x123', 'alice', 2n, false],
] as const)(
  'checks registrar proof %s / %s / %s',
  (transactionHash, label, tokenId, expected) => {
    const grant = {
      transactionHash: '0x123',
      args: { label: 'alice', tokenId: 1n },
    } as const
    expect(
      isNativeRegistration(grant, [
        { transactionHash, args: { label, tokenId } },
      ]),
    ).toBe(expected)
  },
)

describe('chain expiry decisions', () => {
  const legacy = {
    owner: zeroAddress,
    registryAddress: zeroAddress,
    protocolVersion: 'ENSv1',
  } as const
  it('only adds grace to second-level .eth leases', () => {
    expect(chainGrace('alice.eth')).toBe(28n * 86400n)
    expect(chainGrace('child.alice.eth')).toBe(0n)
    expect(chainGrace('alice.xyz')).toBe(0n)
  })
  it('probes for an expired child before trusting the legacy owner', () => {
    expect(expirySource('child.alice.eth', legacy).kind).toBe('checkExpired')
    expect(expirySource('alice.eth', legacy).kind).toBe('legacy')
    expect(expirySource('alice.eth', null).kind).toBe('checkExpired')
    expect(expirySource('child.alice.xyz', null).kind).toBe('legacy')
  })
})

it.each([
  [9n, 'stop'],
  [10n, 'match'],
  [20n, 'match'],
  [21n, 'skip'],
] as const)('scans newest first at %s', (timestamp, expected) => {
  expect(registrationStep(timestamp, { from: 10, to: 20 })).toBe(expected)
})
