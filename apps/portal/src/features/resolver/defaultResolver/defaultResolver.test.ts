import { type Address, getAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import { TEST_ACCOUNTS } from '@/test-utils/wagmi.mock'
import {
  type DefaultResolverStorage,
  defaultResolverStorageKey,
  effectiveDefaultResolver,
  isDefaultResolver,
  readDefaultResolver,
  storedDefaultFor,
  writeDefaultResolver,
} from './defaultResolver'

const CHAIN = 11155111
const wallet = TEST_ACCOUNTS.alice
const SAVED = getAddress('0x00000000000000000000000000000000000000aa')
const WALLET_RESOLVER = getAddress('0x00000000000000000000000000000000000000bb')

const memoryStorage = (
  initial: Readonly<Record<string, string>> = {},
): DefaultResolverStorage & { readonly entries: Map<string, string> } => {
  const entries = new Map(Object.entries(initial))
  return {
    entries,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => {
      entries.set(key, value)
    },
    removeItem: (key) => {
      entries.delete(key)
    },
  }
}

const failingStorage: DefaultResolverStorage = {
  getItem: () => {
    throw new Error('blocked')
  },
  setItem: () => {
    throw new Error('quota')
  },
  removeItem: () => {
    throw new Error('blocked')
  },
}

describe('default resolver storage', () => {
  it('reads back what was saved for the same wallet and network only', () => {
    const storage = memoryStorage()

    expect(writeDefaultResolver(storage, CHAIN, wallet, SAVED).isOk()).toBe(
      true,
    )

    expect(readDefaultResolver(storage, CHAIN, wallet)).toBe(SAVED)
    expect(readDefaultResolver(storage, 1, wallet)).toBeNull()
    expect(readDefaultResolver(storage, CHAIN, TEST_ACCOUNTS.bob)).toBeNull()
  })

  it('keys a wallet the same in any letter case', () => {
    expect(defaultResolverStorageKey(CHAIN, wallet)).toBe(
      defaultResolverStorageKey(CHAIN, wallet.toLowerCase() as typeof wallet),
    )
  })

  it('clears the saved default so the wallet resolver applies again', () => {
    const storage = memoryStorage()
    writeDefaultResolver(storage, CHAIN, wallet, SAVED)

    expect(writeDefaultResolver(storage, CHAIN, wallet, null).isOk()).toBe(true)

    expect(readDefaultResolver(storage, CHAIN, wallet)).toBeNull()
  })

  it.each([
    ['not an address', 'nonsense'],
    ['empty', ''],
  ])('ignores a stored value that is %s', (_, raw) => {
    const storage = memoryStorage({
      [defaultResolverStorageKey(CHAIN, wallet)]: raw,
    })

    expect(readDefaultResolver(storage, CHAIN, wallet)).toBeNull()
  })

  it('reports a failed save instead of pretending it was stored', () => {
    const result = writeDefaultResolver(failingStorage, CHAIN, wallet, SAVED)

    expect(result.isErr()).toBe(true)
  })

  it('reads a blocked store as no saved default', () => {
    expect(readDefaultResolver(failingStorage, CHAIN, wallet)).toBeNull()
  })
})

describe('effectiveDefaultResolver', () => {
  it('uses the saved choice when there is one', () => {
    expect(
      effectiveDefaultResolver({
        saved: SAVED,
        walletResolver: WALLET_RESOLVER,
      }),
    ).toEqual({ address: SAVED, source: 'saved' })
  })

  it("falls back to the wallet's own resolver", () => {
    expect(
      effectiveDefaultResolver({
        saved: null,
        walletResolver: WALLET_RESOLVER,
      }),
    ).toEqual({ address: WALLET_RESOLVER, source: 'wallet' })
  })
})

describe('isDefaultResolver', () => {
  const current = { address: SAVED, source: 'saved' } as const

  it.each([
    [
      'the default, in another letter case',
      SAVED.toLowerCase() as Address,
      current,
      true,
    ],
    ['another resolver', WALLET_RESOLVER, current, false],
    ['any resolver with no wallet connected', SAVED, null, false],
  ] as const)('is %s', (_, resolver, defaultResolver, expected) => {
    expect(isDefaultResolver(resolver, defaultResolver)).toBe(expected)
  })
})

describe('storedDefaultFor', () => {
  it("stores nothing for the wallet's own resolver, so the fallback applies", () => {
    expect(storedDefaultFor(WALLET_RESOLVER, WALLET_RESOLVER)).toBeNull()
  })

  it('stores any other resolver', () => {
    expect(storedDefaultFor(SAVED, WALLET_RESOLVER)).toBe(SAVED)
  })
})
