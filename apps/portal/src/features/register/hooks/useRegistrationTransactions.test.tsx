import {
  buildRegistrationRecord,
  type DedicatedResolverPlan,
  type EOASigner,
  encodeDeployDedicatedResolverCall,
  REGISTRATION_TX_IDS,
  type Signer,
  type TransactionRequest,
  transactionManager,
} from '@ens-apps/transaction-manager'
import * as registrationActors from '@ens-apps/transaction-manager/machines/registration/registration.actors'
import {
  createCountingWallet,
  testIntent,
  testPublicClient,
} from '@ens-apps/transaction-manager/test-utils/transactionActor'
import { ensL1Contracts, extendChainWithEns } from '@ensdomains/ensjs/chain'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { okAsync, ResultAsync } from 'neverthrow'
import type { ReactNode } from 'react'
import {
  type Address,
  createWalletClient,
  custom,
  type Hash,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  toHex,
} from 'viem'
import { sepolia } from 'viem/chains'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitFor } from 'xstate'
import { createTestQueryClient } from '@/test-utils/providers'
import { PAYMENT_TOKENS } from '../constants/paymentTokens'
import { useRegistrationTransactions } from './useRegistrationTransactions'
import { getWalletResolverPlanQueryOptions } from './useWalletResolverPlan'

const OWNER = '0x1111111111111111111111111111111111111111' as Address
const RESOLVER = '0x2222222222222222222222222222222222222222' as Address
/** What the wallet's resolver read answers; `undefined` never answers. */
const resolverPlan = (
  deployed: boolean | undefined,
  nonce = 0n,
): DedicatedResolverPlan | undefined =>
  deployed === undefined
    ? undefined
    : { resolverAddress: RESOLVER, nonce, deployed }
// No resolver deployed for the wallet unless a test says otherwise.
const resolverRead = vi.hoisted(() => ({
  plan: undefined as DedicatedResolverPlan | undefined,
}))
const CONTRACTS = ensL1Contracts[sepolia.id]
const wallet = vi.hoisted(() => ({ canBatchAtomically: false }))
const analytics = vi.hoisted(() => ({ capture: vi.fn() }))
vi.mock('@/lib/posthog/events', () => ({
  startAnalyticsOperation: () => analytics,
}))

vi.mock('@ens-apps/transaction-manager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ens-apps/transaction-manager')>()),
  useAtomicBatchSupport: () => wallet.canBatchAtomically,
  readDedicatedResolverPlan: () =>
    resolverRead.plan
      ? okAsync(resolverRead.plan)
      : new ResultAsync(new Promise<never>(() => {})),
}))

// Chain reads never answer, so a resumed run stays in its on-chain check.
const pending = () => new Promise<never>(() => {})
const publicClient = { chain: { id: 11155111 }, request: vi.fn(pending) }
const stableConfig = {}

vi.mock('wagmi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useConfig: () => stableConfig,
  useConnection: () => ({ address: OWNER }),
  usePublicClient: () => publicClient,
  useReadContract: () => ({ data: undefined }),
}))
resolverRead.plan = resolverPlan(false)

/** A query client that already holds the resolver read's answer, as on a warm page. */
const withResolverRead = () => {
  const queryClient = createTestQueryClient()
  if (resolverRead.plan)
    queryClient.setQueryData(
      getWalletResolverPlanQueryOptions({
        publicClient: undefined,
        chainId: sepolia.id,
        wallet: OWNER,
      }).queryKey,
      resolverRead.plan,
    )
  return ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
}
vi.mock('@/features/transaction-manager/hooks/useTransactionModal', () => ({
  useTransactionModal: () => ({
    closeModal: vi.fn(),
    clearTransaction: vi.fn(),
  }),
}))
vi.mock('@/utils/blockExplorer/verifyProxyContract', () => ({
  verifyProxyContract: vi.fn(),
}))

const resumeAtCommitPrompt = (
  commitmentOnChain: boolean,
  approvalNeeded = true,
  stage = 'waitingForCommitment',
) => {
  const { result } = renderHook(
    () =>
      useRegistrationTransactions({ name: 'leon.eth', duration: 31_536_000 }),
    { wrapper: withResolverRead() },
  )
  // Stored while the commit prompt was open: the commitment exists, but
  // nothing says it was sent.
  const record = buildRegistrationRecord(
    stage,
    {
      chainId: 11155111,
      name: 'leon.eth',
      referrer: `0x${'ab'.repeat(32)}`,
      duration: 31_536_000n,
      selectedToken: 'USDC',
      tokenPrice: 5_000_000n,
      signer: { type: 'eoa' } as unknown as Signer,
      accountAddress: OWNER,
      ownerAddress: OWNER,
      resolverAddress: '0xbbbb000000000000000000000000000000000002',
      commitment: {
        commitment: `0x${'ab'.repeat(32)}` as Hash,
        secret: `0x${'cd'.repeat(32)}` as Hex,
      },
      commitmentTxId: REGISTRATION_TX_IDS.commit,
    },
    1,
  )

  act(() => {
    result.current.resumeFlow({
      record,
      token: PAYMENT_TOKENS[0],
      signer: { type: 'eoa', walletClient: {} } as never,
      commitmentOnChain,
      approvalNeeded,
    })
  })

  return result
}

describe('useRegistrationTransactions after a resume', () => {
  it('keeps the commit step while the commitment is not on-chain', () => {
    // A run left at its commit prompt never sent the commit; dropping the step
    // made the flow look as if it had moved on to payment.
    const result = resumeAtCommitPrompt(false)

    expect(result.current.transactions.map(({ id }) => id)).toEqual([
      REGISTRATION_TX_IDS.commit,
      REGISTRATION_TX_IDS.approve,
      REGISTRATION_TX_IDS.register,
      REGISTRATION_TX_IDS.setEthAddress,
    ])
  })

  it('drops an approve that landed, whatever the page last read', () => {
    // The page's allowance read (mocked here as never loaded) can predate the
    // approve. After a disconnect and return it listed the step again, and
    // hid the register countdown behind it.
    const result = resumeAtCommitPrompt(true, false)

    expect(result.current.transactions.map(({ id }) => id)).toEqual([
      REGISTRATION_TX_IDS.register,
      REGISTRATION_TX_IDS.setEthAddress,
    ])
  })

  it('lists only the steps after a commitment that landed', () => {
    const result = resumeAtCommitPrompt(true)

    expect(result.current.transactions.map(({ id }) => id)).toEqual([
      REGISTRATION_TX_IDS.approve,
      REGISTRATION_TX_IDS.register,
      REGISTRATION_TX_IDS.setEthAddress,
    ])
  })

  it('lists the ETH address on its own once a bundling run’s register went out', () => {
    // That register may have gone out alone; the machine checks the resolver first.
    wallet.canBatchAtomically = true
    try {
      const result = resumeAtCommitPrompt(true, false, 'waitingForRegistration')

      expect(result.current.transactions.map(({ id }) => id)).toEqual([
        REGISTRATION_TX_IDS.register,
        REGISTRATION_TX_IDS.setEthAddress,
      ])
      expect(result.current.transactions[0]?.steps).toBeUndefined()
    } finally {
      wallet.canBatchAtomically = false
    }
  })
})

describe('useRegistrationTransactions retry after a failed step', () => {
  const TX_HASH = `0x${'ef'.repeat(32)}` as Hash

  const request: TransactionRequest = {
    type: 'eoa',
    from: OWNER,
    to: '0x2222222222222222222222222222222222222222',
    data: '0x',
    value: 0n,
    chainId: sepolia.id,
  }

  // A wallet whose first eth_sendTransaction fails transiently when `flaky`.
  const signerWith = ({ flaky }: { flaky: boolean }): EOASigner => {
    let sends = 0
    return {
      type: 'eoa',
      walletClient: createWalletClient({
        account: OWNER,
        chain: sepolia,
        transport: custom(
          {
            request: async ({ method }) => {
              if (method === 'eth_chainId') return toHex(sepolia.id)
              if (method === 'eth_sendTransaction') {
                sends += 1
                if (flaky && sends === 1) throw new Error('socket hang up')
                return TX_HASH
              }
              throw new Error(`unexpected RPC call: ${method}`)
            },
          },
          { retryCount: 0 },
        ),
      }),
    }
  }

  const clientWith = (status: TransactionReceipt['status']) =>
    ({
      waitForTransactionReceipt: async () => ({
        status,
        transactionHash: TX_HASH,
        blockNumber: 1n,
      }),
    }) as unknown as PublicClient

  afterEach(() => {
    vi.restoreAllMocks()
    transactionManager.clear()
  })

  it('keeps a step that landed after an automatic resubmission', async () => {
    // The commit needed a second wallet send but landed; the approve reverted.
    transactionManager.startTransaction(request, signerWith({ flaky: true }), {
      id: REGISTRATION_TX_IDS.commit,
      publicClient: clientWith('success'),
      retryDelay: 0,
    })
    transactionManager.startTransaction(request, signerWith({ flaky: false }), {
      id: REGISTRATION_TX_IDS.approve,
      publicClient: clientWith('reverted'),
    })
    const commitTx = transactionManager.getTransaction(
      REGISTRATION_TX_IDS.commit,
    )
    const approveTx = transactionManager.getTransaction(
      REGISTRATION_TX_IDS.approve,
    )
    if (!commitTx || !approveTx) throw new Error('transactions not started')
    await waitFor(commitTx, (s) => s.matches('success'))
    await waitFor(approveTx, (s) => s.matches('error'))
    expect(commitTx.getSnapshot().context.retryCount).toBe(1)

    const { result } = renderHook(
      () =>
        useRegistrationTransactions({ name: 'leon.eth', duration: 31_536_000 }),
      { wrapper: withResolverRead() },
    )
    // Put the registration run in its failed state, as the reverted approve
    // would, and keep the retry itself from driving the machine.
    const { actor } = result.current
    vi.spyOn(actor, 'getSnapshot').mockReturnValue({
      ...actor.getSnapshot(),
      value: 'error',
    } as ReturnType<typeof actor.getSnapshot>)
    const send = vi.spyOn(actor, 'send').mockImplementation(() => {})

    const commitStep = result.current.transactions.find(
      ({ id }) => id === REGISTRATION_TX_IDS.commit,
    )
    await act(async () => {
      await (commitStep?.onStart() as unknown as Promise<void>)
    })

    expect(send).toHaveBeenCalledWith({ type: 'RETRY' })
    // Only the failed approve is retired; the landed commit stays done.
    expect(transactionManager.getTransaction(REGISTRATION_TX_IDS.approve)).toBe(
      undefined,
    )
    expect(transactionManager.getTransaction(REGISTRATION_TX_IDS.commit)).toBe(
      commitTx,
    )
    vi.restoreAllMocks()
  })
})

describe('useRegistrationTransactions before a run', () => {
  const render = () =>
    renderHook(
      () =>
        useRegistrationTransactions({ name: 'leon.eth', duration: 31_536_000 }),
      { wrapper: withResolverRead() },
    ).result

  afterEach(() => {
    resolverRead.plan = resolverPlan(false)
  })

  it("lists the deploy step for the wallet's first registration", () => {
    const result = render()

    expect(result.current.transactions.map(({ id }) => id)).toEqual([
      REGISTRATION_TX_IDS.deployResolver,
      REGISTRATION_TX_IDS.commit,
      REGISTRATION_TX_IDS.approve,
      REGISTRATION_TX_IDS.register,
      REGISTRATION_TX_IDS.setEthAddress,
    ])
  })

  it.each([
    ['estimates the ETH address against a deployed resolver', true, true],
    ["doesn't estimate it against a resolver with no code", false, false],
    [
      "doesn't estimate it while the resolver read has no answer",
      undefined,
      false,
    ],
  ])('%s', (_, deployed, isEstimated) => {
    resolverRead.plan = resolverPlan(deployed)
    const result = render()

    const isEstimatedById = Object.fromEntries(
      result.current.transactions.map(({ id, intent }) => [
        id,
        intent?.prepare !== undefined,
      ]),
    )
    expect(isEstimatedById[REGISTRATION_TX_IDS.setEthAddress]).toBe(isEstimated)
  })

  it('collapses everything before the cooldown into one step on a bundling wallet', () => {
    wallet.canBatchAtomically = true
    try {
      const result = render()

      expect(result.current.transactions.map(({ id }) => id)).toEqual([
        REGISTRATION_TX_IDS.setupBundle,
        REGISTRATION_TX_IDS.register,
      ])
      expect(result.current.transactions[0]?.steps).toEqual([
        'Deploy resolver',
        'Submit commitment',
        expect.stringMatching(/^Approve /),
      ])
      // The register bundle carries the ETH address.
      expect(result.current.transactions[1]?.steps).toEqual([
        'Register name',
        'Set ETH address',
      ])
    } finally {
      wallet.canBatchAtomically = false
    }
  })

  // WEB-1649: a wallet whose resolver lost its roles moves to the next nonce;
  // the estimate must price the deploy the machine will send.
  it('estimates the deploy at the nonce the resolver read picked', () => {
    resolverRead.plan = resolverPlan(false, 1n)
    const result = render()

    const deploy = result.current.transactions.find(
      ({ id }) => id === REGISTRATION_TX_IDS.deployResolver,
    )
    const intent = deploy?.intent?.prepare?.({
      walletClient: { account: { address: OWNER } },
    } as never)

    expect(intent?.request).toMatchObject({
      to: CONTRACTS.ensVerifiableFactory.address,
      data: encodeDeployDedicatedResolverCall({
        owner: OWNER,
        chain: extendChainWithEns(sepolia),
        nonce: 1n,
      }).data,
    })
  })

  it('drops the deploy step once the wallet has a resolver', () => {
    resolverRead.plan = resolverPlan(true)
    const result = render()

    expect(result.current.transactions.map(({ id }) => id)).toEqual([
      REGISTRATION_TX_IDS.commit,
      REGISTRATION_TX_IDS.approve,
      REGISTRATION_TX_IDS.register,
      REGISTRATION_TX_IDS.setEthAddress,
    ])
  })

  it('leaves the deploy step out while the resolver read has no answer', () => {
    // Pending or failed: the wallet may have a resolver already, and an
    // estimate against it would fail.
    resolverRead.plan = resolverPlan(undefined)
    const result = render()

    expect(result.current.transactions.map(({ id }) => id)).toEqual([
      REGISTRATION_TX_IDS.commit,
      REGISTRATION_TX_IDS.approve,
      REGISTRATION_TX_IDS.register,
      REGISTRATION_TX_IDS.setEthAddress,
    ])
  })
})

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useSearch: () => ({ referrer: '0x1234' }),
}))

it('resumes with the committed referrer even if the URL supplies a different one', () => {
  const result = resumeAtCommitPrompt(true)
  expect(result.current.actor.getSnapshot().context.referrer).toBe(
    `0x${'ab'.repeat(32)}`,
  )
})

describe('registration queued outcome after actual hook cleanup', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    transactionManager.clear()
  })

  it.each([
    { isVerified: true, queueTiming: 'before' },
    { isVerified: true, queueTiming: 'after' },
    { isVerified: true, queueTiming: 'resume_only' },
    { isVerified: false, queueTiming: 'resume_only' },
    { isVerified: true, queueTiming: 'resume_missing' },
  ])(
    'confirms verified=$isVerified for $queueTiming with a pending wallet',
    async ({ isVerified, queueTiming }) => {
      analytics.capture.mockClear()
      let finishVerification = () => {}
      const verification = new Promise<{
        verified: boolean
        registeredToOther: boolean
        isUnregistered: boolean
      }>((resolve) => {
        finishVerification = () =>
          resolve({
            verified: isVerified,
            registeredToOther: false,
            isUnregistered: !isVerified,
          })
      })
      vi.spyOn(
        registrationActors,
        'verifyRegistrationActor',
      ).mockImplementation(() => ResultAsync.fromSafePromise(verification))
      const wallet = createCountingWallet(OWNER)
      wallet.hold()
      const signer = wallet.signer
      transactionManager.startTransaction(testIntent(OWNER), signer, {
        id: REGISTRATION_TX_IDS.register,
        publicClient: testPublicClient,
      })
      const transaction = transactionManager.getTransaction(
        REGISTRATION_TX_IDS.register,
      )
      if (!transaction)
        throw new Error('Registration transaction was not queued')
      await waitFor(transaction, (snapshot) => snapshot.matches('submitting'))
      if (queueTiming === 'resume_missing') {
        transactionManager.cancelTransaction(REGISTRATION_TX_IDS.register)
      }
      const { result, unmount } = renderHook(
        () =>
          useRegistrationTransactions({
            name: 'leon.eth',
            duration: 31_536_000,
            analyticsFlowId: 'visible-flow',
          }),
        { wrapper: withResolverRead() },
      )
      const record = buildRegistrationRecord(
        'waitingForRegistration',
        {
          chainId: sepolia.id,
          name: 'leon.eth',
          duration: 31_536_000n,
          selectedToken: 'USDC',
          tokenPrice: 5_000_000n,
          signer,
          accountAddress: OWNER,
          ownerAddress: OWNER,
          resolverAddress: OWNER,
          commitment: {
            commitment: `0x${'ab'.repeat(32)}`,
            secret: `0x${'cd'.repeat(32)}`,
          },
          registrationTxId: REGISTRATION_TX_IDS.register,
        },
        1,
      )
      act(() => {
        result.current.resumeFlow({
          record,
          token: PAYMENT_TOKENS[0],
          signer,
          commitmentOnChain: true,
          approvalNeeded: false,
        })
      })
      expect(analytics.capture).toHaveBeenCalledWith(
        'registration:flow_resume',
        expect.objectContaining({
          flow_id: 'visible-flow',
          ens_name: 'leon.eth',
        }),
      )
      const onQueued =
        result.current.actor.getSnapshot().context.onRegistrationQueued
      expect(
        result.current.actor.getSnapshot().context.shouldSetEthAddress,
      ).toBe(true)
      if (!onQueued)
        throw new Error('Registration submission callback was not installed')
      if (queueTiming === 'before') onQueued(REGISTRATION_TX_IDS.register)
      unmount()
      if (queueTiming === 'after') onQueued(REGISTRATION_TX_IDS.register)
      expect(
        transactionManager.getTransaction(REGISTRATION_TX_IDS.register),
      ).toBeUndefined()
      expect(transaction.getSnapshot().context.hash).toBeUndefined()
      await act(async () => {
        finishVerification()
        await verification
      })
      expect(result.current.actor.getSnapshot().value).toBe(
        'verifyingRegistration',
      )
      expect(
        analytics.capture.mock.calls
          .filter(([name]) => name === 'registration:flow_complete')
          .map(([name]) => name),
      ).toEqual(isVerified ? ['registration:flow_complete'] : [])
    },
  )
})
