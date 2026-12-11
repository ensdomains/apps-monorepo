import { describe, expect, it } from 'vitest'
import {
  chooseRegistrationResolver,
  MAX_RESOLVER_NONCES,
  type RegistrationResolverChoice,
  type ResolverNonceFacts,
  ResolverNonceLimitError,
} from './registration.resolverNonce'

const NONE: ResolverNonceFacts = { deployed: false, hasRequiredRoles: false }
const WRITABLE: ResolverNonceFacts = { deployed: true, hasRequiredRoles: true }
const LOCKED: ResolverNonceFacts = { deployed: true, hasRequiredRoles: false }

const lockedUpTo = (count: number) =>
  Array.from({ length: count }, () => LOCKED)

describe('chooseRegistrationResolver', () => {
  it.each<[string, readonly ResolverNonceFacts[], RegistrationResolverChoice]>([
    ['nothing deployed yet', [NONE], { type: 'deploy', nonce: 0n }],
    ['no nonces read', [], { type: 'deploy', nonce: 0n }],
    ['nonce 0 still writable', [WRITABLE, NONE], { type: 'reuse', nonce: 0n }],
    ['nonce 0 lost its roles', [LOCKED, NONE], { type: 'deploy', nonce: 1n }],
    [
      'nonce 1 is current and writable',
      [LOCKED, WRITABLE, NONE],
      { type: 'reuse', nonce: 1n },
    ],
    [
      'nonce 1 lost its roles too',
      [LOCKED, LOCKED, NONE],
      { type: 'deploy', nonce: 2n },
    ],
    // Only the current resolver counts: an older one regaining its roles doesn't pull registrations back.
    [
      'an older resolver writable again',
      [WRITABLE, LOCKED, NONE],
      { type: 'deploy', nonce: 2n },
    ],
    [
      'the last nonce under the cap',
      [...lockedUpTo(MAX_RESOLVER_NONCES - 1), NONE],
      { type: 'deploy', nonce: BigInt(MAX_RESOLVER_NONCES - 1) },
    ],
  ])('%s', (_, nonces, choice) => {
    expect(chooseRegistrationResolver({ nonces })._unsafeUnwrap()).toEqual(
      choice,
    )
  })

  it('stops at the cap instead of deploying past it', () => {
    const error = chooseRegistrationResolver({
      nonces: lockedUpTo(MAX_RESOLVER_NONCES),
    })._unsafeUnwrapErr()

    expect(error).toBeInstanceOf(ResolverNonceLimitError)
  })
})
