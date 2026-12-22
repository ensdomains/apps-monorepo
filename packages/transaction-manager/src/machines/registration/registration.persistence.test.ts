import type { Address, Hash, Hex, PublicClient } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { createActor, fromPromise, waitFor } from 'xstate'
import { TransactionUserRejectedError } from '../../errors/transaction.errors'
import type { Signer } from '../../types/signer.types'
import type { TransactionRequest } from '../../types/transaction.types'
import type { RegistrationContext } from './registration.machine'
import { registrationMachine } from './registration.machine'
import {
  buildRegistrationRecord,
  getResumeTarget,
  type PersistedRegistrationContext,
  type PersistedRegistrationRecord,
  parseRegistrationRecord,
  REGISTRATION_PERSISTENCE_VERSION,
  type RegistrationPersistenceAdapter,
  serializeRegistrationContext,
  serializeRegistrationRecord,
  subscribeRegistrationPersistence,
} from './registration.persistence'

const OWNER = '0x1111111111111111111111111111111111111111' as Address
const RESOLVER = '0xbbbb000000000000000000000000000000000002' as Address
const COMMITMENT = `0x${'ab'.repeat(32)}` as Hash
const SECRET = `0x${'cd'.repeat(32)}` as Hex

const eoaSigner = { type: 'eoa' } as unknown as Signer
const rhinestoneSigner = { type: 'rhinestone' } as unknown as Signer

const baseContext = (
  overrides: Partial<RegistrationContext> = {},
): RegistrationContext => ({
  chainId: 11155111,
  name: 'leon.eth',
  duration: 31_536_000n,
  selectedToken: 'USDC',
  tokenPrice: 5_000_000n,
  signer: eoaSigner,
  accountAddress: OWNER,
  ownerAddress: OWNER,
  resolverOwnerAddress: OWNER,
  resolverAddress: RESOLVER,
  ...overrides,
})

const persisted = (
  overrides: Partial<PersistedRegistrationContext> = {},
): PersistedRegistrationContext => ({
  ...serializeRegistrationContext(baseContext()),
  ...overrides,
})

describe('getResumeTarget', () => {
  it('routes a submitted register to verification, never back to a submit', () => {
    expect(
      getResumeTarget({
        stage: 'waitingForRhinestoneBundle',
        context: persisted({
          commitment: { commitment: COMMITMENT, secret: SECRET },
          registrationTxId: 'tx-reg-register',
        }),
      }),
    ).toBe('verifyingRegistration')
  })

  it.each([
    'registeringDomain',
    'waitingForRegistration',
    'submittingRhinestoneBundle',
    'waitingForRhinestoneBundle',
    'verifyingRegistration',
  ])(
    'routes stage %s to verification even without a registrationTxId',
    (stage) => {
      // The tab can close between the submit request going out and the txId
      // landing in context; the intent still fills server-side.
      expect(
        getResumeTarget({
          stage,
          context: persisted({
            commitment: { commitment: COMMITMENT, secret: SECRET },
          }),
        }),
      ).toBe('verifyingRegistration')
    },
  )

  it('routes a stored commitment to on-chain validation', () => {
    expect(
      getResumeTarget({
        stage: 'commitmentCooldown',
        context: persisted({
          commitment: { commitment: COMMITMENT, secret: SECRET },
        }),
      }),
    ).toBe('validatingCommitment')
  })

  it('restarts a pre-commit run, including one interrupted mid-setup', () => {
    for (const stage of [
      'settingUpRegistration',
      'computingHcaBudget',
      'checkingHcaFunding',
      'signingFundingPermit',
      'submittingSetupBundle',
      'checkingResolver',
      'deployingResolver',
    ]) {
      expect(getResumeTarget({ stage, context: persisted() })).toBe(
        'settingUpRegistration',
      )
    }
  })

  // Re-authorizing happens before a leg is signed, so neither leg is out: a
  // reveal-side run still holds its commitment, a commit-side one holds none.
  it('routes a run interrupted mid re-authorization by what reached the chain', () => {
    expect(
      getResumeTarget({
        stage: 'reauthorizingSession',
        context: persisted({
          commitment: { commitment: COMMITMENT, secret: SECRET },
        }),
      }),
    ).toBe('validatingCommitment')
    expect(
      getResumeTarget({ stage: 'reauthorizingSession', context: persisted() }),
    ).toBe('settingUpRegistration')
  })

  it('ignores the error stage and routes by the flow fields', () => {
    expect(
      getResumeTarget({
        stage: 'error',
        context: persisted({
          commitment: { commitment: COMMITMENT, secret: SECRET },
        }),
      }),
    ).toBe('validatingCommitment')

    expect(
      getResumeTarget({
        stage: 'error',
        context: persisted({ registrationTxId: 'tx-reg-register' }),
      }),
    ).toBe('verifyingRegistration')

    expect(getResumeTarget({ stage: 'error', context: persisted() })).toBe(
      'settingUpRegistration',
    )
  })

  it('never resumes into a state that submits or prompts', () => {
    const unsafe = [
      'submittingSetupBundle',
      'submittingRhinestoneBundle',
      'signingFundingPermit',
      'committingTransaction',
      'approvingToken',
      'registeringDomain',
    ]

    const stages = [
      'idle',
      'settingUpRegistration',
      'computingHcaBudget',
      'checkingHcaFunding',
      'signingFundingPermit',
      'submittingSetupBundle',
      'waitingForCommitment',
      'commitmentCooldown',
      'submittingRhinestoneBundle',
      'waitingForRhinestoneBundle',
      'registeringDomain',
      'verifyingRegistration',
      'error',
    ]
    const contexts = [
      persisted(),
      persisted({ commitment: { commitment: COMMITMENT, secret: SECRET } }),
      persisted({ registrationTxId: 'tx-reg-register' }),
    ]

    for (const stage of stages) {
      for (const context of contexts) {
        expect(unsafe).not.toContain(getResumeTarget({ stage, context }))
      }
    }
  })
})

describe('registration record serialization', () => {
  it('round-trips bigints and the commitment secret', () => {
    const context = baseContext({
      duration: 63_072_000n,
      referrer: `0x${'12'.repeat(32)}`,
      paymentTokenAddress: '0x240b0316Df57887DBBE58b586508b19e633a14aa',
      tokenPrice: 12_345_678n,
      resolverSalt: 2n ** 200n,
      commitment: { commitment: COMMITMENT, secret: SECRET },
      commitmentTxId: 'tx-reg-commit',
      registerReadyTimestamp: 1_800_000_000_000,
      // Real orchestrator ids are ~250-bit uint256s — far past Number range.
      registrationIntentId: 2n ** 250n + 123n,
      unsettledL2Bridge: {
        intentId: 2n ** 249n + 7n,
        claimableUntil: 1_800_000_600_000,
        fundsHcaTo: 15_000_000n,
      },
    })

    const record = buildRegistrationRecord('commitmentCooldown', context, 42)
    const result = parseRegistrationRecord(serializeRegistrationRecord(record))

    expect(result.isOk()).toBe(true)
    expect(result._unsafeUnwrap()).toEqual(record)
    // Explicit: bigints must come back as bigints, not strings or numbers.
    expect(result._unsafeUnwrap().context.duration).toBe(63_072_000n)
    expect(result._unsafeUnwrap().context.resolverSalt).toBe(2n ** 200n)
    expect(result._unsafeUnwrap().context.commitment?.secret).toBe(SECRET)
    expect(result._unsafeUnwrap().context.paymentTokenAddress).toBe(
      '0x240b0316Df57887DBBE58b586508b19e633a14aa',
    )
    expect(result._unsafeUnwrap().context.registrationIntentId).toBe(
      2n ** 250n + 123n,
    )
    expect(result._unsafeUnwrap().context.unsettledL2Bridge?.intentId).toBe(
      2n ** 249n + 7n,
    )
  })

  it("round-trips a bridge's escrow, so a resume can still read it", () => {
    const unsettledL2Bridge = {
      intentId: 9n,
      claimableUntil: 1_800_000_600_000,
      fundsHcaTo: 15_000_000n,
      escrow: {
        chainId: 8453,
        portal: '0xec000769a73b70e16f361a442292500b3bcf4a85',
        intentHash: `0x${'ab'.repeat(32)}`,
        refundableAt: 1_800_000_000_000,
      },
    } as const
    const record = buildRegistrationRecord(
      'commitmentCooldown',
      baseContext({ unsettledL2Bridge }),
      42,
    )

    const result = parseRegistrationRecord(serializeRegistrationRecord(record))

    expect(result._unsafeUnwrap().context.unsettledL2Bridge).toEqual(
      unsettledL2Bridge,
    )
  })

  it('round-trips an ETH swap still confirming, so a resume counts it', () => {
    const context = baseContext({
      ethFunding: { displayedCharge: 10n ** 16n },
      pendingEthSwap: {
        hash: `0x${'de'.repeat(32)}`,
        deadline: 1_800_000_000n,
      },
    })

    const record = buildRegistrationRecord('swappingEth', context, 42)
    const result = parseRegistrationRecord(serializeRegistrationRecord(record))

    expect(result._unsafeUnwrap()).toEqual(record)
    expect(result._unsafeUnwrap().context.ethFunding?.displayedCharge).toBe(
      10n ** 16n,
    )
  })

  it.each([
    ['a new resolver with its salt', { kind: 'new', salt: 2n ** 200n }],
    [
      'an existing resolver',
      {
        kind: 'existing',
        address: '0x5555555555555555555555555555555555555555',
      },
    ],
    ["the wallet's own resolver", { kind: 'wallet' }],
  ] as const)(
    'round-trips the choice of %s, so a resume uses the same resolver',
    (_, resolverChoice) => {
      const record = buildRegistrationRecord(
        'checkingResolver',
        baseContext({ resolverChoice }),
        42,
      )
      const result = parseRegistrationRecord(
        serializeRegistrationRecord(record),
      )

      expect(result.isOk() && result.value.context.resolverChoice).toEqual(
        resolverChoice,
      )
    },
  )

  it('round-trips bigints under an app-wide BigInt toJSON shim', () => {
    // The portal installs exactly this in main.tsx. `JSON.stringify` runs it
    // before any replacer, so a record written through it lost its envelopes,
    // failed validation on load, and every reload restarted the registration.
    const proto = BigInt.prototype as { toJSON?: () => unknown }
    const previous = Object.getOwnPropertyDescriptor(proto, 'toJSON')
    proto.toJSON = function (this: bigint) {
      return (
        JSON as unknown as { rawJSON: (text: string) => unknown }
      ).rawJSON(this.toString())
    }

    try {
      const record = buildRegistrationRecord(
        'commitmentCooldown',
        baseContext({
          resolverSalt: 2n ** 200n,
          commitment: { commitment: COMMITMENT, secret: SECRET },
        }),
        42,
      )

      const result = parseRegistrationRecord(
        serializeRegistrationRecord(record),
      )

      expect(result._unsafeUnwrap()).toEqual(record)
      expect(result._unsafeUnwrap().context.resolverSalt).toBe(2n ** 200n)
    } finally {
      if (previous) Object.defineProperty(proto, 'toJSON', previous)
      else delete proto.toJSON
    }
  })

  it('drops the non-serializable deps rather than trying to encode them', () => {
    const serialized = serializeRegistrationContext(
      baseContext({
        signer: rhinestoneSigner,
        publicClient: {} as PublicClient,
        approvalSigner: eoaSigner,
        permit: { deadline: 1n } as never,
        hcaBudget: 15_000_000n,
        hcaUsdcBalance: 1n,
        error: new Error('nope'),
        retryTarget: 'registeringDomain',
      }),
    )

    expect(serialized).not.toHaveProperty('signer')
    expect(serialized).not.toHaveProperty('publicClient')
    expect(serialized).not.toHaveProperty('approvalSigner')
    expect(serialized).not.toHaveProperty('permit')
    expect(serialized).not.toHaveProperty('hcaBudget')
    expect(serialized).not.toHaveProperty('error')
    expect(serialized).not.toHaveProperty('retryTarget')
    expect(serialized.signerType).toBe('rhinestone')
  })

  it('keeps only the chain id of the L2 a run pays from', () => {
    const record = buildRegistrationRecord(
      'waitingForCommitment',
      baseContext({
        signer: rhinestoneSigner,
        l2Funding: { chain: { id: 84532 } } as never,
      }),
      42,
    )

    const result = parseRegistrationRecord(serializeRegistrationRecord(record))

    expect(result._unsafeUnwrap().context.l2FundingChainId).toBe(84532)
    expect(result._unsafeUnwrap().context).not.toHaveProperty('l2Funding')
  })

  it('discards corrupt JSON', () => {
    expect(parseRegistrationRecord('{ not json').isErr()).toBe(true)
  })

  it('builds a record on a chain with no HCA deployment instead of throwing', () => {
    // `hcaRegistrarAddress` throws for an unconfigured chain. This runs on
    // every persisted snapshot, so a throw here would kill the registration
    // that persistence exists to protect.
    //
    // Mainnet was the "unconfigured" stand-in here until the manifest added
    // it. Use a chain id no manifest entry can carry.
    const record = buildRegistrationRecord(
      'commitmentCooldown',
      baseContext({ chainId: 999_999, signer: rhinestoneSigner }),
      0,
    )

    expect(record.fingerprint).toContain('unconfigured-chain-999999')
    // Unresumable by construction, and distinct from a configured chain's.
    expect(
      parseRegistrationRecord(serializeRegistrationRecord(record)).isOk(),
    ).toBe(true)
    expect(record.fingerprint).not.toBe(
      buildRegistrationRecord(
        'commitmentCooldown',
        baseContext({ signer: rhinestoneSigner }),
        0,
      ).fingerprint,
    )
  })

  it('discards a record written by an older schema version', () => {
    const record = buildRegistrationRecord(
      'commitmentCooldown',
      baseContext(),
      0,
    )
    const stale = serializeRegistrationRecord({
      ...record,
      v: REGISTRATION_PERSISTENCE_VERSION - 1,
    })

    expect(parseRegistrationRecord(stale).isErr()).toBe(true)
  })

  it('discards a record whose protocol fingerprint drifted', () => {
    // Stands in for a REFERER_ADDRESS change or a new registrar deployment:
    // either invalidates the commitment hash, so `commitmentAt` would read 0
    // and the resume would look like a failed commit rather than stale data.
    const record = buildRegistrationRecord(
      'commitmentCooldown',
      baseContext(),
      0,
    )
    const drifted = serializeRegistrationRecord({
      ...record,
      fingerprint: '0xdeadbeef:0xdeadbeef',
    })

    expect(parseRegistrationRecord(drifted).isErr()).toBe(true)
  })

  it('accepts either signer path against the current deployment', () => {
    // The Sepolia HCA registrar and the EOA registrar are the SAME contract
    // today, so the fingerprint is identical across paths. Cross-path misuse is
    // not a serialization concern — the live signer on the RESUME event
    // supersedes the stored `signerType`, and the app's identity gate is what
    // refuses a resume for a different owner.
    for (const signerType of ['eoa', 'rhinestone'] as const) {
      const record = buildRegistrationRecord(
        'commitmentCooldown',
        baseContext({
          signer: signerType === 'eoa' ? eoaSigner : rhinestoneSigner,
        }),
        0,
      )
      const result = parseRegistrationRecord(
        serializeRegistrationRecord(record),
      )

      expect(result.isOk()).toBe(true)
      expect(result._unsafeUnwrap().context.signerType).toBe(signerType)
    }
  })

  it('discards a record whose shape no longer validates', () => {
    const record = buildRegistrationRecord(
      'commitmentCooldown',
      baseContext(),
      0,
    )
    const broken = serializeRegistrationRecord({
      ...record,
      context: { ...record.context, ownerAddress: 'not-an-address' as Address },
    })

    expect(parseRegistrationRecord(broken).isErr()).toBe(true)
  })
})

const createAdapter = () => {
  const saved: PersistedRegistrationRecord[] = []
  const adapter: RegistrationPersistenceAdapter & {
    saved: PersistedRegistrationRecord[]
    clears: number
  } = {
    saved,
    clears: 0,
    save: (record) => {
      saved.push(record)
    },
    load: () => saved.at(-1) ?? null,
    clear: () => {
      adapter.clears += 1
    },
  }
  return adapter
}

/**
 * Park the machine at its first invoke so the assertions are about the
 * subscriber, not the flow.
 */
const startParkedActor = () =>
  createActor(
    registrationMachine.provide({
      actors: {
        checkResolverDeployment: fromPromise(
          () => new Promise(() => {}),
        ) as never,
        estimateHcaBudget: fromPromise(() => new Promise(() => {})) as never,
        validateCommitment: fromPromise(() => new Promise(() => {})) as never,
        verifyRegistration: fromPromise(() => new Promise(() => {})) as never,
      },
    }),
    { input: { chainId: 11155111 } },
  )

/** Like {@link startParkedActor}, but the first resolver deploy fails with `error`. */
const startActorFailingDeploy = (error: Error) =>
  createActor(
    registrationMachine.provide({
      actors: {
        checkResolverDeployment: fromPromise(async () => ({
          resolverAddress: OWNER,
          deployed: false,
        })) as never,
        deployResolver: fromPromise(
          vi
            .fn()
            .mockRejectedValueOnce(error)
            .mockImplementation(() => new Promise(() => {})),
        ) as never,
      },
    }),
    { input: { chainId: 11155111 } },
  )

const declined = () =>
  new TransactionUserRejectedError({} as TransactionRequest)

const startRegistration = (actor: ReturnType<typeof startParkedActor>) => {
  actor.send({
    type: 'START_REGISTRATION',
    name: 'leon.eth',
    duration: 31_536_000n,
    token: 'USDC',
    price: 5_000_000n,
    signer: eoaSigner,
    accountAddress: OWNER,
    ownerAddress: OWNER,
    publicClient: {} as PublicClient,
  })
}

describe('subscribeRegistrationPersistence', () => {
  it('does not clear on the initial idle snapshot', () => {
    // The subscriber is attached on mount, before the app has had a chance to
    // read the record it means to resume from. Clearing here would delete it.
    const adapter = createAdapter()
    const actor = startParkedActor()

    subscribeRegistrationPersistence(actor, adapter)
    actor.start()

    expect(adapter.clears).toBe(0)
    expect(adapter.saved).toHaveLength(0)
    actor.stop()
  })

  it('saves a resumable record once the flow starts', () => {
    const adapter = createAdapter()
    const actor = startParkedActor()

    subscribeRegistrationPersistence(actor, adapter)
    actor.start()
    startRegistration(actor)

    const record = adapter.saved.at(-1)
    expect(record).toBeDefined()
    expect(record?.v).toBe(REGISTRATION_PERSISTENCE_VERSION)
    expect(record?.stage).toBe('checkingResolver')
    expect(record?.context.name).toBe('leon.eth')
    expect(record?.context.duration).toBe(31_536_000n)
    expect(record?.updatedAt).toBeGreaterThan(0)
    actor.stop()
  })

  it('clears once the flow is cancelled back to idle', () => {
    const adapter = createAdapter()
    const actor = startParkedActor()

    subscribeRegistrationPersistence(actor, adapter)
    actor.start()
    startRegistration(actor)
    expect(adapter.saved.length).toBeGreaterThan(0)

    actor.send({ type: 'CANCEL' })

    expect(adapter.clears).toBe(1)
    actor.stop()
  })

  it('clears when the run fails because the user declined', async () => {
    // Resuming a declined run on reload would re-open the very prompt the user
    // just refused; they belong back on pricing.
    const adapter = createAdapter()
    const actor = startActorFailingDeploy(declined())

    subscribeRegistrationPersistence(actor, adapter)
    actor.start()
    startRegistration(actor)
    await waitFor(actor, (s) => s.matches('error'))

    expect(adapter.clears).toBe(1)
    actor.stop()
  })

  it('keeps the record when the run fails for any other reason', async () => {
    // An interrupted run is still worth resuming, e.g. to find a reveal that
    // landed after verification gave up.
    const adapter = createAdapter()
    const actor = startActorFailingDeploy(new Error('rpc down'))

    subscribeRegistrationPersistence(actor, adapter)
    actor.start()
    startRegistration(actor)
    await waitFor(actor, (s) => s.matches('error'))

    expect(adapter.clears).toBe(0)
    expect(adapter.saved.at(-1)?.stage).toBe('error')
    actor.stop()
  })

  it('writes again once a declined run is retried', async () => {
    const adapter = createAdapter()
    const actor = startActorFailingDeploy(declined())

    subscribeRegistrationPersistence(actor, adapter)
    actor.start()
    startRegistration(actor)
    await waitFor(actor, (s) => s.matches('error'))
    const writes = adapter.saved.length

    actor.send({ type: 'RETRY' })

    expect(adapter.saved).toHaveLength(writes + 1)
    expect(adapter.saved.at(-1)?.stage).toBe('checkingResolver')
    actor.stop()
  })

  it('keeps the record when the run is suspended', () => {
    // The owning wallet went away mid-run. Clearing here, as a cancel does,
    // would throw away a commitment that wallet may already have paid for.
    const adapter = createAdapter()
    const actor = startParkedActor()

    subscribeRegistrationPersistence(actor, adapter)
    actor.start()
    startRegistration(actor)
    const saved = adapter.saved.at(-1)

    actor.send({ type: 'SUSPEND' })

    expect(actor.getSnapshot().value).toBe('idle')
    expect(adapter.clears).toBe(0)
    expect(adapter.saved.at(-1)).toBe(saved)
    actor.stop()
  })

  it('writes again when a new run starts after a suspend', () => {
    const adapter = createAdapter()
    const actor = startParkedActor()

    subscribeRegistrationPersistence(actor, adapter)
    actor.start()
    startRegistration(actor)
    actor.send({ type: 'SUSPEND' })
    const writes = adapter.saved.length

    startRegistration(actor)

    expect(adapter.saved).toHaveLength(writes + 1)
    actor.stop()
  })

  it('does not write the same payload twice', () => {
    const adapter = createAdapter()
    const actor = startParkedActor()

    subscribeRegistrationPersistence(actor, adapter)
    actor.start()
    startRegistration(actor)

    const writes = adapter.saved.length
    // A snapshot that changes nothing persisted must not hit storage again.
    actor.send({ type: 'RETRY' })

    expect(adapter.saved.length).toBe(writes)
    actor.stop()
  })

  it('keeps the flow alive when storage throws', () => {
    const onError = vi.fn()
    const adapter: RegistrationPersistenceAdapter = {
      save: () => {
        throw new Error('QuotaExceededError')
      },
      load: () => null,
      clear: () => {},
    }
    const actor = startParkedActor()

    subscribeRegistrationPersistence(actor, adapter, { onError })
    actor.start()

    expect(() => {
      startRegistration(actor)
    }).not.toThrow()
    expect(onError).toHaveBeenCalled()
    expect(actor.getSnapshot().value).toBe('checkingResolver')
    actor.stop()
  })

  it('stops writing after unsubscribe', () => {
    const adapter = createAdapter()
    const actor = startParkedActor()

    const unsubscribe = subscribeRegistrationPersistence(actor, adapter)
    actor.start()
    unsubscribe()
    startRegistration(actor)

    expect(adapter.saved).toHaveLength(0)
    actor.stop()
  })
})

it('accepts a legacy record without a referrer and preserves its commitment', () => {
  const record = buildRegistrationRecord(
    'commitmentCooldown',
    baseContext({
      referrer: undefined,
      commitment: { commitment: COMMITMENT, secret: SECRET },
    }),
    42,
  )
  const serialized = serializeRegistrationRecord(record)
  expect(serialized).not.toContain('"referrer"')
  const restored = parseRegistrationRecord(serialized)._unsafeUnwrap()
  expect(restored.context.referrer).toBeUndefined()
  expect(restored.context.commitment).toEqual({
    commitment: COMMITMENT,
    secret: SECRET,
  })
})
