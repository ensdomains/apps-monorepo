// biome-ignore-all lint/suspicious/noExplicitAny: focused machine tests use compact fixtures
import type { RegistrationVerification } from '@ens-apps/transaction-manager/machines/registration/registration.verification'
import type { Address } from 'viem'
import { baseSepolia } from 'viem/chains'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assign, createActor, createMachine } from 'xstate'

/**
 * Events the stubbed registration child accepts. `FORCE_*` are test-only
 * drivers with no counterpart on the real machine. Declared at module scope so
 * `sendToChild` can type its callers against it — types are erased, so the
 * hoisted `vi.mock` factory below can still reference it.
 */
type RegistrationStubEvent =
  | {
      type: 'START_REGISTRATION'
      onRegistrationQueued?: (
        txId: string,
        verification?: RegistrationVerification,
      ) => void
      primaryName?: string
      referrer?: `0x${string}`
      l2Funding?: { chain: { id: number } }
      ethFunding?: { displayedCharge?: bigint }
      pendingEthSwap?: { hash: `0x${string}`; deadline: bigint }
      paymentTokenAddress?: Address
    }
  | { type: 'RESUME'; stage: string; context: any; deps: any }
  | { type: 'FORCE_REGISTRATION' }
  | { type: 'FORCE_SUCCESS' }
  | { type: 'FORCE_APPROVAL_SUCCESS' }
  | { type: 'FORCE_COMMITMENT_WITHOUT_TX_ID' }
  | {
      type: 'FORCE_ERROR'
      error: Error
      nameUnavailable?: boolean
      retryTarget?: 'approvingToken'
    }
  | { type: 'RETRY' }
  | { type: 'SUSPEND' }

vi.mock('@ens-apps/transaction-manager', () => ({
  registrationMachine: createMachine({
    id: 'registrationStub',
    types: {} as { events: RegistrationStubEvent },
    on: {
      FORCE_REGISTRATION: '.registeringDomain',
      FORCE_COMMITMENT_WITHOUT_TX_ID: {
        actions: assign({
          commitment: () => ({}),
          commitmentTxId: () => undefined,
          registerReadyTimestamp: () => Date.now() + 60_000,
        }),
      },
      SUSPEND: {
        target: '.idle',
        actions: assign({ suspended: () => true }),
      },
    },
    context: {
      suspended: false,
      onRegistrationQueued: undefined as
        | ((txId: string, verification?: RegistrationVerification) => void)
        | undefined,
      resolverAddress: undefined as Address | undefined,
      resolverTxId: 'tx-resolver',
      commitment: undefined as object | undefined,
      commitmentTxId: 'tx-commit' as string | undefined,
      approvalTxId: 'tx-approve',
      registrationTxId: 'tx-register',
      registerReadyTimestamp: null as number | null,
      error: undefined as Error | undefined,
      retryTarget: undefined as 'approvingToken' | undefined,
      nameUnavailable: undefined as boolean | undefined,
      retryCount: 0,
      primaryName: undefined as string | undefined,
      referrer: undefined as `0x${string}` | undefined,
      /** The L2 the run was handed to pay from. */
      l2FundingChainId: undefined as number | undefined,
      /** The ETH payment the run was handed. */
      ethFunding: undefined as { displayedCharge?: bigint } | undefined,
      /** The USDC the run was told to pay in, when not the deployment's. */
      paymentTokenAddress: undefined as Address | undefined,
      /** The swap an abandoned run sent, as the run was handed it. */
      pendingEthSwap: undefined as
        | { hash: `0x${string}`; deadline: bigint }
        | undefined,
      /** Captures the RESUME payload so tests can assert what was forwarded. */
      resumed: undefined as
        | { stage: string; context: any; deps: any }
        | undefined,
    },
    initial: 'idle',
    states: {
      idle: {
        on: {
          START_REGISTRATION: {
            target: 'running',
            actions: assign({
              onRegistrationQueued: ({
                event,
              }: {
                readonly event: Extract<
                  RegistrationStubEvent,
                  { type: 'START_REGISTRATION' }
                >
              }) => event.onRegistrationQueued,
              referrer: ({ event }) => event.referrer,
              primaryName: ({ event }) =>
                event.type === 'START_REGISTRATION'
                  ? event.primaryName
                  : undefined,
              l2FundingChainId: ({ event }) =>
                event.type === 'START_REGISTRATION'
                  ? event.l2Funding?.chain.id
                  : undefined,
              ethFunding: ({ event }) =>
                event.type === 'START_REGISTRATION'
                  ? event.ethFunding
                  : undefined,
              pendingEthSwap: ({ event }) =>
                event.type === 'START_REGISTRATION'
                  ? event.pendingEthSwap
                  : undefined,
              paymentTokenAddress: ({ event }) =>
                event.type === 'START_REGISTRATION'
                  ? event.paymentTokenAddress
                  : undefined,
            }),
          },
          RESUME: {
            target: 'running',
            actions: assign({
              resumed: ({ event }) =>
                event.type === 'RESUME'
                  ? {
                      stage: event.stage,
                      context: event.context,
                      deps: event.deps,
                    }
                  : undefined,
            }),
          },
          RETRY: {
            actions: assign({
              retryCount: ({ context }) => context.retryCount + 1,
            }),
          },
        },
      },
      registeringDomain: {
        on: {
          FORCE_ERROR: {
            target: 'error',
            actions: assign({
              error: ({ event }) =>
                event.type === 'FORCE_ERROR' ? event.error : undefined,
              nameUnavailable: ({ event }) =>
                event.type === 'FORCE_ERROR'
                  ? event.nameUnavailable
                  : undefined,
              retryTarget: ({ event }) =>
                event.type === 'FORCE_ERROR' ? event.retryTarget : undefined,
            }),
          },
        },
      },
      running: {
        on: {
          FORCE_SUCCESS: {
            target: 'success',
            actions: assign({
              resolverAddress: () =>
                '0x9999999999999999999999999999999999999999' as Address,
            }),
          },
          FORCE_ERROR: {
            target: 'error',
            actions: assign({
              error: ({ event }) =>
                event.type === 'FORCE_ERROR' ? event.error : undefined,
              nameUnavailable: ({ event }) =>
                event.type === 'FORCE_ERROR'
                  ? event.nameUnavailable
                  : undefined,
              retryTarget: ({ event }) =>
                event.type === 'FORCE_ERROR' ? event.retryTarget : undefined,
            }),
          },
          RETRY: {
            actions: assign({
              retryCount: ({ context }) => context.retryCount + 1,
            }),
          },
        },
      },
      success: {},
      approvingToken: {
        on: {
          FORCE_APPROVAL_SUCCESS: 'commitmentCooldown',
          FORCE_ERROR: {
            target: 'error',
            actions: assign({
              error: ({ event }) =>
                event.type === 'FORCE_ERROR' ? event.error : undefined,
            }),
          },
        },
      },
      commitmentCooldown: {},
      // The real machine leaves `error` on RETRY (except for a name another
      // address already registered, which the UI is expected to stop before
      // it ever reaches the child).
      error: {
        on: {
          RETRY: [
            {
              guard: ({ context }) => context.retryTarget === 'approvingToken',
              target: 'approvingToken',
            },
            {
              target: 'running',
              actions: assign({
                retryCount: ({ context }) => context.retryCount + 1,
              }),
            },
          ],
        },
      },
    },
  }),
  waitForTransaction: vi.fn(async () => ({ hash: '0xhash' })),
}))

vi.mock('../service/syncEthAddressRecord', () => ({
  startSyncEthAddressRecordTransaction: vi.fn(async () => 'tx-eth-record'),
}))

vi.mock('../../profile/service/setPrimaryName', () => ({
  submitPrimaryNameForward: vi.fn(async () => 'tx-primary-forward'),
  submitPrimaryNameReverse: vi.fn(async () => 'tx-primary-reverse'),
}))

vi.mock('@/features/shared/registration/pricing', () => ({
  MIN_REGISTER_DURATION_SECONDS: 2_419_200,
}))

vi.mock('@/lib/wagmi', () => ({
  publicClient: { chain: { id: 11155111 } },
  wagmiConfig: {},
}))

vi.mock('@/features/wallet/service/leftoverFunds', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/features/wallet/service/leftoverFunds')
  >()),
  readLeftoverFunds: vi.fn(async () => ({
    isDeployed: true,
    funds: [
      {
        token: '0x0000000000000000000000000000000000000005',
        symbol: 'USDC',
        decimals: 6,
        amount: 5_000_000n,
      },
    ],
  })),
  withdrawLeftoverFunds: vi.fn(async () => ({ withdrawn: [] })),
}))

vi.mock('@/features/wallet/data/queries/leftoverFunds.query', () => ({
  findPendingRegistrationFor: vi.fn(async () => null),
  invalidateAfterWithdrawal: vi.fn(async () => undefined),
}))

vi.mock('@/utils/router/root-context', () => ({
  getQueryClient: vi.fn(() => undefined),
}))

const isNameTakenByOther = vi.fn(async () => false)
vi.mock('../service/registrationFailure', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../service/registrationFailure')>()),
  isNameTakenByOther: () => isNameTakenByOther(),
}))

vi.mock('../service/registrationPersistence', () => ({
  clearStoredRegistrationIfUnchanged: vi.fn(),
}))

import { waitForTransaction } from '@ens-apps/transaction-manager'
import { OrchestratorError } from '@rhinestone/sdk/errors'
import { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { invalidateAfterWithdrawal } from '@/features/wallet/data/queries/leftoverFunds.query'
import {
  readLeftoverFunds,
  type WithdrawLeftoverFundsResult,
  withdrawLeftoverFunds,
} from '@/features/wallet/service/leftoverFunds'
import { ENS_LABS_REFERRER } from '@/lib/referrer'
import type { SmartAccountContextValue } from '@/lib/smart-account/SmartAccountContext'
import { getQueryClient } from '@/utils/router/root-context'
import {
  submitPrimaryNameForward,
  submitPrimaryNameReverse,
} from '../../profile/service/setPrimaryName'
import { savePendingEthSwap } from '../service/pendingEthSwap'
import { clearStoredRegistrationIfUnchanged } from '../service/registrationPersistence'
import { startSyncEthAddressRecordTransaction } from '../service/syncEthAddressRecord'
import {
  getRegistrationV2ChildActor,
  getSuspendableRunOwner,
  registrationV2UiMachine,
} from './registrationUi.machine'

const waitForKnownTransaction = vi.mocked(waitForTransaction)
const startSyncEthRecord = vi.mocked(startSyncEthAddressRecordTransaction)
const startPrimaryNameForward = vi.mocked(submitPrimaryNameForward)
const startPrimaryNameReverse = vi.mocked(submitPrimaryNameReverse)
const withdrawLeftover = vi.mocked(withdrawLeftoverFunds)

const HCA_ADDRESS = '0x1111111111111111111111111111111111111111' as const
const EOA_ADDRESS = '0x2222222222222222222222222222222222222222' as const
const CIRCLE_USDC = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' as const

const startEvent = (
  account: SmartAccountContextValue,
  setup:
    | false
    | {
        enabled: boolean
        syncEthRecord?: boolean
      } = false,
) =>
  ({
    type: 'registration.start' as const,
    label: 'example',
    duration: 31_536_000n,
    token: 'USDC',
    totalPrice: 1_000_000n,
    account,
    basePriceNumber: 1,
    premiumPriceNumber: 0,
    postRegistrationSetup: setup
      ? {
          primaryName: {
            enabled: setup.enabled,
            syncEthRecord: setup.syncEthRecord,
          },
        }
      : undefined,
  }) as const

const startActorInTokens = () => {
  const actor = createActor(registrationV2UiMachine, {
    input: { chainId: 11155111 },
  })
  actor.start()
  actor.send({ type: 'pricing.step.next' })
  return actor
}

const getChild = (actor: ReturnType<typeof startActorInTokens>) => {
  const child = getRegistrationV2ChildActor(actor.getSnapshot())
  if (!child) throw new Error('registration child actor missing')
  return child
}

/**
 * Drives the stubbed child. `getRegistrationV2ChildActor` is typed against the
 * real `registrationMachine`, whose event union has no test-only `FORCE_*`
 * members — but under `vi.mock` the running child is the stub above. Confining
 * that mismatch to one cast here keeps every call site checked against
 * `RegistrationStubEvent`, so a change to the stub's events breaks the tests
 * instead of compiling silently.
 */
const sendToChild = (
  actor: ReturnType<typeof startActorInTokens>,
  event: RegistrationStubEvent,
) => {
  const child = getChild(actor) as unknown as {
    send: (event: RegistrationStubEvent) => void
  }
  child.send(event)
}

/** `retryCount` is the stub's own counter — see `sendToChild` on the cast. */
const childRetryCount = (actor: ReturnType<typeof startActorInTokens>) =>
  (getChild(actor).getSnapshot().context as unknown as { retryCount: number })
    .retryCount

const deferred = <T>() => {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = async (times = 8) => {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve()
  }
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

/** Run as a second tab: same storage, its own stable holder id. */
const asAnotherTab = <T>(run: () => T): T => {
  const held = sessionStorage.getItem('ens-registration-holder')
  sessionStorage.setItem('ens-registration-holder', 'other-tab')
  try {
    return run()
  } finally {
    if (held) sessionStorage.setItem('ens-registration-holder', held)
    else sessionStorage.removeItem('ens-registration-holder')
  }
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('registrationV2UiMachine — committed approval retries', () => {
  it.each([true, false])(
    'preserves the run after repeated approval rejection (transaction ID: %s)',
    (hasTransactionId) => {
      const actor = startActorInTokens()
      actor.send(
        startEvent({
          signer: { type: 'eoa' },
          accountAddress: EOA_ADDRESS,
          ownerAddress: EOA_ADDRESS,
          walletClient: {},
        } as unknown as SmartAccountContextValue),
      )
      const confirmedData = actor.getSnapshot().context.confirmedData
      if (!hasTransactionId) {
        sendToChild(actor, { type: 'FORCE_COMMITMENT_WITHOUT_TX_ID' })
      }
      sendToChild(actor, {
        type: 'FORCE_ERROR',
        error: new Error('approval rejected'),
        retryTarget: 'approvingToken',
      })
      expect(actor.getSnapshot().matches('failure')).toBe(true)

      actor.send({ type: 'retry' })
      expect(actor.getSnapshot().matches({ pricing: 'approving' })).toBe(true)
      sendToChild(actor, {
        type: 'FORCE_ERROR',
        error: new Error('approval rejected again'),
        retryTarget: 'approvingToken',
      })

      expect(actor.getSnapshot().matches('failure')).toBe(true)
      expect(actor.getSnapshot().context.confirmedData).toEqual(confirmedData)
      expect(getChild(actor).getSnapshot().context.commitmentTxId).toBe(
        hasTransactionId ? 'tx-commit' : undefined,
      )
      actor.send({ type: 'retry' })
      sendToChild(actor, { type: 'FORCE_APPROVAL_SUCCESS' })
      expect(actor.getSnapshot().matches('registering')).toBe(true)
      actor.stop()
    },
  )
})

describe('registrationV2UiMachine — HCA approval-signer guard', () => {
  it('fails fast when an HCA registration has no owner wallet client', () => {
    const actor = startActorInTokens()

    actor.send(
      startEvent({
        signer: { type: 'rhinestone' } as any,
        accountAddress: HCA_ADDRESS,
        ownerAddress: EOA_ADDRESS,
        walletClient: null,
      } as unknown as SmartAccountContextValue),
    )

    const snapshot = actor.getSnapshot()
    expect(snapshot.value).toBe('failure')
    expect(snapshot.context.lastErrorMessage).toMatch(/reconnect your wallet/i)
  })

  it('refuses to start while the wallet is registering another name', async () => {
    const { acquireRegistrationLock, releaseRegistrationLock } = await import(
      '../service/registrationLock'
    )
    asAnotherTab(() => acquireRegistrationLock(EOA_ADDRESS, 'othername.eth'))

    const actor = startActorInTokens()

    actor.send(
      startEvent({
        signer: { type: 'rhinestone' } as any,
        accountAddress: HCA_ADDRESS,
        ownerAddress: EOA_ADDRESS,
        walletClient: {} as any,
      } as unknown as SmartAccountContextValue),
    )

    const snapshot = actor.getSnapshot()
    expect(snapshot.value).toBe('failure')
    expect(snapshot.context.lastErrorMessage).toMatch(/othername\.eth/i)
    // Nothing started here, so the screen names the blocking run rather than
    // reporting this one as failed.
    expect(snapshot.context.isWalletBusy).toBe(true)

    // QA's sequence: the block held, then Try Again went straight through.
    actor.send({ type: 'retry' })
    expect(actor.getSnapshot().value).toBe('failure')

    // Only once the other tab is done does the retry proceed, and it must
    // actually start the child: it never received START_REGISTRATION, so a
    // RETRY alone would leave it idle and the screen stuck.
    asAnotherTab(() => releaseRegistrationLock(EOA_ADDRESS))
    actor.send({ type: 'retry' })
    expect(actor.getSnapshot().matches('registering')).toBe(true)
    expect(getChild(actor).getSnapshot().value).toBe('running')
    expect(actor.getSnapshot().context.isWalletBusy).toBe(false)
  })

  // A refusal is not a failure, and a later real failure must not keep
  // presenting itself as one.
  it('clears the busy notice when the user leaves or something fails', async () => {
    const { acquireRegistrationLock, releaseRegistrationLock } = await import(
      '../service/registrationLock'
    )
    asAnotherTab(() => acquireRegistrationLock(EOA_ADDRESS, 'othername.eth'))

    const hcaAccount = {
      signer: { type: 'rhinestone' },
      accountAddress: HCA_ADDRESS,
      ownerAddress: EOA_ADDRESS,
      walletClient: {},
    } as unknown as SmartAccountContextValue

    const actor = startActorInTokens()
    actor.send(startEvent(hcaAccount))
    expect(actor.getSnapshot().context.isWalletBusy).toBe(true)

    // Going back to the quote drops it, and so does a later real error: both
    // would otherwise keep showing "another registration is running".
    actor.send({ type: 'cancel' })
    expect(actor.getSnapshot().context.isWalletBusy).toBe(false)

    asAnotherTab(() => releaseRegistrationLock(EOA_ADDRESS))
    actor.send({ type: '$error', error: new Error('reverted') })

    const snapshot = actor.getSnapshot()
    expect(snapshot.value).toBe('failure')
    expect(snapshot.context.isWalletBusy).toBe(false)
    expect(snapshot.context.lastErrorMessage).toBe('reverted')
  })

  // QA hit this: the block held, then Try Again re-entered `registering`
  // without re-checking, and both names registered at once.
  it('refuses a retry while the wallet is registering another name', async () => {
    const { acquireRegistrationLock, releaseRegistrationLock } = await import(
      '../service/registrationLock'
    )
    const actor = startActorInTokens()

    actor.send(
      startEvent({
        signer: { type: 'rhinestone' } as any,
        accountAddress: HCA_ADDRESS,
        ownerAddress: EOA_ADDRESS,
        walletClient: {} as any,
      } as unknown as SmartAccountContextValue),
    )
    expect(actor.getSnapshot().matches('registering')).toBe(true)

    // Another tab takes the wallet while this one sits on the failure screen.
    releaseRegistrationLock(EOA_ADDRESS)
    asAnotherTab(() => acquireRegistrationLock(EOA_ADDRESS, 'othername.eth'))
    actor.send({ type: '$error', error: new Error('boom') })
    expect(actor.getSnapshot().value).toBe('failure')

    actor.send({ type: 'retry' })

    const snapshot = actor.getSnapshot()
    expect(snapshot.value).toBe('failure')
    expect(snapshot.context.lastErrorMessage).toMatch(/othername\.eth/i)
  })

  it('allows a retry once the wallet is free again', async () => {
    const { releaseRegistrationLock } = await import(
      '../service/registrationLock'
    )
    const actor = startActorInTokens()

    actor.send(
      startEvent({
        signer: { type: 'rhinestone' } as any,
        accountAddress: HCA_ADDRESS,
        ownerAddress: EOA_ADDRESS,
        walletClient: {} as any,
      } as unknown as SmartAccountContextValue),
    )
    actor.send({ type: '$error', error: new Error('boom') })
    releaseRegistrationLock(EOA_ADDRESS)

    actor.send({ type: 'retry' })

    expect(actor.getSnapshot().matches('registering')).toBe(true)
  })

  it('proceeds when an HCA registration has an owner wallet client', () => {
    const actor = startActorInTokens()

    actor.send(
      startEvent({
        signer: { type: 'rhinestone' } as any,
        accountAddress: HCA_ADDRESS,
        ownerAddress: EOA_ADDRESS,
        walletClient: { account: { address: EOA_ADDRESS } } as any,
      } as unknown as SmartAccountContextValue),
    )

    expect(actor.getSnapshot().matches('registering')).toBe(true)
  })

  it('does not fail fast for a pure-EOA registration without a wallet client', () => {
    const actor = startActorInTokens()

    actor.send(
      startEvent({
        signer: { type: 'eoa' } as any,
        accountAddress: EOA_ADDRESS,
        ownerAddress: EOA_ADDRESS,
        walletClient: null,
      } as unknown as SmartAccountContextValue),
    )

    expect(actor.getSnapshot().matches('registering')).toBe(true)
  })
})

describe('registrationV2UiMachine — explicit post-registration states', () => {
  const eoaAccount = {
    signer: { type: 'eoa', walletClient: {} as never },
    accountAddress: EOA_ADDRESS,
    ownerAddress: EOA_ADDRESS,
    // Primary-name legs are sent by the owner wallet, so it must be present.
    walletClient: { account: { address: EOA_ADDRESS } } as any,
  } as unknown as SmartAccountContextValue

  const smartAccount = {
    signer: {
      type: 'rhinestone',
      account: {} as never,
      config: { accountAddress: HCA_ADDRESS },
    },
    accountAddress: HCA_ADDRESS,
    ownerAddress: EOA_ADDRESS,
    walletClient: { account: { address: EOA_ADDRESS } } as any,
  } as unknown as SmartAccountContextValue

  it('reports a registration failure against the observed child stage', async () => {
    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount))
    const capture = vi.spyOn(actor.getSnapshot().context.analytics, 'capture')
    sendToChild(actor, { type: 'FORCE_REGISTRATION' })
    await flush()
    sendToChild(actor, {
      type: 'FORCE_ERROR',
      error: new Error('registration failed'),
    })
    await flush()
    expect(capture).toHaveBeenCalledWith(
      'registration:stage_fail',
      expect.objectContaining({ stage: 'registration' }),
    )
    actor.stop()
  })

  describe.each(['EOA', 'HCA'])(
    '%s canonical primary-name registration',
    (mode) => {
      it.each(['ALICE', 'cafe\u0301'])(
        'refuses noncanonical label %s before starting registration',
        (label) => {
          const actor = startActorInTokens()
          actor.send({
            ...startEvent(mode === 'EOA' ? eoaAccount : smartAccount, {
              enabled: true,
            }),
            label,
          })
          expect(actor.getSnapshot().matches('failure')).toBe(true)
          expect(actor.getSnapshot().context.lastErrorMessage).toMatch(
            /canonical/,
          )
          expect(getChild(actor).getSnapshot().matches('idle')).toBe(true)
          expect(startSyncEthRecord).not.toHaveBeenCalled()
          expect(startPrimaryNameForward).not.toHaveBeenCalled()
          actor.stop()
        },
      )
    },
  )

  it('pins the submitted name on the detached completion owner after the UI stops', () => {
    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount))
    const completion = actor.getSnapshot().context.registrationAnalytics
    const queued = getChild(actor).getSnapshot().context.onRegistrationQueued
    actor.stop()
    expect(completion?.properties).toEqual({
      flow_id: actor.getSnapshot().context.analytics.flow_id,
      ens_name: 'example.eth',
      chain_id: 11155111,
      execution_method: 'eoa',
    })
    expect(queued).toBe(completion?.observe)
  })

  it('keeps the registered Unicode label in both EOA primary-name legs', async () => {
    const actor = startActorInTokens()
    actor.send({ ...startEvent(eoaAccount, { enabled: true }), label: 'café' })
    sendToChild(actor, { type: 'FORCE_SUCCESS' })
    await flush(24)
    expect(actor.getSnapshot().context.confirmedData?.label).toBe('café')
    expect(startPrimaryNameForward).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'café.eth' }),
    )
    expect(startPrimaryNameReverse).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'café.eth' }),
    )
    actor.stop()
  })

  it('keeps the registered Unicode label in the HCA primary-name bundle', () => {
    const actor = startActorInTokens()
    actor.send({
      ...startEvent(smartAccount, { enabled: true }),
      label: 'café',
    })
    expect(actor.getSnapshot().context.confirmedData?.label).toBe('café')
    expect(getChild(actor).getSnapshot().context.primaryName).toBe('café.eth')
    actor.stop()
  })

  it('waits for forward verification and preserves registration success when it fails', async () => {
    const verification = deferred<string>()
    startPrimaryNameForward.mockReturnValueOnce(verification.promise)
    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount, { enabled: true }))
    const analytics = actor.getSnapshot().context.analytics
    const capture = vi.spyOn(analytics, 'capture')
    sendToChild(actor, { type: 'FORCE_SUCCESS' })
    await flush()
    expect(
      actor
        .getSnapshot()
        .matches({ registering: { transaction: 'settingPrimaryNameForward' } }),
    ).toBe(true)
    expect(capture).toHaveBeenCalledWith('registration:flow_complete', {
      flow_id: analytics.flow_id,
      ens_name: 'example.eth',
      chain_id: 11155111,
      execution_method: 'eoa',
    })
    expect(waitForKnownTransaction).not.toHaveBeenCalled()
    expect(startPrimaryNameReverse).not.toHaveBeenCalled()
    verification.reject(new Error('Name does not resolve to owner'))
    await flush()
    expect(
      actor.getSnapshot().matches({ registering: { transaction: 'success' } }),
    ).toBe(true)
    expect(actor.getSnapshot().context.postRegistrationSetupFailed).toBe(true)
    expect(startPrimaryNameReverse).not.toHaveBeenCalled()
    expect(
      capture.mock.calls.filter(
        ([name]) => name === 'registration:flow_complete',
      ),
    ).toHaveLength(1)
    expect(capture).toHaveBeenCalledWith('registration:stage_fail', {
      flow_id: analytics.flow_id,
      ens_name: 'example.eth',
      chain_id: 11155111,
      execution_method: 'eoa',
      stage: 'post_registration',
      is_retryable: false,
    })
    actor.stop()
  })

  it('keeps the existing no-setup success path immediate', async () => {
    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount))

    sendToChild(actor, { type: 'FORCE_SUCCESS' })
    await flush()

    expect(
      actor.getSnapshot().matches({ registering: { transaction: 'success' } }),
    ).toBe(true)
    expect(startSyncEthRecord).not.toHaveBeenCalled()
  })

  it('enters explicit post-registration states when setup exists', async () => {
    const fwdWait = deferred()
    waitForKnownTransaction.mockReturnValueOnce(fwdWait.promise as never)

    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount, { enabled: true, syncEthRecord: false }))
    sendToChild(actor, { type: 'FORCE_SUCCESS' })
    await flush()

    const snap = actor.getSnapshot()
    expect(
      snap.matches({
        registering: { transaction: 'waitingForPrimaryNameForward' },
      }),
    ).toBe(true)
    expect(startSyncEthRecord).not.toHaveBeenCalled()
    expect(startPrimaryNameForward).toHaveBeenCalled()
  })

  it('stores the ETH record tx id before waiting for confirmation', async () => {
    const wait = deferred<{ hash: '0xhash' }>()
    startSyncEthRecord.mockResolvedValueOnce('tx-eth-record')
    waitForKnownTransaction.mockReturnValueOnce(wait.promise as never)

    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount, { enabled: true, syncEthRecord: true }))
    sendToChild(actor, { type: 'FORCE_SUCCESS' })
    await flush()

    expect(actor.getSnapshot().context.ethRecordSyncTxId).toBe('tx-eth-record')
    expect(startSyncEthRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'example.eth',
      }),
    )
    expect(
      actor
        .getSnapshot()
        .matches({ registering: { transaction: 'waitingForEthRecordSync' } }),
    ).toBe(true)
  })

  it('runs the EOA primary-name flow as forward then reverse', async () => {
    startSyncEthRecord.mockResolvedValueOnce('tx-eth-record')
    waitForKnownTransaction
      .mockResolvedValueOnce({ hash: '0xeth' } as never)
      .mockResolvedValueOnce({ hash: '0xforward' } as never)
      .mockReturnValueOnce(deferred<{ hash: '0xreverse' }>().promise as never)

    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount, { enabled: true, syncEthRecord: true }))
    sendToChild(actor, { type: 'FORCE_SUCCESS' })
    await flush(16)

    expect(startPrimaryNameForward).toHaveBeenCalledTimes(1)
    expect(startPrimaryNameReverse).toHaveBeenCalledTimes(1)
    expect(actor.getSnapshot().context.primaryNameTxId).toBe(
      'tx-primary-reverse',
    )
    expect(
      actor.getSnapshot().matches({
        registering: { transaction: 'waitingForPrimaryNameReverse' },
      }),
    ).toBe(true)
  })

  it('sets the primary name inside the HCA bundle and skips the EOA legs', async () => {
    // The reveal batch sets the ETH addr record and the primary name via the
    // reverse-registrar adapter, so no post-registration EOA setup runs.
    const actor = startActorInTokens()
    actor.send(startEvent(smartAccount, { enabled: true, syncEthRecord: true }))

    expect(getChild(actor).getSnapshot().context.primaryName).toBe(
      'example.eth',
    )

    sendToChild(actor, { type: 'FORCE_SUCCESS' })
    await flush(16)

    expect(startSyncEthRecord).not.toHaveBeenCalled()
    expect(startPrimaryNameForward).not.toHaveBeenCalled()
    expect(startPrimaryNameReverse).not.toHaveBeenCalled()
    expect(actor.getSnapshot().context.postRegistrationSetupFailed).toBe(false)
    expect(
      actor.getSnapshot().matches({ registering: { transaction: 'success' } }),
    ).toBe(true)
  })

  it('does not put a primary name in the bundle when the user opted out', () => {
    const actor = startActorInTokens()
    actor.send(startEvent(smartAccount))

    expect(getChild(actor).getSnapshot().context.primaryName).toBeUndefined()
  })

  it('completes successfully after post-registration setup', async () => {
    startSyncEthRecord.mockResolvedValueOnce('tx-eth-record')
    waitForKnownTransaction
      .mockResolvedValueOnce({ hash: '0xeth' } as never)
      .mockResolvedValueOnce({ hash: '0xforward' } as never)
      .mockResolvedValueOnce({ hash: '0xreverse' } as never)

    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount, { enabled: true, syncEthRecord: true }))
    sendToChild(actor, { type: 'FORCE_SUCCESS' })
    await flush(20)

    expect(
      actor.getSnapshot().matches({ registering: { transaction: 'success' } }),
    ).toBe(true)
  })

  it('completes successfully when post-registration setup fails', async () => {
    // The name is already registered, so a failed optional setup step must not
    // surface as a failed registration.
    startSyncEthRecord.mockRejectedValueOnce(new Error('post setup failed'))

    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount, { enabled: true, syncEthRecord: true }))
    sendToChild(actor, { type: 'FORCE_SUCCESS' })
    await flush()

    expect(actor.getSnapshot().matches('failure')).toBe(false)
    expect(
      actor.getSnapshot().matches({ registering: { transaction: 'success' } }),
    ).toBe(true)
  })

  it('marks setup failed when the owner wallet client is missing', async () => {
    // Setup was requested but the primary-name legs can't be sent without the
    // owner wallet: registration still succeeds, with the failure notice.
    const noWalletAccount = {
      ...eoaAccount,
      walletClient: null,
    } as unknown as SmartAccountContextValue

    const actor = startActorInTokens()
    actor.send(startEvent(noWalletAccount, { enabled: true }))
    sendToChild(actor, { type: 'FORCE_SUCCESS' })
    await flush()

    expect(startPrimaryNameForward).not.toHaveBeenCalled()
    expect(
      actor.getSnapshot().matches({ registering: { transaction: 'success' } }),
    ).toBe(true)
    expect(actor.getSnapshot().context.postRegistrationSetupFailed).toBe(true)
  })

  it('marks setup failed when the wallet no longer controls the owner address', async () => {
    // The wallet client and owner address are captured together but can
    // diverge if the user switches accounts mid-registration: skip the legs
    // (they would fail at the transport) and surface the failure notice.
    const divergedAccount = {
      ...eoaAccount,
      walletClient: {
        account: { address: '0x9999999999999999999999999999999999999999' },
      } as any,
    } as unknown as SmartAccountContextValue

    const actor = startActorInTokens()
    actor.send(startEvent(divergedAccount, { enabled: true }))
    sendToChild(actor, { type: 'FORCE_SUCCESS' })
    await flush()

    expect(startPrimaryNameForward).not.toHaveBeenCalled()
    expect(
      actor.getSnapshot().matches({ registering: { transaction: 'success' } }),
    ).toBe(true)
    expect(actor.getSnapshot().context.postRegistrationSetupFailed).toBe(true)
  })

  it('marks setup failed when the wallet client has no bound account', async () => {
    // Account-less client (mid-reconnect): we can't verify it controls the
    // owner address, so skip the legs and surface the failure notice.
    const accountlessAccount = {
      ...eoaAccount,
      walletClient: {} as any,
    } as unknown as SmartAccountContextValue

    const actor = startActorInTokens()
    actor.send(startEvent(accountlessAccount, { enabled: true }))
    sendToChild(actor, { type: 'FORCE_SUCCESS' })
    await flush()

    expect(startPrimaryNameForward).not.toHaveBeenCalled()
    expect(
      actor.getSnapshot().matches({ registering: { transaction: 'success' } }),
    ).toBe(true)
    expect(actor.getSnapshot().context.postRegistrationSetupFailed).toBe(true)
  })

  it('completes successfully when the primary-name transaction is rejected', async () => {
    // Regression: rejecting the primary-name wallet transaction must not fail
    // the (already successful) registration or loop.
    waitForKnownTransaction.mockRejectedValueOnce(
      new Error('User rejected the request'),
    )

    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount, { enabled: true }))
    sendToChild(actor, { type: 'FORCE_SUCCESS' })
    await flush(16)

    expect(startPrimaryNameForward).toHaveBeenCalledTimes(1)
    expect(actor.getSnapshot().matches('failure')).toBe(false)
    expect(
      actor.getSnapshot().matches({ registering: { transaction: 'success' } }),
    ).toBe(true)
    expect(actor.getSnapshot().context.postRegistrationSetupFailed).toBe(true)
  })

  describe('leftover refund', () => {
    afterEach(() => {
      vi.mocked(getQueryClient).mockReset()
      vi.restoreAllMocks()
    })

    const completeRegistration = async (account: SmartAccountContextValue) => {
      const actor = startActorInTokens()
      actor.send(startEvent(account))
      sendToChild(actor, { type: 'FORCE_SUCCESS' })
      actor.send({ type: 'notifications.step.next' })
      await flush()
      return actor
    }

    it("returns the smart account's leftover to its owner once the name is registered", async () => {
      const actor = await completeRegistration(smartAccount)

      expect(actor.getSnapshot().matches('success')).toBe(true)
      expect(withdrawLeftover).toHaveBeenCalledTimes(1)
      expect(withdrawLeftover).toHaveBeenCalledWith(
        expect.objectContaining({ hca: HCA_ADDRESS, owner: EOA_ADDRESS }),
      )
      actor.stop()
    })

    it('starts as soon as the name is registered, without waiting on the notification step', async () => {
      const actor = startActorInTokens()
      actor.send(startEvent(smartAccount))
      sendToChild(actor, { type: 'FORCE_SUCCESS' })
      await flush()

      expect(actor.getSnapshot().matches('registering')).toBe(true)
      expect(withdrawLeftover).toHaveBeenCalledTimes(1)
      actor.stop()
    })

    it('refunds once even when the registration reports success again', async () => {
      const actor = startActorInTokens()
      actor.send(startEvent(smartAccount))
      sendToChild(actor, { type: 'FORCE_SUCCESS' })
      // The child stays in `success`; any event it receives there reports it again.
      sendToChild(actor, { type: 'RETRY' })
      await flush()

      expect(withdrawLeftover).toHaveBeenCalledTimes(1)
      actor.stop()
    })

    it('does not withdraw after a registration paid from the wallet', async () => {
      const actor = await completeRegistration(eoaAccount)

      expect(actor.getSnapshot().matches('success')).toBe(true)
      expect(withdrawLeftover).not.toHaveBeenCalled()
      actor.stop()
    })

    it('keeps the registration successful when the refund fails', async () => {
      withdrawLeftover.mockRejectedValueOnce(new Error('reverted'))

      const actor = await completeRegistration(smartAccount)

      expect(withdrawLeftover).toHaveBeenCalledTimes(1)
      expect(actor.getSnapshot().matches('success')).toBe(true)
      actor.stop()
    })

    // The withdrawal moves the wallet to this chain first, a prompt with nothing to send.
    it('leaves the wallet alone when the account holds nothing', async () => {
      vi.mocked(readLeftoverFunds).mockResolvedValueOnce({
        isDeployed: true,
        funds: [],
      })

      const actor = await completeRegistration(smartAccount)

      expect(readLeftoverFunds).toHaveBeenCalledWith(
        expect.anything(),
        HCA_ADDRESS,
      )
      expect(withdrawLeftover).not.toHaveBeenCalled()
      actor.stop()
    })

    it('reports a balance that could not be read as a failed refund', async () => {
      const failedToast = vi.spyOn(toast, 'error')
      vi.mocked(readLeftoverFunds).mockRejectedValueOnce(new Error('rpc down'))

      const actor = await completeRegistration(smartAccount)

      expect(withdrawLeftover).not.toHaveBeenCalled()
      expect(failedToast).toHaveBeenCalledTimes(1)
      expect(actor.getSnapshot().matches('success')).toBe(true)
      actor.stop()
    })

    it('refreshes the balances once the refund settles, even after the page is left', async () => {
      const queryClient = new QueryClient()
      vi.mocked(getQueryClient).mockReturnValue(queryClient)
      const refund = deferred<WithdrawLeftoverFundsResult>()
      withdrawLeftover.mockReturnValueOnce(refund.promise)

      const actor = await completeRegistration(smartAccount)
      expect(withdrawLeftover).toHaveBeenCalledTimes(1)
      // "Complete your profile" unmounts the provider, which stops the machine.
      actor.stop()
      refund.resolve({ withdrawn: [] })
      await flush()

      expect(invalidateAfterWithdrawal).toHaveBeenCalledWith(
        queryClient,
        HCA_ADDRESS,
      )
    })
  })
})

const resumeRecord = (
  overrides: {
    stage?: string
    primaryName?: string
    l2FundingChainId?: number
  } = {},
) => ({
  v: 1,
  fingerprint: 'test-fingerprint',
  stage: overrides.stage ?? 'commitmentCooldown',
  updatedAt: 1,
  context: {
    chainId: 11155111,
    name: 'example.eth',
    duration: 31_536_000n,
    selectedToken: 'USDC' as const,
    tokenPrice: 900_000n,
    signerType: 'rhinestone' as const,
    accountAddress: HCA_ADDRESS,
    ownerAddress: EOA_ADDRESS,
    resolverAddress: '0x9999999999999999999999999999999999999999' as const,
    commitment: {
      commitment: `0x${'ab'.repeat(32)}` as const,
      secret: `0x${'cd'.repeat(32)}` as const,
    },
    primaryName: overrides.primaryName,
    l2FundingChainId: overrides.l2FundingChainId,
  },
})

const resumeEvent = (
  account: SmartAccountContextValue,
  overrides: {
    stage?: string
    primaryName?: string
    totalPrice?: bigint
    l2FundingChainId?: number
  } = {},
) =>
  ({
    type: 'registration.resume' as const,
    label: 'example',
    confirmedData: {
      label: 'example',
      duration: 31_536_000n,
      ownerAddress: EOA_ADDRESS as Address,
      token: 'USDC' as const,
      // Deliberately different from the record's stored tokenPrice, so the
      // assertions can tell which one reaches the child.
      totalPrice: overrides.totalPrice ?? 1_200_000n,
      basePriceNumber: 1.2,
      premiumPriceNumber: 0,
    },
    record: resumeRecord(overrides),
    account,
  }) as const

describe('registrationV2UiMachine — registration.resume', () => {
  const hcaAccount = {
    signer: { type: 'rhinestone' },
    accountAddress: HCA_ADDRESS,
    ownerAddress: EOA_ADDRESS,
    walletClient: {},
  } as unknown as SmartAccountContextValue

  // A reload drops this tab's claim, so the resumed run has to take it again
  // before it continues a commit on the wallet's nonce.
  it('refuses to resume while the wallet is registering another name', async () => {
    const { acquireRegistrationLock, releaseRegistrationLock } = await import(
      '../service/registrationLock'
    )
    asAnotherTab(() => acquireRegistrationLock(EOA_ADDRESS, 'othername.eth'))
    const actor = createActor(registrationV2UiMachine, {
      input: { chainId: 11155111 },
    })
    actor.start()

    actor.send(resumeEvent(hcaAccount))

    const refused = actor.getSnapshot()
    expect(refused.value).toBe('failure')
    expect(refused.context.lastErrorMessage).toMatch(/othername\.eth/i)

    asAnotherTab(() => releaseRegistrationLock(EOA_ADDRESS))
    actor.send({ type: 'retry' })
    expect(actor.getSnapshot().matches('registering')).toBe(true)
  })

  it('claims the wallet when it resumes', async () => {
    const { acquireRegistrationLock } = await import(
      '../service/registrationLock'
    )
    const actor = createActor(registrationV2UiMachine, {
      input: { chainId: 11155111 },
    })
    actor.start()

    actor.send(resumeEvent(hcaAccount))
    expect(actor.getSnapshot().matches('registering')).toBe(true)

    asAnotherTab(() => {
      expect(acquireRegistrationLock(EOA_ADDRESS, 'other.eth')).toBe(false)
    })
  })

  it('resumes from the pricing step a fresh mount lands on', () => {
    // A reload puts the UI machine in `pricing.duration`, not `pricing.tokens`.
    // The event is handled on the `pricing` state precisely so both work.
    const actor = createActor(registrationV2UiMachine, {
      input: { chainId: 11155111 },
    })
    actor.start()
    expect(actor.getSnapshot().value).toMatchObject({ pricing: 'duration' })

    actor.send(resumeEvent(hcaAccount))

    expect(actor.getSnapshot().value).toMatchObject({ registering: {} })
  })

  it('drops a resume that arrives while a registration is already running', () => {
    // The resume tail can dispatch late — delayed behind a wallet prompt the
    // user ignored while starting a fresh registration by hand. Re-entering
    // `registering` at that point would reset its parallel regions (the
    // notification prompt reappears) and clobber the live run's confirmedData
    // with the stored record's stale pricing.
    const actor = startActorInTokens()
    actor.send(startEvent(hcaAccount))
    expect(actor.getSnapshot().value).toMatchObject({ registering: {} })
    const liveConfirmed = actor.getSnapshot().context.confirmedData

    actor.send(resumeEvent(hcaAccount))

    const child = getChild(actor).getSnapshot() as unknown as {
      context: { resumed?: unknown }
    }
    expect(child.context.resumed).toBeUndefined()
    expect(actor.getSnapshot().context.confirmedData).toBe(liveConfirmed)
  })

  it('forwards RESUME to the child, never START_REGISTRATION', () => {
    const actor = startActorInTokens()

    actor.send(resumeEvent(hcaAccount))

    const child = getChild(actor).getSnapshot() as unknown as {
      context: { resumed?: { stage: string; context: any; deps: any } }
    }
    expect(child.context.resumed).toBeDefined()
    expect(child.context.resumed?.stage).toBe('commitmentCooldown')
    // The unguessable half — losing it means paying for a second commitment.
    expect(child.context.resumed?.context.commitment.secret).toBe(
      `0x${'cd'.repeat(32)}`,
    )
    expect(child.context.resumed?.context.resolverAddress).toBe(
      '0x9999999999999999999999999999999999999999',
    )
  })

  it('sends the re-quoted price, not the one stored before the user left', () => {
    const actor = startActorInTokens()

    actor.send(resumeEvent(hcaAccount, { totalPrice: 1_200_000n }))

    const child = getChild(actor).getSnapshot() as unknown as {
      context: { resumed?: { context: { tokenPrice: bigint } } }
    }
    // The record carried 900_000n; the premium decayed while the tab was shut.
    expect(child.context.resumed?.context.tokenPrice).toBe(1_200_000n)
  })

  it('rebuilds runtime deps from the live account rather than storage', () => {
    const actor = startActorInTokens()

    actor.send(resumeEvent(hcaAccount))

    const child = getChild(actor).getSnapshot() as unknown as {
      context: { resumed?: { deps: any } }
    }
    expect(child.context.resumed?.deps.signer).toBe(hcaAccount.signer)
    expect(child.context.resumed?.deps.approvalSigner).toMatchObject({
      type: 'eoa',
    })
    expect(child.context.resumed?.deps.publicClient).toBeDefined()
  })

  it('hands the resumed run a way to re-authorize the session', () => {
    const reauthorizeSession = vi.fn()
    const actor = startActorInTokens()

    actor.send(resumeEvent({ ...hcaAccount, reauthorizeSession }))

    const child = getChild(actor).getSnapshot() as unknown as {
      readonly context: {
        readonly resumed?: {
          readonly deps: {
            readonly reauthorizeSession?: typeof reauthorizeSession
          }
        }
      }
    }
    expect(child.context.resumed?.deps.reauthorizeSession).toBe(
      reauthorizeSession,
    )
  })

  it('restores the confirmed pricing so the registering screen can render', () => {
    const actor = startActorInTokens()

    actor.send(resumeEvent(hcaAccount))

    expect(actor.getSnapshot().context.confirmedData).toMatchObject({
      label: 'example',
      totalPrice: 1_200_000n,
      basePriceNumber: 1.2,
    })
  })

  it('restores the resolver so post-registration does not deploy a second one', () => {
    const actor = startActorInTokens()

    actor.send(resumeEvent(hcaAccount))

    expect(actor.getSnapshot().context.postRegistrationData).toMatchObject({
      resolverAddress: '0x9999999999999999999999999999999999999999',
    })
  })

  it('fails fast when the owner wallet cannot sign the payment approval', () => {
    const actor = startActorInTokens()

    actor.send(
      resumeEvent({
        signer: { type: 'rhinestone' },
        accountAddress: HCA_ADDRESS,
        ownerAddress: EOA_ADDRESS,
        walletClient: null,
      } as unknown as SmartAccountContextValue),
    )

    expect(actor.getSnapshot().value).toBe('failure')
  })

  it('fails fast when the account is not ready', () => {
    const actor = startActorInTokens()

    actor.send(
      resumeEvent({
        signer: null,
        accountAddress: null,
        ownerAddress: null,
        walletClient: null,
      } as unknown as SmartAccountContextValue),
    )

    expect(actor.getSnapshot().value).toBe('failure')
  })
})

describe('registrationV2UiMachine — registration.suspend', () => {
  const hcaAccount = {
    signer: { type: 'rhinestone' },
    accountAddress: HCA_ADDRESS,
    ownerAddress: EOA_ADDRESS,
    walletClient: {},
  } as unknown as SmartAccountContextValue

  const isChildSuspended = (actor: ReturnType<typeof startActorInTokens>) =>
    (
      getChild(actor).getSnapshot() as unknown as {
        context: { suspended: boolean }
      }
    ).context.suspended

  it('stops a live run and goes back to pricing', () => {
    const actor = startActorInTokens()
    actor.send(startEvent(hcaAccount))
    expect(getSuspendableRunOwner(actor.getSnapshot())).toBe(EOA_ADDRESS)

    actor.send({ type: 'registration.suspend' })

    expect(actor.getSnapshot().value).toMatchObject({ pricing: {} })
    // Suspended, not cancelled: the child keeps the run for its owner to resume.
    expect(isChildSuspended(actor)).toBe(true)
    expect(actor.getSnapshot().context.confirmedData).toBeUndefined()
    expect(getSuspendableRunOwner(actor.getSnapshot())).toBeUndefined()
  })

  it('leaves a registered name alone', () => {
    // Registered, with the notification prompt still open: nothing left to
    // protect by stopping it.
    const actor = startActorInTokens()
    actor.send(startEvent(hcaAccount))
    sendToChild(actor, { type: 'FORCE_SUCCESS' })
    expect(getSuspendableRunOwner(actor.getSnapshot())).toBeUndefined()

    actor.send({ type: 'registration.suspend' })

    expect(actor.getSnapshot().value).toMatchObject({ registering: {} })
    expect(isChildSuspended(actor)).toBe(false)
  })

  it('suspends a failed run, so Try Again cannot carry on with the old wallet', () => {
    const actor = startActorInTokens()
    actor.send(startEvent(hcaAccount))
    sendToChild(actor, { type: 'FORCE_ERROR', error: new Error('boom') })
    expect(actor.getSnapshot().value).toBe('failure')
    expect(getSuspendableRunOwner(actor.getSnapshot())).toBe(EOA_ADDRESS)

    actor.send({ type: 'registration.suspend' })

    expect(actor.getSnapshot().value).toMatchObject({ pricing: {} })
    expect(isChildSuspended(actor)).toBe(true)
  })
})

describe('registrationV2UiMachine — a failed run restored after a reload', () => {
  const hcaAccount = {
    signer: { type: 'rhinestone' },
    accountAddress: HCA_ADDRESS,
    ownerAddress: EOA_ADDRESS,
    walletClient: {},
  } as unknown as SmartAccountContextValue

  /** The stored write the failure was restored from. */
  const restoredRun = { label: 'example', updatedAt: 1 }

  /** A fresh mount, as a reload leaves it, with a stored failure restored. */
  const startRestoredFailure = () => {
    const actor = createActor(registrationV2UiMachine, {
      input: { chainId: 11155111 },
    })
    actor.start()
    actor.send({
      type: 'registration.failure.restore',
      confirmedData: resumeEvent(hcaAccount).confirmedData,
      run: restoredRun,
    })
    return actor
  }

  const childResumed = (actor: ReturnType<typeof startActorInTokens>) =>
    (
      getChild(actor).getSnapshot() as unknown as {
        context: { resumed?: unknown }
      }
    ).context.resumed

  it('shows the failure screen without re-running the registration', () => {
    const actor = startRestoredFailure()

    expect(actor.getSnapshot().value).toBe('failure')
    expect(actor.getSnapshot().context.restoredRun).toEqual(restoredRun)
    // Nothing reaches the child until the user asks for it.
    expect(getChild(actor).getSnapshot().value).toBe('idle')
    expect(childResumed(actor)).toBeUndefined()
  })

  it('belongs to its owner, so a wallet switch suspends it', () => {
    const actor = startRestoredFailure()

    expect(getSuspendableRunOwner(actor.getSnapshot())).toBe(EOA_ADDRESS)

    actor.send({ type: 'registration.suspend' })

    expect(actor.getSnapshot().value).toMatchObject({ pricing: {} })
    // Kept for its owner, who gets the failure screen back on reconnect.
    expect(clearStoredRegistrationIfUnchanged).not.toHaveBeenCalled()
  })

  it('leaves Try Again to the resume, since the child never resumed', () => {
    const actor = startRestoredFailure()

    actor.send({ type: 'retry' })

    expect(actor.getSnapshot().value).toBe('failure')
    expect(childRetryCount(actor)).toBe(0)
  })

  it('continues from the stored commitment once resumed', () => {
    const actor = startRestoredFailure()

    actor.send(resumeEvent(hcaAccount, { stage: 'error' }))

    expect(actor.getSnapshot().value).toMatchObject({ registering: {} })
    expect(actor.getSnapshot().context.restoredRun).toBeUndefined()
    expect(childResumed(actor)).toMatchObject({
      context: { commitment: { secret: `0x${'cd'.repeat(32)}` } },
    })
  })

  it('discards the stored run on Back to Quote', () => {
    const actor = startRestoredFailure()

    actor.send({ type: 'cancel' })

    expect(actor.getSnapshot().value).toMatchObject({ pricing: {} })
    expect(actor.getSnapshot().context.restoredRun).toBeUndefined()
    expect(clearStoredRegistrationIfUnchanged).toHaveBeenCalledExactlyOnceWith(
      restoredRun,
    )
  })

  it('stays restored when the wallet lock refuses the resume', async () => {
    // Nothing reached the child, so Back to Quote must still discard the
    // record, and Try Again must still go through the resume.
    const { acquireRegistrationLock } = await import(
      '../service/registrationLock'
    )
    asAnotherTab(() => acquireRegistrationLock(EOA_ADDRESS, 'othername.eth'))
    const actor = startRestoredFailure()

    actor.send(resumeEvent(hcaAccount, { stage: 'error' }))

    expect(actor.getSnapshot().value).toBe('failure')
    expect(actor.getSnapshot().context.isWalletBusy).toBe(true)
    expect(actor.getSnapshot().context.restoredRun).toEqual(restoredRun)
    expect(getChild(actor).getSnapshot().value).toBe('idle')

    actor.send({ type: 'cancel' })

    expect(clearStoredRegistrationIfUnchanged).toHaveBeenCalledExactlyOnceWith(
      restoredRun,
    )
  })

  it('stays restored when the account is not ready to resume', () => {
    const actor = startRestoredFailure()

    actor.send(
      resumeEvent(
        {
          signer: null,
          accountAddress: null,
          ownerAddress: null,
          walletClient: null,
        } as unknown as SmartAccountContextValue,
        { stage: 'error' },
      ),
    )
    expect(actor.getSnapshot().value).toBe('failure')
    expect(actor.getSnapshot().context.restoredRun).toEqual(restoredRun)

    // A machine retry would forward RETRY to an idle child and park the
    // screen on registering.
    actor.send({ type: 'retry' })

    expect(actor.getSnapshot().value).toBe('failure')
  })

  it('keeps the stored run when the user moves to another name', () => {
    const actor = startRestoredFailure()

    actor.send({ type: 'label.changed' })

    expect(actor.getSnapshot().value).toMatchObject({ pricing: {} })
    expect(actor.getSnapshot().context.restoredRun).toBeUndefined()
    expect(clearStoredRegistrationIfUnchanged).not.toHaveBeenCalled()
  })

  it("leaves a live failure's record to the persistence subscriber", () => {
    // A live child cancels to idle, which clears its own record.
    const actor = startActorInTokens()
    actor.send(startEvent(hcaAccount))
    sendToChild(actor, { type: 'FORCE_ERROR', error: new Error('boom') })
    expect(actor.getSnapshot().context.restoredRun).toBeUndefined()

    actor.send({ type: 'cancel' })

    expect(actor.getSnapshot().value).toMatchObject({ pricing: {} })
    expect(clearStoredRegistrationIfUnchanged).not.toHaveBeenCalled()
  })

  it('is not restored over a registration already running', () => {
    const actor = startActorInTokens()
    actor.send(startEvent(hcaAccount))

    actor.send({
      type: 'registration.failure.restore',
      confirmedData: resumeEvent(hcaAccount).confirmedData,
      run: restoredRun,
    })

    expect(actor.getSnapshot().value).toMatchObject({ registering: {} })
    expect(actor.getSnapshot().context.restoredRun).toBeUndefined()
  })
})

describe('registrationV2UiMachine — name lost to another registrant', () => {
  const eoaAccount = {
    signer: { type: 'eoa', walletClient: {} as never },
    accountAddress: EOA_ADDRESS,
    ownerAddress: EOA_ADDRESS,
    walletClient: { account: { address: EOA_ADDRESS } } as any,
  } as unknown as SmartAccountContextValue

  const failWithNameTaken = async () => {
    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount))
    sendToChild(actor, {
      type: 'FORCE_ERROR',
      error: new Error('example.eth was registered by another address first.'),
      nameUnavailable: true,
    })
    await flush()
    return actor
  }

  it('carries the lost-race flag onto the failure screen', async () => {
    const actor = await failWithNameTaken()

    expect(actor.getSnapshot().matches('failure')).toBe(true)
    expect(actor.getSnapshot().context.nameUnavailable).toBe(true)
  })

  it('refuses retry rather than parking on the pending screen', async () => {
    // The child refuses the forwarded RETRY, so moving back to `registering`
    // would leave the user watching a spinner that can never resolve.
    const actor = await failWithNameTaken()

    actor.send({ type: 'retry' })
    await flush()

    expect(actor.getSnapshot().matches('failure')).toBe(true)
    expect(childRetryCount(actor)).toBe(0)
  })

  // Lost before the reveal, the race only shows up as the registrar's revert.
  it('reads a lost race off the registrar revert', async () => {
    const revert = Object.assign(
      new Error(
        'The contract function "getRegisterPrice" reverted with the following signature: 0x477707e8 Contract Call: address: 0xa885 Docs: https://viem.sh Version: viem@2.52.2',
      ),
      {
        shortMessage:
          'The contract function "getRegisterPrice" reverted with the following signature:\n0x477707e8',
      },
    )
    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount))
    sendToChild(actor, { type: 'FORCE_ERROR', error: revert })
    await flush()

    const { context } = actor.getSnapshot()
    expect(context.nameUnavailable).toBe(true)
    expect(context.lastErrorMessage).not.toMatch(/Docs:|Version:/)

    actor.send({ type: 'retry' })
    await flush()
    expect(actor.getSnapshot().matches('failure')).toBe(true)
    expect(childRetryCount(actor)).toBe(0)
  })

  // A reverted register carries no reason, so the registry has to say who won.
  it('reads a lost race off the registry when the revert says nothing', async () => {
    isNameTakenByOther.mockResolvedValueOnce(true)
    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount))
    sendToChild(actor, {
      type: 'FORCE_ERROR',
      error: new Error('Transaction 0xabc reverted'),
    })
    await flush()

    expect(actor.getSnapshot().context.nameUnavailable).toBe(true)

    actor.send({ type: 'retry' })
    await flush()
    expect(actor.getSnapshot().matches('failure')).toBe(true)
    expect(childRetryCount(actor)).toBe(0)
  })

  it('still retries an ordinary failure', async () => {
    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount))
    sendToChild(actor, { type: 'FORCE_ERROR', error: new Error('rpc down') })
    await flush()

    expect(actor.getSnapshot().context.nameUnavailable).toBe(false)

    actor.send({ type: 'retry' })
    await flush()

    expect(actor.getSnapshot().matches('registering')).toBe(true)
    expect(childRetryCount(actor)).toBe(1)
  })

  it('names an emptied smart account on the failure screen, and clears it on retry', async () => {
    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount))
    sendToChild(actor, {
      type: 'FORCE_ERROR',
      error: new OrchestratorError({
        message: 'No viable route found for this intent.',
        statusCode: 422,
        context: { failureCodes: ['NO_ROUTE_SUPPORT', 'INSUFFICIENT_BALANCE'] },
      }),
    })
    await flush()

    expect(actor.getSnapshot().matches('failure')).toBe(true)
    expect(actor.getSnapshot().context.failureReason).toBe('insufficientFunds')

    actor.send({ type: 'retry' })
    await flush()

    expect(actor.getSnapshot().context.failureReason).toBeUndefined()
  })
})

// A reset mid-run makes the orchestrator refuse the run's next intent with `InvalidSignature()`.
describe('signature rejection on failure', () => {
  const eoaAccount = {
    signer: { type: 'eoa', walletClient: {} as never },
    accountAddress: EOA_ADDRESS,
    ownerAddress: EOA_ADDRESS,
    walletClient: { account: { address: EOA_ADDRESS } },
    // Only the fields the start reads; the full context value isn't needed.
  } as unknown as SmartAccountContextValue

  const failWith = async (error: Error) => {
    const actor = startActorInTokens()
    actor.send(startEvent(eoaAccount))
    sendToChild(actor, { type: 'FORCE_ERROR', error })
    await flush()
    return actor
  }

  it('flags a refused signature and clears the flag on retry', async () => {
    const actor = await failWith(
      new Error(
        'Failed to submit transaction: Simulation failed: InvalidSignature()',
      ),
    )
    expect(actor.getSnapshot().context.isSignatureRejected).toBe(true)

    actor.send({ type: 'retry' })
    await flush()
    expect(actor.getSnapshot().matches('registering')).toBe(true)
    expect(actor.getSnapshot().context.isSignatureRejected).toBe(false)
  })

  it('leaves other failures unflagged', async () => {
    const actor = await failWith(new Error('rpc down'))

    expect(actor.getSnapshot().matches('failure')).toBe(true)
    expect(actor.getSnapshot().context.isSignatureRejected).toBe(false)
  })
})

describe('registration referrer boundary', () => {
  it.each([
    ['0x1234', `0x${'0'.repeat(60)}1234`],
    ['0xgg', ENS_LABS_REFERRER],
    [undefined, ENS_LABS_REFERRER],
  ])(
    'normalizes %s before saving confirmed data and starting the child',
    (referrer, expected) => {
      const actor = startActorInTokens()
      actor.send({
        ...startEvent({
          signer: { type: 'eoa' },
          accountAddress: EOA_ADDRESS,
          ownerAddress: EOA_ADDRESS,
          walletClient: {},
        } as unknown as SmartAccountContextValue),
        referrer,
      })
      expect(actor.getSnapshot().context.confirmedData?.referrer).toBe(expected)
      expect(getChild(actor).getSnapshot().context.referrer).toBe(expected)
      actor.stop()
    },
  )
})

describe('paying from an L2', () => {
  const smartAccount = {
    signer: {
      type: 'rhinestone',
      account: {} as never,
      config: { accountAddress: HCA_ADDRESS },
    },
    accountAddress: HCA_ADDRESS,
    ownerAddress: EOA_ADDRESS,
    walletClient: { account: { address: EOA_ADDRESS } } as any,
  } as unknown as SmartAccountContextValue

  it('picks an L2 row without changing what the registration pays in', () => {
    const actor = startActorInTokens()
    actor.send({
      type: 'pricing.fundingSource.select',
      chainId: baseSepolia.id,
    })
    expect(actor.getSnapshot().context).toMatchObject({
      fundingSourceChainId: baseSepolia.id,
      selectedToken: 'USDC',
    })

    actor.send({ type: 'pricing.token.select', token: 'USDC' })
    expect(actor.getSnapshot().context.fundingSourceChainId).toBeUndefined()
  })

  it('remembers whether the user or the fallback picked the L2 row', () => {
    const actor = startActorInTokens()
    actor.send({
      type: 'pricing.fundingSource.select',
      chainId: baseSepolia.id,
      origin: 'fallback',
    })
    expect(actor.getSnapshot().context.fundingSourceOrigin).toBe('fallback')

    actor.send({
      type: 'pricing.fundingSource.select',
      chainId: baseSepolia.id,
    })
    expect(actor.getSnapshot().context.fundingSourceOrigin).toBe('user')
  })

  it.each([
    ['the fallback picks a wallet coin', 'fallback', 'fallback'],
    ['the user picks a wallet coin', undefined, 'user'],
  ] as const)(
    'remembers who picked the coin when %s',
    (_case, origin, expected) => {
      const actor = startActorInTokens()
      actor.send({
        type: 'pricing.fundingSource.select',
        chainId: baseSepolia.id,
      })
      actor.send({ type: 'pricing.token.select', token: 'USDC', origin })
      expect(actor.getSnapshot().context.fundingSourceOrigin).toBe(expected)
    },
  )

  it('hands the registration the L2 it pays from', () => {
    const actor = startActorInTokens()
    actor.send({
      ...startEvent(smartAccount),
      l2FundingChainId: baseSepolia.id,
    })

    expect(
      (getChild(actor).getSnapshot().context as any).l2FundingChainId,
    ).toBe(baseSepolia.id)
    actor.stop()
  })

  it('refuses to start from an L2 the app does not list', () => {
    const actor = startActorInTokens()
    actor.send({ ...startEvent(smartAccount), l2FundingChainId: 1 })

    expect(actor.getSnapshot().matches('failure')).toBe(true)
    expect(getChild(actor).getSnapshot().matches('idle')).toBe(true)
    actor.stop()
  })

  it('keeps paying from the same L2 when a run resumes', () => {
    const actor = createActor(registrationV2UiMachine, {
      input: { chainId: 11155111 },
    })
    actor.start()

    actor.send(resumeEvent(smartAccount, { l2FundingChainId: baseSepolia.id }))

    const { resumed } = getChild(actor).getSnapshot().context as any
    expect(resumed.deps.l2Funding.chain.id).toBe(baseSepolia.id)
    actor.stop()
  })
})

describe('paying with ETH', () => {
  // Partial: the UI machine only reads the signer type, addresses and the wallet's account.
  const smartAccount = {
    signer: {
      type: 'rhinestone',
      account: {} as never,
      config: { accountAddress: HCA_ADDRESS },
    },
    accountAddress: HCA_ADDRESS,
    ownerAddress: EOA_ADDRESS,
    walletClient: { account: { address: EOA_ADDRESS } },
  } as unknown as SmartAccountContextValue

  it('picks ETH before the sheet opens, paying the registration in USDC', () => {
    const actor = createActor(registrationV2UiMachine, {
      input: { chainId: 11155111 },
    })
    actor.start()
    actor.send({ type: 'pricing.paymentAsset.select', asset: 'eth' })
    actor.send({ type: 'pricing.step.next' })

    expect(actor.getSnapshot().context).toMatchObject({
      paymentAsset: 'eth',
      selectedToken: 'USDC',
    })
    actor.stop()
  })

  it('forgets the pick when the sheet closes, so the next open starts from the fallback', () => {
    const actor = startActorInTokens()
    actor.send({ type: 'pricing.paymentAsset.select', asset: 'eth' })

    actor.send({ type: 'pricing.dialog.dismiss' })
    actor.send({ type: 'pricing.step.next' })

    expect(actor.getSnapshot().context).toMatchObject({
      paymentAsset: 'stablecoin',
      selectedToken: undefined,
      fundingSourceChainId: undefined,
      fundingSourceOrigin: undefined,
    })
    actor.stop()
  })

  it('takes over from an L2 row, and gives way to any other pick', () => {
    const actor = startActorInTokens()
    actor.send({
      type: 'pricing.fundingSource.select',
      chainId: baseSepolia.id,
    })
    actor.send({ type: 'pricing.paymentAsset.select', asset: 'eth' })
    expect(actor.getSnapshot().context.fundingSourceChainId).toBeUndefined()

    actor.send({
      type: 'pricing.fundingSource.select',
      chainId: baseSepolia.id,
    })
    expect(actor.getSnapshot().context.paymentAsset).toBe('stablecoin')

    actor.send({ type: 'pricing.paymentAsset.select', asset: 'eth' })
    actor.send({ type: 'pricing.token.select', token: 'USDC' })
    expect(actor.getSnapshot().context.paymentAsset).toBe('stablecoin')
    actor.stop()
  })

  it('hands the registration the ETH payment, bounded by what was shown', () => {
    const actor = startActorInTokens()
    actor.send({
      ...startEvent(smartAccount),
      ethFunding: { displayedCharge: 10n ** 16n },
    })

    expect(getChild(actor).getSnapshot().context.ethFunding).toEqual({
      displayedCharge: 10n ** 16n,
    })
    actor.stop()
  })

  // Sepolia's MockUSDC has no Uniswap pool or bridge, so ETH and L2s bring in Circle's USDC.
  it.each([
    [
      'an ETH payment in the USDC the swap buys',
      { ethFunding: {} },
      CIRCLE_USDC,
    ],
    [
      'an L2 payment in the USDC the bridge delivers',
      { l2FundingChainId: baseSepolia.id },
      CIRCLE_USDC,
    ],
    [
      'a chosen L2 with nothing to bridge in the USDC the account holds from it',
      { isCirclePayment: true },
      CIRCLE_USDC,
    ],
    ['any other payment in the deployment’s USDC', {}, undefined],
  ])('has %s', (_case, funding, paymentTokenAddress) => {
    const actor = startActorInTokens()
    actor.send({ ...startEvent(smartAccount), ...funding })

    expect(getChild(actor).getSnapshot().context.paymentTokenAddress).toBe(
      paymentTokenAddress,
    )
    actor.stop()
  })

  it('keeps an EOA run in its own token whatever the screen says', () => {
    const eoaAccount = {
      signer: { type: 'eoa', walletClient: {} as never },
      accountAddress: EOA_ADDRESS,
      ownerAddress: EOA_ADDRESS,
      walletClient: { account: { address: EOA_ADDRESS } },
    } as unknown as SmartAccountContextValue
    const actor = startActorInTokens()
    actor.send({ ...startEvent(eoaAccount), isCirclePayment: true })

    expect(
      getChild(actor).getSnapshot().context.paymentTokenAddress,
    ).toBeUndefined()
    actor.stop()
  })

  it("hands the registration a cancelled run's ETH swap so it is not bought twice", () => {
    const swap = {
      hash: `0x${'de'.repeat(32)}` as const,
      deadline: 1_800_000_000n,
    }
    savePendingEthSwap(11155111, EOA_ADDRESS, swap)
    const actor = startActorInTokens()
    actor.send({ ...startEvent(smartAccount), ethFunding: {} })

    expect(getChild(actor).getSnapshot().context.pendingEthSwap).toEqual(swap)
    actor.stop()
  })

  it('refuses to pay with ETH without an ENS account', () => {
    const actor = startActorInTokens()
    actor.send({
      // Partial: an EOA account is refused before any wallet field is read.
      ...startEvent({
        signer: { type: 'eoa' },
        accountAddress: EOA_ADDRESS,
        ownerAddress: EOA_ADDRESS,
        walletClient: {},
      } as unknown as SmartAccountContextValue),
      ethFunding: {},
    })

    expect(actor.getSnapshot().matches('failure')).toBe(true)
    expect(getChild(actor).getSnapshot().matches('idle')).toBe(true)
    actor.stop()
  })

  it('reopens the sheet on ETH when a run that never committed resumes', () => {
    const actor = createActor(registrationV2UiMachine, {
      input: { chainId: 11155111 },
    })
    actor.start()
    const event = resumeEvent(smartAccount, { stage: 'swappingEth' })
    actor.send({
      ...event,
      record: {
        ...event.record,
        context: {
          ...event.record.context,
          commitment: undefined,
          ethFunding: {},
        },
      },
    })

    expect(actor.getSnapshot().matches({ pricing: 'tokens' })).toBe(true)
    expect(actor.getSnapshot().context.paymentAsset).toBe('eth')
    actor.stop()
  })
})
