import {
  buildRegistrationRecord,
  computeDedicatedResolverAddress,
  type EOASigner,
  REGISTRATION_TX_IDS,
  type ResolverChoice,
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
import { act, renderHook } from '@testing-library/react'
import { ResultAsync } from 'neverthrow'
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
import { useBytecode } from 'wagmi'
import { waitFor } from 'xstate'
import { PAYMENT_TOKENS } from '../constants/paymentTokens'
import { useRegistrationTransactions } from './useRegistrationTransactions'

const OWNER = '0x1111111111111111111111111111111111111111' as Address
const wallet = vi.hoisted(() => ({ canBatchAtomically: false }))
const analytics = vi.hoisted(() => ({ capture: vi.fn() }))
vi.mock('@/lib/posthog/events', () => ({
  startAnalyticsOperation: () => analytics,
}))

vi.mock('@ens-apps/transaction-manager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ens-apps/transaction-manager')>()),
  useAtomicBatchSupport: () => wallet.canBatchAtomically,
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
  // No code at the wallet's resolver address unless a test says otherwise.
  useBytecode: vi.fn(() => ({ data: null, isSuccess: true })),
}))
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
  /** The resolver the saved run was started with; absent, the wallet's own. */
  resolverChoice?: ResolverChoice,
) => {
  const { result } = renderHook(() =>
    useRegistrationTransactions({ name: 'leon.eth', duration: 31_536_000 }),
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
      resolverChoice,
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
  it.each([
    [
      'an existing resolver',
      {
        kind: 'existing',
        address: '0x5555555555555555555555555555555555555555',
      },
      '0x5555555555555555555555555555555555555555',
    ],
    [
      'a new resolver',
      { kind: 'new', salt: 9n },
      computeDedicatedResolverAddress({
        chainId: 11155111,
        deployer: OWNER,
        owner: OWNER,
        salt: 9n,
      }),
    ],
  ] as const)(
    "reads and estimates against the saved run's choice of %s, not the page's",
    (_, resolverChoice, address) => {
      // After a reload the page is back on its default choice; the run is not.
      const result = resumeAtCommitPrompt(
        false,
        true,
        'waitingForCommitment',
        resolverChoice,
      )

      expect(result.current.walletResolverAddress).toBe(address)
      expect(vi.mocked(useBytecode).mock.calls.at(-1)?.[0]?.address).toBe(
        address,
      )
    },
  )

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

    const { result } = renderHook(() =>
      useRegistrationTransactions({ name: 'leon.eth', duration: 31_536_000 }),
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
    renderHook(() =>
      useRegistrationTransactions({ name: 'leon.eth', duration: 31_536_000 }),
    ).result

  afterEach(() => {
    vi.mocked(useBytecode).mockReset()
  })

  it("refuses to start while the page's resolver choice is unresolved, instead of using the wallet's own", async () => {
    vi.mocked(useBytecode).mockReturnValue({
      data: null,
      isSuccess: true,
      refetch: vi.fn(),
    } as never)
    const { result } = renderHook(() =>
      useRegistrationTransactions({
        name: 'leon.eth',
        duration: 31_536_000,
        resolverChoice: null,
      }),
    )
    act(() => {
      result.current.startFlow(PAYMENT_TOKENS[0].address, 5_000_000n)
    })
    const send = vi.spyOn(result.current.actor, 'send')
    const [firstStep] = result.current.transactions

    await act(async () => {
      // onStart is typed void but is async; Promise.resolve adopts what it returns.
      await expect(Promise.resolve(firstStep?.onStart())).rejects.toThrow(
        /resolver/i,
      )
    })
    expect(send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'START_REGISTRATION' }),
    )
    send.mockRestore()
  })

  it('still waits on a timed-out setup bundle while the resolver choice is unresolved', async () => {
    vi.mocked(useBytecode).mockReturnValue({
      data: '0x6080',
      isSuccess: true,
      refetch: vi.fn(),
    } as never)
    const { result } = renderHook(() =>
      useRegistrationTransactions({
        name: 'leon.eth',
        duration: 31_536_000,
        resolverChoice: null,
      }),
    )
    act(() => {
      result.current.startFlow(PAYMENT_TOKENS[0].address, 5_000_000n)
    })
    // The bundle may still land: Start must wait on it, whatever the page's
    // choice now says, since the run keeps the resolver it started with.
    const { actor } = result.current
    vi.spyOn(actor, 'getSnapshot').mockReturnValue({
      ...actor.getSnapshot(),
      value: 'error',
    } as ReturnType<typeof actor.getSnapshot>)
    vi.spyOn(transactionManager, 'hasTimedOutBundle').mockReturnValue(true)
    const send = vi.spyOn(actor, 'send').mockImplementation(() => {})
    const [firstStep] = result.current.transactions

    await act(async () => {
      // onStart is typed void but is async; Promise.resolve adopts what it returns.
      await Promise.resolve(firstStep?.onStart())
    })

    expect(send).toHaveBeenCalledWith({ type: 'RETRY' })
    vi.restoreAllMocks()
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
    [
      'estimates the ETH address against a deployed resolver',
      '0x6080',
      true,
      true,
    ],
    ["doesn't estimate it against a resolver with no code", null, true, false],
    [
      "doesn't estimate it while the resolver read has no answer",
      undefined,
      false,
      false,
    ],
  ])('%s', (_, code, isSuccess, isEstimated) => {
    vi.mocked(useBytecode).mockReturnValue({ data: code, isSuccess } as never)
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

  it.each([
    [
      'a chosen existing resolver',
      {
        kind: 'existing',
        address: '0x5555555555555555555555555555555555555555',
      },
    ],
    ['a new resolver with its own salt', { kind: 'new', salt: 9n }],
  ] as const)(
    'reads %s, not the wallet resolver, before starting',
    (_, resolverChoice) => {
      const { result } = renderHook(() =>
        useRegistrationTransactions({
          name: 'leon.eth',
          duration: 31_536_000,
          resolverChoice,
        }),
      )

      const read = vi.mocked(useBytecode).mock.calls.at(-1)?.[0]
      expect(read?.address).toBe(result.current.walletResolverAddress)
      expect(result.current.walletResolverAddress).not.toBe(
        renderHook(() =>
          useRegistrationTransactions({
            name: 'leon.eth',
            duration: 31_536_000,
          }),
        ).result.current.walletResolverAddress,
      )
    },
  )

  it('drops the deploy step once the wallet has a resolver', () => {
    vi.mocked(useBytecode).mockReturnValue({
      data: '0x6080',
      isSuccess: true,
    } as never)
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
    vi.mocked(useBytecode).mockReturnValue({
      data: undefined,
      isSuccess: false,
    } as never)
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
      const { result, unmount } = renderHook(() =>
        useRegistrationTransactions({
          name: 'leon.eth',
          duration: 31_536_000,
          analyticsFlowId: 'visible-flow',
        }),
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
