import { getAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  otherResolverOptions,
  pastedResolverAddress,
  resolveResolverChoice,
  toPastedResolverCheck,
} from './resolverChoice'

const DEFAULT = getAddress('0x00000000000000000000000000000000000000aa')
const OTHER = getAddress('0x00000000000000000000000000000000000000bb')

const resolve = (
  draft: Parameters<typeof resolveResolverChoice>[0]['draft'],
  pastedCheck: Parameters<
    typeof resolveResolverChoice
  >[0]['pastedCheck'] = 'pending',
) => resolveResolverChoice({ draft, defaultResolver: DEFAULT, pastedCheck })

describe('resolveResolverChoice', () => {
  it('uses the default unless another resolver is picked', () => {
    expect(resolve({ kind: 'default' })).toEqual({
      kind: 'ready',
      selection: { kind: 'resolver', address: DEFAULT },
    })
  })

  it('uses a picked resolver of the wallet', () => {
    expect(resolve({ kind: 'existing', address: OTHER })).toEqual({
      kind: 'ready',
      selection: { kind: 'resolver', address: OTHER },
    })
  })

  it('asks for a new resolver when creation is chosen', () => {
    expect(resolve({ kind: 'create' })).toEqual({
      kind: 'ready',
      selection: { kind: 'create' },
    })
  })

  it('accepts a pasted address only once the wallet is known to write records on it', () => {
    expect(
      resolve({ kind: 'paste', input: ` ${OTHER.toLowerCase()} ` }, 'writable'),
    ).toEqual({
      kind: 'ready',
      selection: { kind: 'resolver', address: OTHER },
    })
  })

  it.each([
    ['not an address', 'nonsense', 'writable', 'invalid-address'],
    ['still being checked', OTHER, 'pending', 'checking'],
    ['not writable by the wallet', OTHER, 'not-writable', 'not-writable'],
    ['unreadable', OTHER, 'unavailable', 'check-failed'],
  ] as const)(
    'blocks a pasted address that is %s',
    (_, input, check, problem) => {
      expect(resolve({ kind: 'paste', input }, check)).toEqual({
        kind: 'blocked',
        problem,
      })
    },
  )
})

describe('pastedResolverAddress', () => {
  it('reads an address in any letter case and trims spaces', () => {
    expect(pastedResolverAddress(`  ${OTHER.toLowerCase()}`)).toBe(OTHER)
  })

  it('rejects text that is not an address', () => {
    expect(pastedResolverAddress('0x123')).toBeNull()
  })
})

describe('otherResolverOptions', () => {
  const WALLET = getAddress('0x00000000000000000000000000000000000000cc')

  it('leaves the default out, since it has its own option', () => {
    expect(
      otherResolverOptions(
        [DEFAULT.toLowerCase() as typeof DEFAULT, OTHER],
        DEFAULT,
        DEFAULT,
      ),
    ).toEqual([OTHER])
  })

  it("offers the wallet's own resolver once when a saved default replaced it", () => {
    expect(otherResolverOptions([OTHER, WALLET], DEFAULT, WALLET)).toEqual([
      WALLET,
      OTHER,
    ])
  })
})

describe('toPastedResolverCheck', () => {
  it.each([
    [{ isSuccess: true, isError: false, data: true }, 'writable'],
    [{ isSuccess: true, isError: false, data: false }, 'not-writable'],
    [{ isSuccess: false, isError: true, data: undefined }, 'unavailable'],
    [{ isSuccess: false, isError: false, data: undefined }, 'pending'],
  ] as const)('reads %o as %s', (query, check) => {
    expect(toPastedResolverCheck(query)).toBe(check)
  })
})
