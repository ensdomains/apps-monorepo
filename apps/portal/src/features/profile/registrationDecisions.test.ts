import { zeroAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  chainGrace,
  expirySource,
  isNativeRegistration,
  registrationStep,
} from './registrationDecisions'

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
