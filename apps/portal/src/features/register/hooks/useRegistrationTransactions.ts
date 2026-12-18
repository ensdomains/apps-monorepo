import type {
  RegistrationMachineActor,
  ResolverChoice,
} from '@ens-apps/transaction-manager'
import {
  encodeCommitCall,
  encodeDeployDedicatedResolverCall,
  encodeRegisterCall,
  encodeSetEthAddressCall,
  getResumeTarget,
  hasDeployedCode,
  REGISTRATION_TX_IDS,
  registrationMachine,
  subscribeRegistrationPersistence,
  transactionManager,
  useAtomicBatchSupport,
} from '@ens-apps/transaction-manager'
import { getRegistrationVerification } from '@ens-apps/transaction-manager/machines/registration/registration.verification'
import { normalizeReferrer } from '@ens-apps/utils/referrer'
import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import { useSearch } from '@tanstack/react-router'
import { useActorRef, useSelector } from '@xstate/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type Address, erc20Abi, keccak256, toHex } from 'viem'
import {
  useBytecode,
  useConfig,
  useConnection,
  usePublicClient,
  useReadContract,
} from 'wagmi'
import { waitFor } from 'xstate'
import { toInheritedResolverCodeRead } from '@/features/register/utils/inheritedResolverPermissions'
import { isRunAtEthAddressRetry } from '@/features/register/utils/registrationPage'
import { formatPriceDisplay } from '@/features/register/utils/registrationPrice'
import {
  activeResolverChoice,
  deploySaltFor,
  registrationResolverAddress,
} from '@/features/register/utils/registrationResolver'
import { getTokenMetadataWithAddress } from '@/features/register/utils/tokenLookup'
import { createEOASigner } from '@/features/registry/utils/signer.helpers'
import {
  buildApproveIntent,
  toEoaBatchIntent,
  toEoaCustomIntent,
} from '@/features/transaction-manager/helpers/intents'
import { useTransactionModal } from '@/features/transaction-manager/hooks/useTransactionModal'
import type { Transaction } from '@/features/transaction-manager/types'
import { getAppWalletClient } from '@/features/wallet/appWalletClient'
import { ENS_LABS_REFERRER } from '@/lib/referrer'
import { ensChain } from '@/lib/wagmi'
import { verifyProxyContract } from '@/utils/blockExplorer/verifyProxyContract'
import {
  createRegistrationAnalytics,
  observeQueuedRegistrationReceipt,
  subscribeRegistrationAnalytics,
} from '../utils/registrationAnalytics'
import { createRegistrationPersistenceAdapter } from '../utils/registrationPersistence'
import type { ResumableRun } from './useRegistrationResume'

const ethRegistrar = getChainContractAddress({
  chain: ensChain,
  contract: 'ensEthRegistrar',
})

type UseRegistrationTransactionsParams = {
  readonly name: string
  readonly duration: number
  readonly analyticsFlowId?: string
  /**
   * The resolver the new name gets; absent, the wallet's own. Null when the
   * caller has a choice it cannot use yet: the run then refuses to start
   * rather than fall back to the wallet's own resolver.
   */
  readonly resolverChoice?: ResolverChoice | null
}

const WALLET_RESOLVER_CHOICE: ResolverChoice = { kind: 'wallet' }

type SavedRegistrationParams = {
  readonly tokenSymbol: 'USDC' | 'DAI'
  readonly tokenAddress: Address
  readonly tokenPrice: bigint
  readonly tokenDecimals: number
}

/** States in which the machine is reading the chain before it moves on. */
const CHECKING_CHAIN_STATES: ReadonlySet<string> = new Set([
  'validatingCommitment',
  'verifyingRegistration',
])

/** Map machine states to whether registration is actively in progress */
function isInProgressState(
  stateValue: string | Record<string, unknown>,
): boolean {
  if (typeof stateValue === 'object') return false

  return (
    stateValue !== 'idle' && stateValue !== 'success' && stateValue !== 'error'
  )
}

/**
 * The steps before payment: deploying the wallet's resolver (its first
 * registration only) and the commit. Whichever is listed first starts the run,
 * unless a resumed run is already under way.
 */
function buildSetupSteps({
  name,
  owner,
  deploy,
  deploySalt,
  commit,
  resumed,
  onStart,
  onProceed,
}: {
  readonly name: string
  readonly owner: Address | undefined
  readonly deploy: boolean
  /** A new resolver's own salt; undefined, the wallet's fixed one. */
  readonly deploySalt: bigint | undefined
  readonly commit: boolean
  readonly resumed: boolean
  readonly onStart: () => void
  readonly onProceed: () => void
}): Transaction[] {
  const steps: Transaction[] = []

  if (deploy) {
    steps.push({
      id: REGISTRATION_TX_IDS.deployResolver,
      title: 'Deploy resolver',
      transactionName: `Deploy resolver for ${name}`,
      // Deploys the wallet's resolver via the shared package builder, so the
      // estimate is byte-identical to what the machine submits. The step is
      // only listed while nothing is deployed there, so it doesn't revert.
      intent: {
        prepare: owner
          ? ({ walletClient }) =>
              toEoaCustomIntent({
                from: walletClient.account.address,
                ...encodeDeployDedicatedResolverCall({
                  owner,
                  chain: ensChain,
                  salt: deploySalt,
                }),
                chainId: ensChain.id,
              })
          : undefined,
      },
      onStart,
      onDone: onProceed,
    })
  }

  if (commit) {
    steps.push({
      id: REGISTRATION_TX_IDS.commit,
      title: 'Submit commitment',
      transactionName: `Commit to register ${name}`,
      onStart: resumed || deploy ? onProceed : onStart,
      onDone: onProceed,
    })
  }

  return steps
}

/**
 * Everything before the cooldown as ONE confirmation, for a wallet that bundles
 * atomically: the resolver (first registration only), the commit and the
 * payment approval. Register stays its own step after the cooldown.
 */
function buildSetupBundleStep({
  name,
  owner,
  deploy,
  deploySalt,
  approval,
  resumed,
  onStart,
  onProceed,
}: {
  readonly name: string
  readonly owner: Address | undefined
  readonly deploy: boolean
  /** A new resolver's own salt; undefined, the wallet's fixed one. */
  readonly deploySalt: bigint | undefined
  readonly approval:
    | {
        readonly tokenSymbol: string
        /** Unknown until a token is picked; the estimate waits for it. */
        readonly payment:
          | { readonly token: Address; readonly amount: bigint }
          | undefined
      }
    | undefined
  readonly resumed: boolean
  readonly onStart: () => void
  readonly onProceed: () => void
}): Transaction {
  return {
    id: REGISTRATION_TX_IDS.setupBundle,
    title: 'Prepare registration',
    transactionName: `Prepare to register ${name}`,
    steps: [
      ...(deploy ? ['Deploy resolver'] : []),
      'Submit commitment',
      ...(approval ? [`Approve ${approval.tokenSymbol} for registration`] : []),
    ],
    // The commitment's secret is only drawn when the run starts, so the
    // estimate commits a stand-in hash nobody has committed: `commit` costs
    // the same for any fresh one.
    intent: {
      prepare:
        owner && (!approval || approval.payment)
          ? ({ walletClient }) => {
              const from = walletClient.account.address
              return toEoaBatchIntent([
                ...(deploy
                  ? [
                      toEoaCustomIntent({
                        from,
                        ...encodeDeployDedicatedResolverCall({
                          owner,
                          chain: ensChain,
                          salt: deploySalt,
                        }),
                        chainId: ensChain.id,
                      }),
                    ]
                  : []),
                toEoaCustomIntent({
                  from,
                  ...encodeCommitCall({
                    commitment: keccak256(toHex(`estimate:${name}:${from}`)),
                    chain: ensChain,
                  }),
                  chainId: ensChain.id,
                }),
                ...(approval?.payment
                  ? [
                      buildApproveIntent({
                        from,
                        token: approval.payment.token,
                        spender: ethRegistrar,
                        amount: approval.payment.amount,
                        chainId: ensChain.id,
                      }),
                    ]
                  : []),
              ])
            }
          : undefined,
    },
    onStart: resumed ? onProceed : onStart,
    onDone: onProceed,
  }
}

/** Whether register carries the ETH address in its bundle; one sent before a reload may not have. */
const isEthAddressInRegisterBundle = (
  shouldBundleSetup: boolean,
  resumed: { readonly isRegisterSent: boolean } | null,
): boolean => shouldBundleSetup && !resumed?.isRegisterSent

/** The name's ETH address, set once register has landed. */
function buildEthAddressStep({
  name,
  owner,
  resolverAddress,
  isResolverDeployed,
  onProceed,
  onDone,
}: {
  readonly name: string
  readonly owner: Address | undefined
  readonly resolverAddress: Address | undefined
  /** A read that succeeded found code at the resolver. */
  readonly isResolverDeployed: boolean
  readonly onProceed: () => void
  readonly onDone: () => void
}): Transaction {
  return {
    id: REGISTRATION_TX_IDS.setEthAddress,
    title: 'Set ETH address',
    transactionName: `Set the ETH address for ${name}`,
    // Against a resolver with no code yet, the estimate would price a plain transfer.
    intent: {
      prepare:
        owner && resolverAddress && isResolverDeployed
          ? ({ walletClient }) =>
              toEoaCustomIntent({
                from: walletClient.account.address,
                ...encodeSetEthAddressCall({ name, owner, resolverAddress }),
                chainId: ensChain.id,
              })
          : undefined,
    },
    onStart: onProceed,
    onDone,
  }
}

export const useRegistrationTransactions = ({
  name,
  duration,
  analyticsFlowId,
  resolverChoice = WALLET_RESOLVER_CHOICE,
}: UseRegistrationTransactionsParams) => {
  const { referrer } = useSearch({ strict: false })
  const chainId = ensChain.id
  const config = useConfig()
  const connection = useConnection()
  const publicClient = usePublicClient()

  const { closeModal, clearTransaction } = useTransactionModal()

  const [savedParams, setSavedParams] =
    useState<SavedRegistrationParams | null>(null)

  // Set when this run was picked back up after a reload, with what the chain
  // said about its commitment. The modal lists only the steps still ahead.
  const [resumed, setResumed] = useState<{
    readonly commitmentOnChain: boolean
    readonly isRegisterSent: boolean
  } | null>(null)

  // Whether this run approves the registrar, fixed when it starts or resumes.
  // The page's own allowance read can lag the chain, and a step list that
  // changes under a running flow misleads either way.
  const [approvalPlanned, setApprovalPlanned] = useState<boolean | null>(null)

  // Whether this run deploys the wallet's resolver, fixed when it starts for
  // the same reason. Only a wallet's first registration does.
  const [isResolverDeployPlanned, setIsResolverDeployPlanned] = useState<
    boolean | null
  >(null)

  // Whether the wallet bundles the pre-cooldown steps (EIP-5792), fixed when
  // the run starts or resumes so a late capabilities answer can't reshape it.
  const canBatchAtomically = useAtomicBatchSupport(chainId)
  const [isSetupBundled, setIsSetupBundled] = useState<boolean | null>(null)

  const actor: RegistrationMachineActor = useActorRef(registrationMachine, {
    input: { chainId },
  })
  const analytics = useRef<ReturnType<
    typeof createRegistrationAnalytics
  > | null>(null)
  const analyticsSubscription = useRef<ReturnType<
    typeof subscribeRegistrationAnalytics
  > | null>(null)

  // The machine stops bundling once the user declines the account upgrade; the
  // steps follow it.
  const isMachineBundling = useSelector(
    actor,
    (state) => state.context.canBatchAtomically !== false,
  )
  const shouldBundleSetup =
    (isSetupBundled ?? canBatchAtomically) && isMachineBundling

  // Mirror progress into localStorage so a reload can pick it back up.
  useEffect(
    () =>
      subscribeRegistrationPersistence(
        actor,
        createRegistrationPersistenceAdapter(),
      ),
    [actor],
  )

  const machineState = useSelector(actor, (state) => state.value)
  const selectedToken = useSelector(
    actor,
    (state) => state.context.selectedToken,
  )
  // The registration flow points the name at the wallet's resolver proxy,
  // deploying it first if needed. Once its address is known, ask Etherscan to
  // link it to the already source-verified implementation
  // (Read/Write-as-Proxy). Fire-and-forget, latched per address.
  const resolverAddress = useSelector(
    actor,
    (state) => state.context.resolverAddress,
  )
  const registrationReferrer = useSelector(
    actor,
    (state) => state.context.referrer,
  )
  const commitment = useSelector(actor, (state) => state.context.commitment)
  const verifiedResolverRef = useRef<Address | null>(null)
  useEffect(() => {
    if (!resolverAddress || verifiedResolverRef.current === resolverAddress) {
      return
    }
    verifiedResolverRef.current = resolverAddress
    void verifyProxyContract(ensChain, resolverAddress)
  }, [resolverAddress])
  const registerReadyTimestamp = useSelector(
    actor,
    (state) => state.context.registerReadyTimestamp,
  )
  // Put the commit-reveal deadline on the register step from the moment it is
  // known. It runs from the commit, so it is shown while the approve is still
  // going too: hiding it until then made it appear partway through.
  const registerWaitUntil =
    machineState === 'validatingCommitment' ||
    machineState === 'fetchingCommitmentAge' ||
    machineState === 'commitmentCooldown' ||
    machineState === 'checkingAllowance' ||
    machineState === 'approvingToken' ||
    machineState === 'waitingForApproval'
      ? registerReadyTimestamp
      : undefined
  const isSuccess = machineState === 'success'
  const isRegistering = isInProgressState(machineState)
  const isEthAddressRetryAhead = useSelector(actor, isRunAtEthAddressRetry)
  // Any run the modal can still act on, a failed one included: its steps
  // carry the retry.
  const hasActiveRun = machineState !== 'idle' && machineState !== 'success'
  // The wallet the run belongs to, while stopping it still protects something:
  // any live stage, a failure included, since its retry would carry on with
  // that wallet's signer.
  const suspendableRunOwner = useSelector(actor, (state) =>
    state.value === 'idle' || state.value === 'success'
      ? undefined
      : (state.context.ownerAddress ?? state.context.accountAddress),
  )

  // Read existing allowance for the chosen token so we can omit the approval
  // step entirely when the user has already approved enough.
  const allowanceQuery = useReadContract({
    address: savedParams?.tokenAddress,
    abi: erc20Abi,
    functionName: 'allowance',
    args:
      connection.address && savedParams
        ? [connection.address as Address, ethRegistrar]
        : undefined,
    query: {
      enabled: Boolean(savedParams && connection.address),
      // The app default keeps reads for an hour. An allowance read before an
      // approve would then outlive it, listing the approve step again.
      staleTime: 0,
    },
  })
  const needsApproval =
    !savedParams ||
    allowanceQuery.data === undefined ||
    allowanceQuery.data < savedParams.tokenPrice
  const { refetch: refetchAllowance } = allowanceQuery
  const showApprovalStep = approvalPlanned ?? needsApproval

  const runResolverChoice = useSelector(
    actor,
    (state) => state.context.resolverChoice,
  )
  // A run under way keeps its own resolver, whatever the page now selects.
  const activeChoice = activeResolverChoice({
    isRunActive: machineState !== 'idle',
    runChoice: runResolverChoice,
    // Only the address read and estimates use this; an unresolved choice cannot start.
    pageChoice: resolverChoice ?? WALLET_RESOLVER_CHOICE,
  })
  // The wallet's resolver lives at a fixed address. Code there means an earlier
  // registration deployed it, and this one reuses it.
  const walletResolverAddress = connection.address
    ? registrationResolverAddress({
        choice: activeChoice,
        chainId,
        wallet: connection.address,
      })
    : undefined
  const deploySalt = deploySaltFor(activeChoice)
  const walletResolverQuery = useBytecode({
    address: walletResolverAddress,
    chainId,
    // Deployed by the previous registration on this page, so a cached "no
    // code" would list the deploy step again.
    query: { staleTime: 0 },
  })
  // Judged as the machine's own check judges it, and only on a read that
  // succeeded: a pending or failed one says nothing either way, and listing the
  // step then would estimate a deploy against a resolver that may exist.
  const shouldDeployResolver =
    walletResolverQuery.isSuccess && !hasDeployedCode(walletResolverQuery.data)
  const { refetch: refetchWalletResolver } = walletResolverQuery
  const showResolverDeployStep = isResolverDeployPlanned ?? shouldDeployResolver
  // Not `!shouldDeployResolver`: a pending or failed read says nothing either way.
  const isWalletResolverDeployed =
    walletResolverQuery.isSuccess && hasDeployedCode(walletResolverQuery.data)
  const walletResolverCode = toInheritedResolverCodeRead(walletResolverQuery)
  const isEthAddressBundled = isEthAddressInRegisterBundle(
    shouldBundleSetup,
    resumed,
  )

  const handleProceed = useCallback(async () => {
    // A resumed run reads the chain before it takes a retry: a commit that was
    // never sent only fails its check after several seconds. A click landing in
    // that window waits for the verdict instead of being dropped, so Start on
    // that commit step puts the prompt back up. Only then — every other click
    // resolves from the state already in hand, in the same tick.
    if (CHECKING_CHAIN_STATES.has(String(actor.getSnapshot().value))) {
      await waitFor(
        actor,
        (snapshot) => !CHECKING_CHAIN_STATES.has(String(snapshot.value)),
      ).catch(() => null)
    }
    // Read the state now, not the snapshot the wait resolved with: several
    // clicks can be waiting on the same verdict, and only the first may retry.
    // A later one would retire the transaction that retry just started.
    if (actor.getSnapshot().value !== 'error') return
    // Only the failed attempt is retired. The machine resumes from that step,
    // so clearing every transaction would send steps that already landed back
    // to "Not Started". A timed-out bundle stays: the retry waits on it.
    for (const id of Object.values(REGISTRATION_TX_IDS)) {
      if (
        transactionManager.getTransaction(id)?.getSnapshot().context.error &&
        !transactionManager.hasTimedOutBundle(id)
      )
        transactionManager.cancelTransaction(id)
    }
    analytics.current?.retry()
    actor.send({ type: 'RETRY' })
  }, [actor])

  const handleStart = useCallback(async () => {
    if (!publicClient || !connection.address || !savedParams) {
      throw new Error(
        'Missing required parameters - publicClient, connection.address, or savedParams',
      )
    }

    const currentState = actor.getSnapshot().value

    // The accepted setup bundle timed out and may still land. Starting over
    // would pay for it again under a new commitment, so wait on it instead.
    if (
      currentState === 'error' &&
      transactionManager.hasTimedOutBundle(REGISTRATION_TX_IDS.setupBundle)
    ) {
      return handleProceed()
    }

    // Already under way (e.g. resumed after a reload): starting over would
    // cancel it, discard its record and pay for a second commitment.
    if (isInProgressState(currentState)) return

    // Only a fresh run takes the page's choice; the exits above keep the run's own.
    if (resolverChoice === null) {
      throw new Error(
        "The resolver chosen for this name can't be used right now. Close this and check the resolver before you start.",
      )
    }

    // Reset machine to idle if it's not already (e.g. after modal was closed on error)
    if (currentState !== 'idle') {
      actor.send({ type: 'CANCEL' })
    }
    setResumed(null)

    const pendingAnalytics = createRegistrationAnalytics(
      chainId,
      undefined,
      analyticsFlowId,
      name,
    )
    const walletClient = await getAppWalletClient(config, {
      account: connection.address,
    })

    if (!walletClient) {
      throw new Error('Failed to get wallet client')
    }

    // Read now, not from the cache: an approve from an earlier run on this page
    // may have landed since.
    const [{ data: allowance }, walletResolverRead] = await Promise.all([
      refetchAllowance(),
      refetchWalletResolver(),
    ])
    // The machine reads the same code before it deploys. Without an answer
    // here the step list can't match what it does, and its own read would
    // most likely fail the same way.
    if (!walletResolverRead.isSuccess) {
      throw new Error("Failed to check the wallet's resolver")
    }
    setApprovalPlanned(
      allowance === undefined || allowance < savedParams.tokenPrice,
    )
    setIsResolverDeployPlanned(!hasDeployedCode(walletResolverRead.data))
    setIsSetupBundled(canBatchAtomically)

    transactionManager.clear()

    const signer = createEOASigner(walletClient)

    analyticsSubscription.current?.unsubscribe()
    analytics.current = pendingAnalytics
    analyticsSubscription.current = subscribeRegistrationAnalytics(
      actor,
      pendingAnalytics,
    )
    analytics.current.start(false)
    actor.send({
      type: 'START_REGISTRATION',
      onRegistrationQueued: (txId, verification) => {
        observeQueuedRegistrationReceipt(
          txId,
          pendingAnalytics,
          verification ??
            getRegistrationVerification(actor.getSnapshot().context),
        )
      },
      referrer: normalizeReferrer(referrer, ENS_LABS_REFERRER),
      name,
      duration: BigInt(duration),
      token: savedParams.tokenSymbol,
      // On Sepolia the symbol alone resolves to Circle USDC, not the shown MockUSDC.
      paymentTokenAddress: savedParams.tokenAddress,
      price: savedParams.tokenPrice,
      signer,
      accountAddress: connection.address,
      publicClient,
      canBatchAtomically,
      shouldSetEthAddress: true,
      resolverChoice,
    })
  }, [
    resolverChoice,
    actor,
    name,
    duration,
    referrer,
    publicClient,
    connection,
    config,
    savedParams,
    refetchAllowance,
    refetchWalletResolver,
    canBatchAtomically,
    handleProceed,
    analyticsFlowId,
  ])

  const handleDone = useCallback(() => {
    closeModal()
    clearTransaction()
  }, [closeModal, clearTransaction])

  const registerStep: Transaction = useMemo(
    () => ({
      id: REGISTRATION_TX_IDS.register,
      title: 'Register name',
      transactionName: `Register ${name}`,
      ...(isEthAddressBundled
        ? { steps: ['Register name', 'Set ETH address'] }
        : {}),
      // Known once commitment + resolver exist; gas cap covers the commitment-age
      // window where live estimateGas reverts, and a bundled ETH address with it.
      intent: {
        prepare:
          commitment && resolverAddress && connection.address && savedParams
            ? ({ walletClient }) =>
                toEoaCustomIntent({
                  from: walletClient.account.address,
                  ...encodeRegisterCall({
                    name,
                    referrer: registrationReferrer,
                    owner: connection.address as Address,
                    secret: commitment.secret,
                    duration: BigInt(duration),
                    paymentToken: savedParams.tokenAddress,
                    resolverAddress,
                    registrarAddress: ethRegistrar,
                  }),
                  chainId,
                  gas: 500_000n,
                })
            : undefined,
      },
      onStart: handleProceed,
      // Unbundled, the ETH address step still follows it.
      onDone: isEthAddressBundled ? handleDone : handleProceed,
      waitUntil: registerWaitUntil,
    }),
    [
      name,
      duration,
      connection.address,
      savedParams,
      commitment,
      registrationReferrer,
      resolverAddress,
      isEthAddressBundled,
      registerWaitUntil,
      handleProceed,
      handleDone,
    ],
  )

  const ethAddressSteps: readonly Transaction[] = useMemo(
    () =>
      isEthAddressBundled
        ? []
        : [
            buildEthAddressStep({
              name,
              owner: connection.address as Address | undefined,
              resolverAddress: walletResolverAddress,
              isResolverDeployed: isWalletResolverDeployed,
              onProceed: handleProceed,
              onDone: handleDone,
            }),
          ],
    [
      isEthAddressBundled,
      name,
      connection.address,
      walletResolverAddress,
      isWalletResolverDeployed,
      handleProceed,
      handleDone,
    ],
  )

  // The approval a bundled setup carries, described for its step.
  const setupBundleApproval = useMemo(
    () =>
      showApprovalStep
        ? {
            tokenSymbol: savedParams?.tokenSymbol ?? 'token',
            payment: savedParams
              ? {
                  token: savedParams.tokenAddress,
                  amount: savedParams.tokenPrice,
                }
              : undefined,
          }
        : undefined,
    [showApprovalStep, savedParams],
  )

  const transactions: Transaction[] = useMemo(() => {
    // A resumed run deployed its resolver in the earlier session: listing that
    // step would show it "Not Started", and its Start would begin a second
    // registration. The commit step stays until the commitment is on-chain.
    // The record holds a commitment from before the commit prompt opens, so a
    // run interrupted at that prompt never sent it (see
    // `assessRegistrationResume`).
    const isSetupAhead = !resumed?.commitmentOnChain
    if (shouldBundleSetup && isSetupAhead) {
      return [
        buildSetupBundleStep({
          name,
          owner: connection.address as Address | undefined,
          deploy: !resumed && showResolverDeployStep,
          deploySalt,
          approval: setupBundleApproval,
          resumed: Boolean(resumed),
          onStart: handleStart,
          onProceed: handleProceed,
        }),
        registerStep,
        ...ethAddressSteps,
      ]
    }

    const steps: Transaction[] = buildSetupSteps({
      name,
      owner: connection.address as Address | undefined,
      deploy: !resumed && showResolverDeployStep,
      deploySalt,
      commit: isSetupAhead,
      resumed: Boolean(resumed),
      onStart: handleStart,
      onProceed: handleProceed,
    })

    if (showApprovalStep) {
      steps.push({
        id: REGISTRATION_TX_IDS.approve,
        title: 'Approve payment',
        transactionName: `Approve ${savedParams?.tokenSymbol ?? 'token'} for registration`,
        // A plain ERC-20 approval of the payment token to the registrar — known
        // upfront (no dependency on an earlier step), so the modal can estimate
        // it the moment it opens. approve gas is amount-independent, so the
        // estimate holds even if the submitted allowance differs slightly.
        intent: {
          prepare: savedParams
            ? ({ walletClient }) =>
                buildApproveIntent({
                  from: walletClient.account.address,
                  token: savedParams.tokenAddress,
                  spender: ethRegistrar,
                  amount: savedParams.tokenPrice,
                  chainId,
                })
            : undefined,
        },
        onStart: handleProceed,
        onDone: handleProceed,
      })
    }

    steps.push(registerStep, ...ethAddressSteps)

    return steps
  }, [
    name,
    connection.address,
    savedParams,
    resumed,
    shouldBundleSetup,
    showResolverDeployStep,
    deploySalt,
    showApprovalStep,
    setupBundleApproval,
    registerStep,
    ethAddressSteps,
    handleStart,
    handleProceed,
  ])

  const startFlow = (selectedTokenAddress: Address, tokenPrice: bigint) => {
    const tokenInfo = getTokenMetadataWithAddress(selectedTokenAddress)
    setSavedParams({
      tokenSymbol: tokenInfo.symbol,
      tokenAddress: selectedTokenAddress,
      tokenPrice,
      tokenDecimals: tokenInfo.decimals,
    })
    // A new token re-keys the read on its own. The same token keeps the key, so
    // ask again: an earlier run on this page may have approved meanwhile.
    if (savedParams?.tokenAddress === selectedTokenAddress) {
      void refetchAllowance()
    }
    // An earlier run on this page may have deployed the resolver.
    void refetchWalletResolver()
  }

  /**
   * Re-enter a run interrupted by a reload. Returns false, touching nothing,
   * when a registration is already going on this page: the machine only takes
   * RESUME from idle, and the page state belongs to the live run.
   */
  const resumeFlow = useCallback(
    ({
      record,
      token,
      signer,
      commitmentOnChain,
      approvalNeeded,
    }: ResumableRun): boolean => {
      if (!publicClient || actor.getSnapshot().value !== 'idle') return false

      setSavedParams({
        tokenSymbol: token.symbol,
        tokenAddress: token.address,
        // What the user confirmed. The machine approves the LIVE price
        // (`checkingAllowance`), so a premium that decayed meanwhile is safe.
        tokenPrice: record.context.tokenPrice,
        tokenDecimals: token.decimals,
      })
      setResumed({
        commitmentOnChain,
        isRegisterSent: getResumeTarget(record) === 'verifyingRegistration',
      })
      setApprovalPlanned(approvalNeeded)
      setIsSetupBundled(canBatchAtomically)

      analyticsSubscription.current?.unsubscribe()
      const resumedAnalytics = createRegistrationAnalytics(
        chainId,
        undefined,
        analyticsFlowId,
        record.context.name,
      )
      analytics.current = resumedAnalytics
      analyticsSubscription.current = subscribeRegistrationAnalytics(
        actor,
        resumedAnalytics,
      )
      resumedAnalytics.start(true)
      if (record.context.registrationTxId) {
        observeQueuedRegistrationReceipt(
          record.context.registrationTxId,
          resumedAnalytics,
          getRegistrationVerification({
            ...actor.getSnapshot().context,
            ...record.context,
            signer,
            publicClient,
          }),
        )
      }
      actor.send({
        type: 'RESUME',
        stage: record.stage,
        context: record.context,
        deps: {
          signer,
          publicClient,
          canBatchAtomically,
          shouldSetEthAddress: true,
          onRegistrationQueued: (txId, verification) => {
            observeQueuedRegistrationReceipt(
              txId,
              resumedAnalytics,
              verification ??
                getRegistrationVerification(actor.getSnapshot().context),
            )
          },
        },
      })
      return true
    },
    [actor, publicClient, canBatchAtomically, analyticsFlowId],
  )

  const paid = savedParams
    ? formatPriceDisplay(savedParams.tokenPrice, savedParams.tokenDecimals)
    : undefined

  // Stop the run for a wallet that went away. Unlike a cancel, persistence
  // keeps its record, so the owner can resume it on reconnect.
  const suspendFlow = useCallback(() => {
    actor.send({ type: 'SUSPEND' })
    setResumed(null)
    setApprovalPlanned(null)
    setIsResolverDeployPlanned(null)
    setIsSetupBundled(null)
    closeModal()
    clearTransaction()
  }, [actor, closeModal, clearTransaction])

  const resetRegistration = useCallback(() => {
    actor.send({ type: 'CANCEL' })
    setResumed(null)
    setApprovalPlanned(null)
    setIsResolverDeployPlanned(null)
    setIsSetupBundled(null)
    closeModal()
    clearTransaction()
  }, [actor, closeModal, clearTransaction])

  useEffect(
    () => () => {
      const { value } = actor.getSnapshot()
      if (value === 'idle' || value === 'success') return
      for (const id of Object.values(REGISTRATION_TX_IDS)) {
        transactionManager.cancelTransaction(id)
      }
    },
    [actor],
  )

  return {
    transactions,
    actor,
    isRegistering,
    hasActiveRun,
    isEthAddressRetryAhead,
    isSuccess,
    selectedToken,
    paid,
    startFlow,
    resumeFlow,
    suspendableRunOwner,
    suspendFlow,
    resetRegistration,
    walletResolverAddress,
    walletResolverCode,
  }
}
