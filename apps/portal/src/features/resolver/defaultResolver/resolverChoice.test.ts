import { getAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  checkResolverAddress,
  codeReadFromQuery,
  otherResolverOptions,
  pastedResolverAddress,
  resolveResolverChoice,
  resolverUnderCheck,
  writeReadFromQuery,
} from './resolverChoice'

const DEFAULT = getAddress('0x00000000000000000000000000000000000000aa')
const OTHER = getAddress('0x00000000000000000000000000000000000000bb')

const resolve = (
  draft: Parameters<typeof resolveResolverChoice>[0]['draft'],
  writeCheck: Parameters<
    typeof resolveResolverChoice
  >[0]['writeCheck'] = 'pending',
) => resolveResolverChoice({ draft, defaultResolver: DEFAULT, writeCheck })

describe('resolveResolverChoice', () => {
  it('uses the default once the wallet can write records on it', () => {
    expect(resolve({ kind: 'default' }, 'writable')).toEqual({
      kind: 'ready',
      selection: { kind: 'resolver', address: DEFAULT },
    })
  })

  it('uses a listed resolver once the wallet can write records on it', () => {
    expect(resolve({ kind: 'existing', address: OTHER }, 'writable')).toEqual({
      kind: 'ready',
      selection: { kind: 'resolver', address: OTHER },
    })
  })

  it.each([
    ['default', 'pending', 'checking'],
    ['default', 'not-writable', 'not-writable'],
    ['default', 'unavailable', 'check-failed'],
    ['listed', 'pending', 'checking'],
    ['listed', 'not-writable', 'not-writable'],
    ['listed', 'unavailable', 'check-failed'],
  ] as const)(
    'blocks a %s resolver while its write check is %s',
    (which, check, problem) => {
      const draft =
        which === 'default'
          ? ({ kind: 'default' } as const)
          : ({ kind: 'existing', address: OTHER } as const)
      expect(resolve(draft, check)).toEqual({ kind: 'blocked', problem })
    },
  )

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

describe('resolverUnderCheck', () => {
  it.each([
    [{ kind: 'default' }, DEFAULT],
    [{ kind: 'existing', address: OTHER }, OTHER],
    [{ kind: 'create' }, null],
    [{ kind: 'paste', input: OTHER }, OTHER],
    [{ kind: 'paste', input: 'nope' }, null],
  ] as const)('reads %o as %s', (draft, address) => {
    expect(resolverUnderCheck(draft, DEFAULT)).toBe(address)
  })

  it('has nothing to check for the default before one exists', () => {
    expect(resolverUnderCheck({ kind: 'default' }, null)).toBeNull()
  })
})

const WALLET_RESOLVER = getAddress('0x00000000000000000000000000000000000000cc')

describe('checkResolverAddress', () => {
  it.each([
    [
      'another address with no contract',
      OTHER,
      null,
      'absent',
      'yes',
      'not-writable',
    ],
    [
      'the wallet resolver before it is deployed',
      WALLET_RESOLVER,
      WALLET_RESOLVER,
      'absent',
      'pending',
      'writable',
    ],
    [
      'the wallet resolver after its roles are gone',
      WALLET_RESOLVER,
      WALLET_RESOLVER,
      'present',
      'no',
      'not-writable',
    ],
    [
      'a contract the wallet can write',
      OTHER,
      WALLET_RESOLVER,
      'present',
      'yes',
      'writable',
    ],
    [
      'a contract the wallet cannot write',
      OTHER,
      WALLET_RESOLVER,
      'present',
      'no',
      'not-writable',
    ],
    [
      'a contract still being checked',
      OTHER,
      WALLET_RESOLVER,
      'present',
      'pending',
      'pending',
    ],
    [
      'a contract whose write read failed',
      OTHER,
      WALLET_RESOLVER,
      'present',
      'failed',
      'unavailable',
    ],
    [
      'an address whose code read is pending',
      OTHER,
      WALLET_RESOLVER,
      'pending',
      'yes',
      'pending',
    ],
    [
      'an address whose code read failed',
      OTHER,
      WALLET_RESOLVER,
      'failed',
      'yes',
      'unavailable',
    ],
  ] as const)('%s', (_, address, walletResolver, code, write, expected) => {
    expect(checkResolverAddress({ address, walletResolver, code, write })).toBe(
      expected,
    )
  })
})

describe('codeReadFromQuery', () => {
  it.each([
    [
      { isSuccess: true, isError: false, isFetching: false, data: true },
      'present',
    ],
    [
      { isSuccess: true, isError: false, isFetching: false, data: false },
      'absent',
    ],
    [
      { isSuccess: false, isError: true, isFetching: false, data: undefined },
      'failed',
    ],
    [
      { isSuccess: false, isError: false, isFetching: true, data: undefined },
      'pending',
    ],
    // A cached answer being re-read is not trusted until the fresh one lands.
    [
      { isSuccess: true, isError: false, isFetching: true, data: true },
      'pending',
    ],
    [
      { isSuccess: true, isError: false, isFetching: true, data: false },
      'pending',
    ],
  ] as const)('reads %o as %s', (query, read) => {
    expect(codeReadFromQuery(query)).toBe(read)
  })
})

describe('writeReadFromQuery', () => {
  it.each([
    [{ isSuccess: true, isError: false, isFetching: false, data: true }, 'yes'],
    [{ isSuccess: true, isError: false, isFetching: false, data: false }, 'no'],
    [
      { isSuccess: false, isError: true, isFetching: false, data: undefined },
      'failed',
    ],
    [
      { isSuccess: false, isError: false, isFetching: true, data: undefined },
      'pending',
    ],
    // A cached answer being re-read is not trusted until the fresh one lands.
    [
      { isSuccess: true, isError: false, isFetching: true, data: true },
      'pending',
    ],
    [
      { isSuccess: true, isError: false, isFetching: true, data: false },
      'pending',
    ],
  ] as const)('reads %o as %s', (query, read) => {
    expect(writeReadFromQuery(query)).toBe(read)
  })
})
