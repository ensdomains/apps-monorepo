import { computeDedicatedResolverAddress } from '@ens-apps/transaction-manager'
import { getAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import { TEST_ACCOUNTS } from '@/test-utils/wagmi.mock'
import {
  activeResolverChoice,
  registrationResolverAddress,
  resolverChoiceForRun,
  toRegistrationResolverChoice,
} from './registrationResolver'

const CHAIN = 11155111
const wallet = TEST_ACCOUNTS.alice
const walletResolver = computeDedicatedResolverAddress({
  chainId: CHAIN,
  deployer: wallet,
  owner: wallet,
})
const OTHER = getAddress('0x00000000000000000000000000000000000000bb')

describe('toRegistrationResolverChoice', () => {
  it("keeps the wallet's own resolver deployable on first use", () => {
    expect(
      toRegistrationResolverChoice({
        selection: {
          kind: 'resolver',
          address: walletResolver.toLowerCase() as typeof walletResolver,
        },
        walletResolver,
        newResolverSalt: 1n,
      }),
    ).toEqual({ kind: 'wallet' })
  })

  it('uses another resolver as an existing one the run must find deployed', () => {
    expect(
      toRegistrationResolverChoice({
        selection: { kind: 'resolver', address: OTHER },
        walletResolver,
        newResolverSalt: 1n,
      }),
    ).toEqual({ kind: 'existing', address: OTHER })
  })

  it("deploys a new resolver with the page's salt", () => {
    expect(
      toRegistrationResolverChoice({
        selection: { kind: 'create' },
        walletResolver,
        newResolverSalt: 9n,
      }),
    ).toEqual({ kind: 'new', salt: 9n })
  })
})

describe('registrationResolverAddress', () => {
  it.each([
    ["the wallet's own resolver", { kind: 'wallet' }, walletResolver],
    ['an existing resolver', { kind: 'existing', address: OTHER }, OTHER],
    [
      'a new resolver',
      { kind: 'new', salt: 9n },
      computeDedicatedResolverAddress({
        chainId: CHAIN,
        deployer: wallet,
        owner: wallet,
        salt: 9n,
      }),
    ],
  ] as const)('finds %s', (_, choice, address) => {
    expect(
      registrationResolverAddress({ choice, chainId: CHAIN, wallet }),
    ).toBe(address)
  })
})

describe('resolverChoiceForRun', () => {
  const confirmed = {
    wallet,
    defaultResolver: walletResolver,
    choice: { kind: 'existing', address: OTHER },
  } as const

  it('keeps the confirmed resolver while its checks are re-read', () => {
    expect(
      resolverChoiceForRun({
        confirmed,
        wallet,
        defaultResolver: walletResolver,
        live: undefined,
        isAttemptOpen: false,
        refusedResolver: null,
        walletResolver,
      }),
    ).toEqual({ kind: 'existing', address: OTHER })
  })

  it.each([
    ['is still being checked', undefined],
    ['is ready', { kind: 'wallet' }],
  ] as const)(
    'keeps the confirmed resolver for the open attempt when another tab changes the default and the new one %s',
    (_, live) => {
      expect(
        resolverChoiceForRun({
          confirmed,
          wallet,
          defaultResolver: OTHER,
          live,
          isAttemptOpen: true,
          refusedResolver: null,
          walletResolver,
        }),
      ).toEqual({ kind: 'existing', address: OTHER })
    },
  )

  it('drops the confirmed resolver mid-attempt once its own check refuses it, so the run never pays before a failing address write', () => {
    expect(
      resolverChoiceForRun({
        confirmed,
        wallet,
        defaultResolver: walletResolver,
        live: undefined,
        isAttemptOpen: true,
        refusedResolver: OTHER,
        walletResolver,
      }),
    ).toBeUndefined()
  })

  it('keeps the confirmed resolver when the refusal is about another resolver', () => {
    expect(
      resolverChoiceForRun({
        confirmed,
        wallet,
        defaultResolver: OTHER,
        live: undefined,
        isAttemptOpen: true,
        refusedResolver: getAddress(
          '0x00000000000000000000000000000000000000cc',
        ),
        walletResolver,
      }),
    ).toEqual({ kind: 'existing', address: OTHER })
  })

  it('drops the confirmed resolver when another wallet connects, even mid-attempt', () => {
    expect(
      resolverChoiceForRun({
        confirmed,
        wallet: TEST_ACCOUNTS.bob,
        defaultResolver: walletResolver,
        live: undefined,
        isAttemptOpen: true,
        refusedResolver: null,
        walletResolver,
      }),
    ).toBeUndefined()
  })

  it.each([
    ['nothing was confirmed', null, wallet, walletResolver],
    ['another wallet connected', confirmed, TEST_ACCOUNTS.bob, walletResolver],
    ['the wallet disconnected', confirmed, undefined, null],
    ['the default changed', confirmed, wallet, OTHER],
  ] as const)(
    'follows the live choice when %s',
    (_, held, connected, defaultResolver) => {
      expect(
        resolverChoiceForRun({
          confirmed: held,
          wallet: connected,
          defaultResolver,
          live: { kind: 'wallet' },
          isAttemptOpen: false,
          refusedResolver: null,
          walletResolver,
        }),
      ).toEqual({ kind: 'wallet' })
    },
  )
})

describe('activeResolverChoice', () => {
  const pageChoice = { kind: 'existing', address: OTHER } as const
  const runChoice = { kind: 'new', salt: 9n } as const

  it.each([
    ['the page choice before a run', false, runChoice, pageChoice],
    ["the run's own choice while it is under way", true, runChoice, runChoice],
    [
      "the wallet's resolver for a run saved before the choice existed",
      true,
      undefined,
      { kind: 'wallet' },
    ],
  ] as const)('uses %s', (_, isRunActive, run, expected) => {
    expect(
      activeResolverChoice({ isRunActive, runChoice: run, pageChoice }),
    ).toEqual(expected)
  })
})
