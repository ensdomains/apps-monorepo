import type {
  HcaBudgetBreakdown,
  L2BridgeEscrow,
} from '@ens-apps/smart-account'
import { normalizeReferrer } from '@ens-apps/utils/referrer'
import { getChainClock } from '@ens-apps/utils/time-travel/installChainClock'
import { fromResultAsync } from '@ens-apps/utils/xstate/neverthrow'
import { errAsync } from 'neverthrow'
import type { Address, Hash, Hex, PublicClient } from 'viem'
import { assign, fromPromise, setup } from 'xstate'
import {
  isUserRejectionError,
  SessionRefundCapExceededError,
  TransactionSubmissionError,
} from '../../errors/transaction.errors'
import type { HcaFundingApprovalCapability } from '../../helpers/hca-funding-approval'
import { isUpgradeDeclineError } from '../../helpers/wallet-errors.helpers'
import { transactionManager } from '../../providers/transactionManager'
import type { L2FundingSource, Signer } from '../../types/signer.types'
import { isRetryableSubmissionError } from '../retry-policy'
import type { TOKEN_SYMBOL } from './registration.actors'
import {
  checkResolverDeploymentActor,
  generateCommitmentActor,
  type PermitSignature,
  pollTransactionStatusActor,
  readEthAddressActor,
  readMinCommitmentAgeActor,
  readPaymentAuthorizationActor,
  resolveResolverDeploymentActor,
  submitApprovalActor,
  submitCommitmentActor,
  submitEoaSetupBundleActor,
  submitEthAddressActor,
  submitRegistrationActor,
  submitResolverDeploymentActor,
  validateCommitmentActor,
  verifyRegistrationActor,
} from './registration.actors'
import {
  type EthFunding,
  type PendingEthSwap,
  swapEthForUsdcActor,
} from './registration.eth.actors'
import {
  awaitL2BridgeActor,
  estimateHcaBudgetActor,
  type HcaSessionEnableParams,
  hcaRegistrarAddress,
  L2_BRIDGE_CLAIMABLE_MS,
  type L2BridgePayment,
  type PermitToken,
  type PermitValueBounds,
  type ReadL2BridgeEscrow,
  readHcaUsdcBalanceActor,
  readHcaUsdcBalanceAtLeastActor,
  signFundingPermitActor,
  submitFundingAndCommitActor,
  submitL2BridgeActor,
  submitRevealBatchActor,
  verifyHcaRegistrationActor,
} from './registration.hca.actors'
import {
  getResumeTarget,
  type PersistedRegistrationContext,
} from './registration.persistence'
import {
  getRegistrationVerification,
  type RegistrationVerification,
} from './registration.verification'

/** `Math.max` for bigints (no bigint overload on `Math.max`). */
const bigintMax = (a: bigint, b: bigint): bigint => (a > b ? a : b)

/**
 * Registration Machine
 *
 * Orchestrates the ENS registration flow for two signer modes:
 *
 * Pure-EOA (portal; old deployment — unchanged):
 * 1. Check for the wallet's resolver → deploy + wait if it has none →
 *    generate commitment → commit → wait. On a wallet that bundles atomically
 *    (`canBatchAtomically`), resolver + commit + approval go out as ONE
 *    EIP-5792 bundle instead (`submittingEoaSetupBundle`)
 * 2. Cooldown spine (fetch age → validate → cooldown), allowance → approve
 * 3. Register → wait → verify; with `shouldSetEthAddress`, the ETH address rides in a bundled register or follows it
 *
 * Standalone-HCA (manager; new deployment, user-paid USDC, NO gas sponsorship):
 * 1. `checkingHcaFunding` — read HCA USDC balance; skip permit when funded
 * 2. `signingFundingPermit` — EIP-2612 permit (wallet → HCA budget); normally
 *    the last wallet prompt (the 1st was the session authorization, signed in
 *    the app BEFORE the machine starts). Paid from an L2, `bridgingFromL2`
 *    instead: the wallet signs an intent there delivering the same shortfall
 *    to the HCA, and every later step is unchanged. Paid with ETH,
 *    `swappingEth` first: the wallet buys the USDC it is short on Uniswap,
 *    then signs the permit as usual
 * 3. `submittingSetupBundle` — ONE session-signed request: permit +
 *    transferFrom + commit; deploys the HCA lazily. A proven mainnet USDC
 *    permit incompatibility uses an explicitly approved exact allowance and
 *    an owner-signed setup intent; the reveal keeps its original session.
 * 4. Shared cooldown spine (against the standalone registrar)
 * 5. `submittingRhinestoneBundle` — price re-read + exact-ordered reveal batch
 *    (deployProxy? → approve → register(wallet) → setters → setNameWithHCA? →
 *    claimWithHCA?);
 *    session-signed, no wallet prompt
 * 6. Verify against the standalone registry
 *
 * Persistence lives outside the machine: `subscribeRegistrationPersistence`
 * (registration.persistence.ts) mirrors progress into a storage adapter, and an
 * interrupted run re-enters through the `RESUME` event on `idle`.
 */

type CommitmentData = {
  commitment: Hash
  secret: Hex
}

/** A replacement session for a run, from the host app's wallet prompt. */
export interface SessionReauthorization {
  /** The signer with the new session attached. */
  readonly signer: Signer
  /** The new session's authorization, attached to every leg from here on. */
  readonly hcaSessionEnable: HcaSessionEnableParams
}

/**
 * Authorize a new session whose gas-overhead cap allows at least
 * `minGasOverhead`, refunding in `refundToken` (default the deployment's USDC).
 * Costs one wallet signature; rejects when declined or unauthorizable.
 */
export type ReauthorizeSession = (request: {
  readonly minGasOverhead: bigint
  readonly refundToken?: Address
}) => Promise<SessionReauthorization>

/**
 * Re-authorizations allowed per run. A session is sized with headroom from
 * the very quote that outgrew the last one, so a second miss means fees are
 * moving faster than a prompt can follow; stop asking.
 */
const MAX_SESSION_REAUTHORIZATIONS = 2

/** The leg a re-authorization returns to. */
type SessionReauthTarget =
  | 'submittingSetupBundle'
  | 'submittingRhinestoneBundle'

/**
 * How long a funding permit must still be valid to be resent: it is checked
 * when the commit intent FILLS, not when it is submitted.
 */
const PERMIT_RESEND_MARGIN_SECONDS = 5n * 60n

/**
 * Whether the funding permit can no longer carry a commit. A re-authorization
 * can outlast it: Retry after a declined signature may come hours later, past
 * the permit's one-hour deadline.
 */
const isPermitStale = (permit: PermitSignature | undefined): boolean =>
  permit !== undefined &&
  permit.deadline <=
    BigInt(Math.floor(Date.now() / 1000)) + PERMIT_RESEND_MARGIN_SECONDS

/**
 * What funding the HCA tops it up by, as a permit or an L2 bridge: the
 * SHORTFALL, not the whole budget. The HCA keeps unspent budget from prior
 * registrations, so funding the full budget would re-fund that leftover every
 * time. `checkingHcaFunding` routes `balance >= budget` straight to the bundle,
 * so this is > 0; the clamp only guards a balance change since the read.
 */
const fundingShortfall = (context: RegistrationContext): bigint =>
  bigintMax(
    // biome-ignore lint/style/noNonNullAssertion: set by computingHcaBudget
    context.hcaBudget! - (context.hcaUsdcBalance ?? 0n),
    0n,
  )

/**
 * The last gate before the wallet signs for funding. Both bounds are on the
 * shortfall, not the budget, so the ceiling has the standing balance netted
 * off it the same way the amount does.
 *
 * `expectedMaximum` is absent only when the caller supplied `hcaBudget`
 * directly: there is no estimate to bound, and the figure came from the app
 * rather than from the orchestrator.
 */
const fundingBounds = (context: RegistrationContext): PermitValueBounds => ({
  ...(context.hcaBudgetBreakdown
    ? {
        expectedMaximum: bigintMax(
          context.hcaBudgetBreakdown.expectedMaximum -
            (context.hcaUsdcBalance ?? 0n),
          0n,
        ),
      }
    : {}),
  ...(context.displayedWalletDebit !== undefined
    ? { displayedValue: context.displayedWalletDebit }
    : {}),
})

/**
 * Whether `error` is a quote a new session would accept, and this run can
 * still ask for one.
 */
const canReauthorizeSession = (
  context: RegistrationContext,
  error: unknown,
): error is SessionRefundCapExceededError =>
  error instanceof SessionRefundCapExceededError &&
  error.isFixableByNewSession &&
  !!context.reauthorizeSession &&
  (context.sessionReauthorizations ?? 0) < MAX_SESSION_REAUTHORIZATIONS

/** Whether this run sends its pre-cooldown steps as one EOA bundle. */
const shouldBundleEoaSetup = (context: RegistrationContext): boolean =>
  context.signer?.type === 'eoa' && context.canBatchAtomically === true

/** Whether this pure-EOA run sets the name's ETH address. */
const shouldSetEthAddress = (context: RegistrationContext): boolean =>
  context.signer?.type === 'eoa' && context.shouldSetEthAddress === true

/** Whether the ETH address follows register as a step of its own, not inside a bundled register. */
const shouldSendEthAddressStep = (context: RegistrationContext): boolean =>
  shouldSetEthAddress(context) && !shouldBundleEoaSetup(context)

/**
 * Where a failed commit restarts. A bundled setup re-reads the resolver first,
 * so a retry never bundles a deploy that has since landed.
 */
const commitRetryTarget = (
  context: RegistrationContext,
): 'submittingSetupBundle' | 'checkingResolver' | 'preparingCommitment' => {
  if (context.signer?.type === 'rhinestone') return 'submittingSetupBundle'
  return shouldBundleEoaSetup(context)
    ? 'checkingResolver'
    : 'preparingCommitment'
}

// Fallback wait used when the machine can't read MIN_COMMITMENT_AGE from the
// registrar (e.g. RPC error). The production v2 ETHRegistrar is configured
// with MIN_COMMITMENT_AGE = 60s.
const COMMITMENT_WAIT_DURATION_MS = 60_000

/**
 * Fixed transaction IDs used by the registration machine.
 * These allow the TransactionModal to track each step by a predictable ID.
 */
/** An L2 bridge into the HCA that was sent and may not have settled yet. */
export type UnsettledL2Bridge = {
  /** Its orchestrator id. */
  readonly intentId: bigint
  /** Epoch ms past which its permit can no longer be claimed. */
  readonly claimableUntil: number
  /** The HCA balance it brings the account to, at least, once it fills. */
  readonly fundsHcaTo: bigint
  /** Where the bridge holds the payment until it is delivered, if it does. */
  readonly escrow?: L2BridgeEscrow
}

/** The L2 bridge transaction an ended run left running, for the next run. */
const carryPriorL2BridgeTx = (
  context: RegistrationContext,
): RegistrationContext['priorL2BridgeTx'] =>
  context.l2BridgeTxId === undefined
    ? context.priorL2BridgeTx
    : { txId: context.l2BridgeTxId, fundsHcaTo: context.hcaBudget ?? 0n }

export const REGISTRATION_TX_IDS = {
  deployResolver: 'tx-reg-deploy-resolver',
  l2Bridge: 'tx-reg-l2-bridge',
  commit: 'tx-reg-commit',
  approve: 'tx-reg-approve',
  /** Pure-EOA, atomic-batching wallet: resolver + commit + approve at once. */
  setupBundle: 'tx-reg-setup-bundle',
  register: 'tx-reg-register',
  setEthAddress: 'tx-reg-set-eth-address',
} as const

export type RegistrationContext = {
  // Account & client
  signer?: Signer
  /**
   * Owner wallet used for the EIP-2612 funding permit and, when explicitly
   * configured, a delegated-wallet approval fallback. On the HCA route: `owner = wallet`, `spender = HCA`,
   * `value = hcaBudget`. The permit + `transferFrom` pair is carried inside
   * the session-signed commit request. A compatible permit needs no ETH; the
   * explicit fallback approves USDC with wallet gas and owner-signs setup.
   * The machine retains `signer` for the session-signed reveal.
   */
  approvalSigner?: Signer
  /** Explicit consent capability for delegated-wallet USDC approval recovery. */
  readonly approvalFallback?: HcaFundingApprovalCapability
  /** Keep EOA payment approval ahead of resolver deployment and commitment. */
  approveBeforeCommit?: boolean
  /**
   * Pure-EOA: the wallet runs EIP-5792 bundles atomically, so everything
   * before the cooldown goes out as one confirmation. Fixed by the app when
   * the run starts (or resumes); ignored for any other signer.
   */
  canBatchAtomically?: boolean
  /** Pure-EOA: set the name's ETH address with register, or right after it. */
  shouldSetEthAddress?: boolean
  accountAddress?: Address
  ownerAddress?: Address // ENS name owner — the EOA on every signer path (eoa + rhinestone). The rhinestone smart-session UAP pins `register.owner == EOA` (see @ens-apps/smart-account providers/rhinestone/registration-policy.ts), so this MUST be the EOA for rhinestone flows or the userOp fails orchestrator simulation with `InvalidSignature()`. Defaults to `accountAddress` only as a legacy fallback for the now-removed "simple" account type.
  resolverOwnerAddress?: Address // Address to grant EACL roles to on the dedicated resolver. Must be the EOA that the resolver will see at write time after SCA→EOA unwrap; defaults to ownerAddress.
  publicClient?: PublicClient
  chainId: number

  // Registration params
  name: string
  duration: bigint
  readonly referrer?: Hex
  selectedToken: TOKEN_SYMBOL
  /** Token the caller showed; unset, `selectedToken` resolves via the manifest (MockUSDC on Sepolia). */
  readonly paymentTokenAddress?: Address
  tokenPrice: bigint
  /**
   * Standalone-HCA: USDC budget transferred wallet → HCA in the commit leg
   * (covers registration price + execution-cost refunds). Defaults to the
   * manifest's same-chain budget.
   */
  hcaBudget?: bigint
  /**
   * Standalone-HCA: how `hcaBudget` was derived (per-leg costs plus whether
   * they came from Rhinestone's quote or the clamped gas-limit fallback).
   * Absent when the caller supplied `hcaBudget` directly, since no estimate ran.
   */
  hcaBudgetBreakdown?: HcaBudgetBreakdown
  /**
   * Standalone-HCA: the HCA's USDC balance read in `checkingHcaFunding`. The
   * funding permit tops the HCA up to `hcaBudget`, so it must be signed for
   * `hcaBudget - hcaUsdcBalance` — signing for the full budget re-funds the
   * leftover from every prior registration and ratchets the HCA balance up.
   */
  hcaUsdcBalance?: bigint
  /**
   * Standalone-HCA: the USDC (6dp) debit the app showed the user at checkout,
   * i.e. `budget - hcaBalance` as quoted on the confirm screen.
   *
   * The machine re-quotes for real rather than trusting that figure (gas moves,
   * and the permit must fund the batch that actually fills), so this is a
   * CONSENT bound, not an input to the amount: a re-quote that lands materially
   * above what the user was shown refuses to prompt instead of quietly asking
   * them to approve more. Absent when checkout had no quote to show — the
   * independent ceiling still applies.
   */
  displayedWalletDebit?: bigint
  /**
   * Standalone-HCA: the session authorization (`enableData`).
   *
   * Present whenever a session exists, and attached to BOTH legs.
   * `HCAOwnerAndSessionValidator` keeps no session state and only accepts
   * session signatures that carry this proof (envelope mode 0x05); anything
   * else reverts `InvalidSessionData()`, which the router surfaces as an
   * opaque `UnclassifiedRevert`. The proof is reusable: the validator checks
   * only `validUntil` and the HCA's session nonce, which nothing increments
   * outside revocation.
   */
  hcaSessionEnable?: HcaSessionEnableParams
  /**
   * Standalone-HCA: funds the HCA from the wallet's USDC on an L2 instead of
   * with the permit. Runtime dep injected on START_REGISTRATION and RESUME;
   * only its chain id is persisted.
   */
  l2Funding?: L2FundingSource
  /** The L2 bridge's transaction, while `waitingForL2Bridge`. */
  l2BridgeTxId?: string
  /**
   * An ended run's L2 bridge transaction, still running when this run began.
   * Waited out before paying again, as it was sized for that run.
   */
  priorL2BridgeTx?: { txId: string; fundsHcaTo: bigint }
  /**
   * The L2 bridge, from submission until it settles, or for a prior run's,
   * until a balance read shows it landed. Persisted, so neither a retry nor a
   * resumed run pays again while it may still fill.
   */
  unsettledL2Bridge?: UnsettledL2Bridge
  /**
   * `unsettledL2Bridge` came from an abandoned run, sized for that run's
   * registration, so once it lands the balance is read again rather than
   * assumed to cover this one.
   */
  isL2BridgeFromPriorRun?: boolean
  /**
   * The balance a prior run's landed bridge guarantees, which
   * `checkingHcaFunding` waits to read before sizing another payment.
   */
  hcaBalanceFloor?: bigint
  /** USDC (6dp) checkout showed the L2 being charged, fee included. */
  displayedL2Charge?: bigint
  /**
   * Standalone-HCA: the wallet buys the USDC the permit needs with its ETH
   * first. Persisted, so a resumed run keeps paying with ETH.
   */
  ethFunding?: EthFunding
  /**
   * The wallet's ETH swap, from when it was sent until it confirmed.
   * Persisted, so a resumed run counts it instead of swapping again.
   */
  pendingEthSwap?: PendingEthSwap
  /**
   * Standalone-HCA: asks the host app for a new session when a leg's quoted
   * gas refund outgrows the current one's caps. Runtime dep injected on
   * START_REGISTRATION and RESUME, never persisted; absent, such a leg fails.
   */
  reauthorizeSession?: ReauthorizeSession
  /** The leg `reauthorizingSession` returns to. */
  sessionReauthTarget?: SessionReauthTarget
  /** The quoted gas overhead the replacement session must allow. */
  requiredGasOverhead?: bigint
  /** Re-authorizations this run has asked for. */
  sessionReauthorizations?: number
  /** Standalone-HCA: when set, the reveal batch also sets the primary name. */
  primaryName?: string

  // Flow state
  /** Bundled setup: whether the wallet's resolver already has code. */
  isResolverDeployed?: boolean
  resolverTxId?: string
  resolverSalt?: bigint
  resolverAddress?: Address
  commitment?: CommitmentData
  commitmentTxId?: string
  /**
   * Signed EIP-2612 FUNDING permit (standalone-HCA flow). Set in
   * `signingFundingPermit` and carried into the session-signed commit request
   * (permit + transferFrom pair). Absent on the pure-EOA path (which uses an
   * on-chain `approve`) and when the HCA balance already covers the budget.
   */
  permit?: PermitSignature
  approvalTxId?: string
  registrationTxId?: string
  ethAddressTxId?: string
  /**
   * The reveal intent's orchestrator id, reported by `onIntentSubmitted` the
   * moment the intent is accepted — BEFORE the fill resolves, because a tab
   * closed mid-fill is exactly when it is needed. Persisted: it is the only
   * handle a resumed run has for asking the orchestrator whether that intent
   * is still filling or definitively dead.
   */
  registrationIntentId?: bigint
  /** Observes an already-queued reveal independently of the registration actor. */
  readonly onRegistrationQueued?: (
    txId: string,
    verification?: RegistrationVerification,
  ) => void
  /**
   * Asks the orchestrator for an intent's status (`'FAILED'`, `'PENDING'`, …)
   * or null when inconclusive. Runtime dep injected on START_REGISTRATION and
   * RESUME, never persisted; absent, verification falls back to the blind
   * grace poll.
   */
  fetchRegistrationIntentStatus?: (
    intentId: bigint,
    signal?: AbortSignal,
  ) => Promise<string | null>
  /** Reads an earlier L2 payment's escrow; a runtime dep like the one above. */
  readL2BridgeEscrow?: ReadL2BridgeEscrow
  registerReadyTimestamp?: number
  registrationStartedAt?: number

  // Error state
  error?: Error
  /**
   * Set when the on-chain check finds the name registered to a DIFFERENT
   * address — two people registered the same name and this one lost the race.
   * Terminal: no retry can win the name back, so RETRY is refused and the app
   * shows the name as gone instead of resubmitting.
   */
  nameUnavailable?: boolean
  /**
   * The reveal failed at submission, so nothing reached the chain. Tells
   * `verifyingRegistration` to read the registry once — enough to spot a lost
   * race — instead of grace-polling for a transaction that never went out, and
   * to keep the submission error (a declined prompt, say) as the message.
   */
  revealSubmitFailed?: boolean
  /** The state to return to on RETRY — set when entering error state */
  retryTarget?:
    | 'computingHcaBudget'
    | 'checkingResolver'
    | 'submittingSetupBundle'
    | 'preparingCommitment'
    | 'signingFundingPermit'
    | 'approvingToken'
    | 'registeringDomain'
    | 'settingEthAddress'
    | 'submittingRhinestoneBundle'
    | 'reauthorizingSession'

  /**
   * Set by SUSPEND: the run was stopped because the wallet that owns it went
   * away, not cancelled. Only ever true in `idle`; START_REGISTRATION and
   * RESUME clear it.
   */
  suspended?: boolean
}

export type RegistrationEvent =
  | {
      type: 'START_REGISTRATION'
      approveBeforeCommit?: boolean
      /** See `RegistrationContext.canBatchAtomically`. */
      canBatchAtomically?: boolean
      /** See `RegistrationContext.shouldSetEthAddress`. */
      shouldSetEthAddress?: boolean
      name: string
      /** Duration in seconds */
      duration: bigint
      readonly referrer?: Hex
      token: TOKEN_SYMBOL
      /** See `RegistrationContext.paymentTokenAddress`. */
      readonly paymentTokenAddress?: Address
      price: bigint
      signer: Signer
      /**
       * Optional EOA signer used to sign the EIP-2612 FUNDING permit
       * (standalone-HCA flow). See `RegistrationContext.approvalSigner`. Omit
       * for pure-EOA flows (which use a plain on-chain `approve`).
       */
      approvalSigner?: Signer
      readonly approvalFallback?: HcaFundingApprovalCapability
      /** Standalone-HCA: USDC funding budget override. */
      hcaBudget?: bigint
      /**
       * Standalone-HCA: the USDC (6dp) wallet debit shown at checkout. See
       * `RegistrationContext.displayedWalletDebit` — the permit is refused
       * rather than signed when the re-quote lands materially above it.
       */
      displayedWalletDebit?: bigint
      /** Standalone-HCA: session-enable payload (omit once enabled). */
      hcaSessionEnable?: HcaSessionEnableParams
      /** Standalone-HCA: fund from an L2. See `RegistrationContext.l2Funding`. */
      l2Funding?: L2FundingSource
      /** See `RegistrationContext.displayedL2Charge`. */
      displayedL2Charge?: bigint
      /** Standalone-HCA: fund with ETH. See `RegistrationContext.ethFunding`. */
      ethFunding?: EthFunding
      /** An ETH swap an abandoned run sent; this run counts it before buying. */
      pendingEthSwap?: PendingEthSwap
      /**
       * A bridge an abandoned run sent that may not have settled yet; this run
       * waits for it before paying. See `isL2BridgeFromPriorRun`.
       */
      unsettledL2Bridge?: UnsettledL2Bridge
      /** Standalone-HCA: set the primary name in the reveal batch. */
      primaryName?: string
      /** Observes an already-queued reveal independently of the registration actor. */
      readonly onRegistrationQueued?: (
        txId: string,
        verification?: RegistrationVerification,
      ) => void
      /**
       * Orchestrator status lookup for the reveal intent (whose id arrives via
       * `INTENT_SUBMITTED` mid-flight), so `verifyingRegistration` can fail
       * fast on a dead intent instead of sitting out the whole grace poll.
       */
      fetchIntentStatus?: (
        intentId: bigint,
        signal?: AbortSignal,
      ) => Promise<string | null>
      /** See `RegistrationContext.readL2BridgeEscrow`. */
      readL2BridgeEscrow?: ReadL2BridgeEscrow
      /** See `RegistrationContext.reauthorizeSession`. */
      reauthorizeSession?: ReauthorizeSession
      accountAddress: Address
      ownerAddress?: Address // ENS name owner — the EOA on every signer path (eoa + rhinestone). The rhinestone smart-session UAP pins `register.owner == EOA`, so this MUST be the EOA for rhinestone flows or the userOp fails orchestrator simulation with `InvalidSignature()`. Defaults to `accountAddress` only as a legacy fallback for the now-removed "simple" account type.
      resolverOwnerAddress?: Address // EOA to grant EACL roles to on the dedicated resolver (must match the address the resolver checks at write time after SCA→EOA unwrap). Defaults to ownerAddress.
      publicClient: PublicClient
    }
  | {
      /**
       * Re-enter a registration that was interrupted (tab closed, reload).
       *
       * Carries the restored serializable context plus FRESHLY REBUILT runtime
       * deps — the machine never restores a persisted actor snapshot, because
       * XState v5 re-runs pending invoked promises on restore and would
       * re-submit an in-flight bundle. Routing (`getResumeTarget`) can only
       * reach states that read the chain before they write to it.
       */
      type: 'RESUME'
      /** The stage the run was persisted at; used only for routing. */
      stage: string
      context: PersistedRegistrationContext
      deps: {
        signer: Signer
        approveBeforeCommit?: boolean
        /** See `RegistrationContext.canBatchAtomically`. */
        canBatchAtomically?: boolean
        /** See `RegistrationContext.shouldSetEthAddress`. */
        shouldSetEthAddress?: boolean
        /** EOA that signs the EIP-2612 funding permit on the HCA path. */
        approvalSigner?: Signer
        readonly approvalFallback?: HcaFundingApprovalCapability
        publicClient: PublicClient
        /** Rebuilt from the app's session store, never persisted. */
        hcaSessionEnable?: HcaSessionEnableParams
        /** Rebuilt from the record's `l2FundingChainId`. */
        l2Funding?: L2FundingSource
        /** Observes an already-queued reveal independently of the registration actor. */
        readonly onRegistrationQueued?: (
          txId: string,
          verification?: RegistrationVerification,
        ) => void
        /**
         * Orchestrator status lookup for the persisted reveal intent, so a
         * resumed verification can fail fast on a dead intent instead of
         * sitting out the whole on-chain grace window.
         */
        fetchIntentStatus?: (
          intentId: bigint,
          signal?: AbortSignal,
        ) => Promise<string | null>
        /** See `RegistrationContext.readL2BridgeEscrow`. */
        readL2BridgeEscrow?: ReadL2BridgeEscrow
        /** See `RegistrationContext.reauthorizeSession`. */
        reauthorizeSession?: ReauthorizeSession
      }
    }
  | {
      /**
       * The warp transport accepted an intent and reported its orchestrator
       * id. Fired mid-flight (before the fill), from whatever state the
       * machine happens to be in — hence handled at the root.
       */
      type: 'INTENT_SUBMITTED'
      intentId: bigint
    }
  | {
      /** The L2 bridge's intent was accepted; see `unsettledL2Bridge`. */
      type: 'L2_BRIDGE_SUBMITTED'
      intentId: bigint
      /** The balance the bridge was sized to bring the HCA up to. */
      fundsHcaTo: bigint
      escrow?: L2BridgeEscrow
    }
  | {
      /** The wallet sent the ETH swap; see `pendingEthSwap`. */
      type: 'ETH_SWAP_SENT'
      swap: PendingEthSwap
    }
  | { type: 'RETRY' }
  | { type: 'CANCEL' }
  | {
      /**
       * Stop the run because the wallet that owns it is no longer the one
       * connected. Unlike CANCEL this is an interruption, not an abandonment:
       * the run goes back to `idle` so it can be RESUMEd later, and
       * persistence keeps its record exactly as closing the tab would.
       */
      type: 'SUSPEND'
    }

export type RegistrationInput = {
  chainId: number
}

export const registrationMachine = setup({
  types: {
    context: {} as RegistrationContext,
    events: {} as RegistrationEvent,
    input: {} as RegistrationInput,
  },

  actors: {
    estimateHcaBudget: fromResultAsync(
      (input: {
        name: string
        duration: bigint
        readonly referrer?: Hex
        publicClient: PublicClient
        chainId: number
        signer?: Signer
        sessionEnable?: HcaSessionEnableParams
        apiKey?: string
        primaryName?: string
        paymentToken?: Address
      }) => {
        return estimateHcaBudgetActor(input)
      },
    ),
    readHcaUsdcBalance: fromResultAsync(
      (
        input: {
          hca: Address
          publicClient: PublicClient
          chainId: number
          token?: Address
          atLeast?: bigint
        },
        { signal }: { signal: AbortSignal },
      ) => {
        const { atLeast } = input
        return atLeast === undefined
          ? readHcaUsdcBalanceActor(input)
          : readHcaUsdcBalanceAtLeastActor({ ...input, atLeast, signal })
      },
    ),
    signFundingPermit: fromResultAsync(
      (input: {
        wallet: Address
        hca: Address
        value: bigint
        approvalSigner: Signer
        publicClient: PublicClient
        chainId: number
        bounds?: PermitValueBounds
        token?: PermitToken
      }) => {
        return signFundingPermitActor(input)
      },
    ),
    submitL2Bridge: fromResultAsync(
      (input: {
        hca: Address
        payment: L2BridgePayment
        signer: Signer
        publicClient: PublicClient
        id?: string
        onIntentSubmitted?: (intentId: bigint, escrow?: L2BridgeEscrow) => void
        paymentToken?: Address
      }) => {
        return submitL2BridgeActor(input)
      },
    ),
    awaitL2Bridge: fromResultAsync(
      (
        input: {
          intentId: bigint
          claimableUntil: number
          fetchIntentStatus?: (
            intentId: bigint,
            signal?: AbortSignal,
          ) => Promise<string | null>
          escrow?: L2BridgeEscrow
          readEscrow?: ReadL2BridgeEscrow
        },
        { signal }: { signal: AbortSignal },
      ) => awaitL2BridgeActor({ ...input, signal }),
    ),
    swapEthForUsdc: fromResultAsync(
      (
        input: Parameters<typeof swapEthForUsdcActor>[0],
        { signal }: { signal: AbortSignal },
      ) => swapEthForUsdcActor({ ...input, signal }),
    ),
    submitFundingAndCommit: fromResultAsync(
      (
        input: Parameters<typeof submitFundingAndCommitActor>[0],
        { signal }: { signal: AbortSignal },
      ) => {
        const close = () => input.approvalFallback?.onState?.({ kind: 'idle' })
        signal.addEventListener('abort', close, { once: true })
        const cleanup = () => signal.removeEventListener('abort', close)
        return submitFundingAndCommitActor({ ...input, signal })
          .andTee(cleanup)
          .orTee(cleanup)
      },
    ),
    submitRevealBatch: fromResultAsync(
      (input: {
        name: string
        wallet: Address
        hca: Address
        duration: bigint
        readonly referrer?: Hex
        secret: Hex
        sessionEnable?: HcaSessionEnableParams
        signer: Signer
        publicClient: PublicClient
        primaryName?: string
        id?: string
        onIntentSubmitted?: (intentId: bigint) => void
        readonly onRegistrationQueued?: (
          txId: string,
          verification?: RegistrationVerification,
        ) => void
        readonly verification?: RegistrationVerification
        paymentToken?: Address
      }) => {
        return submitRevealBatchActor(input).andTee((txId) =>
          input.onRegistrationQueued?.(txId, input.verification),
        )
      },
    ),
    checkResolverDeployment: fromResultAsync(
      (input: {
        owner: Address
        signer: Signer
        publicClient: PublicClient
      }) => {
        return checkResolverDeploymentActor(input)
      },
    ),
    deployResolver: fromResultAsync(
      (input: {
        name: string
        owner: Address
        signer: Signer
        publicClient: PublicClient
        id?: string
      }) => {
        return submitResolverDeploymentActor(input)
      },
    ),
    resolveResolverDeployment: fromResultAsync(
      (input: { txId: string; readonly chainId: number }) => {
        return resolveResolverDeploymentActor(input)
      },
    ),
    generateCommitment: fromResultAsync(
      ({
        name,
        owner,
        duration,
        referrer,
        publicClient,
        selectedToken,
        resolverAddress,
      }: {
        name: string
        owner: Address
        duration: bigint
        readonly referrer?: Hex
        publicClient: PublicClient
        selectedToken: TOKEN_SYMBOL
        resolverAddress: Address
      }) => {
        return generateCommitmentActor({
          name,
          owner,
          duration,
          referrer,
          publicClient,
          selectedToken,
          resolverAddress,
        })
      },
    ),
    submitCommitment: fromResultAsync(
      (input: {
        commitment: CommitmentData
        signer: Signer
        name: string
        duration: bigint
        publicClient: PublicClient
        id?: string
      }) => {
        return submitCommitmentActor(input)
      },
    ),
    submitEoaSetupBundle: fromResultAsync(
      (input: Parameters<typeof submitEoaSetupBundleActor>[0]) =>
        submitEoaSetupBundleActor(input),
    ),
    submitApproval: fromResultAsync(
      (input: {
        tokenPrice: bigint
        selectedToken: TOKEN_SYMBOL
        readonly paymentTokenAddress?: Address
        signer: Signer
        publicClient: PublicClient
        id?: string
      }) => {
        return submitApprovalActor(input)
      },
    ),
    submitRegistration: fromResultAsync(
      (input: {
        name: string
        commitment: CommitmentData
        signer: Signer
        duration: bigint
        readonly referrer?: Hex
        selectedToken: TOKEN_SYMBOL
        readonly paymentTokenAddress?: Address
        owner: Address
        publicClient: PublicClient
        resolverAddress: Address
        readonly shouldSetEthAddress?: boolean
        id?: string
        readonly onRegistrationQueued?: (
          txId: string,
          verification?: RegistrationVerification,
        ) => void
        readonly verification?: RegistrationVerification
      }) => {
        return submitRegistrationActor(input).andTee((txId) =>
          input.onRegistrationQueued?.(txId, input.verification),
        )
      },
    ),
    readEthAddress: fromResultAsync(
      ({
        owner,
        resolverAddress,
        publicClient,
        name,
      }: {
        readonly name: string
        readonly owner: Address | undefined
        readonly resolverAddress: Address | undefined
        readonly publicClient: PublicClient | undefined
      }) =>
        owner && resolverAddress && publicClient
          ? readEthAddressActor({ name, owner, resolverAddress, publicClient })
          : errAsync(new Error('The ETH address check has no resolver')),
    ),
    submitEthAddress: fromResultAsync(
      ({
        owner,
        resolverAddress,
        signer,
        publicClient,
        ...input
      }: {
        readonly name: string
        readonly owner: Address | undefined
        readonly resolverAddress: Address | undefined
        readonly signer: Signer | undefined
        readonly publicClient: PublicClient | undefined
        readonly id: string
      }) =>
        owner && resolverAddress && signer && publicClient
          ? submitEthAddressActor({
              ...input,
              owner,
              resolverAddress,
              signer,
              publicClient,
            })
          : errAsync(
              new Error('The ETH address step has no resolver or wallet'),
            ),
    ),
    pollTransactionStatus: fromResultAsync((input: { txId: string }) => {
      return pollTransactionStatusActor(input)
    }),
    reauthorizeSession: fromPromise(
      ({
        input,
      }: {
        input: {
          readonly reauthorize: ReauthorizeSession
          readonly minGasOverhead: bigint
          readonly refundToken?: Address
        }
      }) =>
        input.reauthorize({
          minGasOverhead: input.minGasOverhead,
          ...(input.refundToken ? { refundToken: input.refundToken } : {}),
        }),
    ),
    waitAfterCommitment: fromPromise(
      async ({
        input,
        signal,
      }: {
        input: { targetMs: number }
        signal: AbortSignal
      }) => {
        if (getChainClock()) {
          // Time-travel dev mode: poll Date.now() so a clock warp releases the
          // cooldown early. The chain clock patches Date.now() but NOT
          // setTimeout, so a single setTimeout would ignore the warp.
          const POLL_INTERVAL_MS = 250
          while (Date.now() < input.targetMs) {
            if (signal.aborted) return
            await new Promise<void>((resolve) =>
              setTimeout(resolve, POLL_INTERVAL_MS),
            )
          }
        } else {
          const delayMs = Math.max(0, input.targetMs - Date.now())
          await new Promise<void>((resolve) => setTimeout(resolve, delayMs))
        }
      },
    ),
    validateCommitment: fromResultAsync(
      (input: {
        commitment: CommitmentData
        publicClient: PublicClient
        registrarAddress?: Address
      }) => {
        return validateCommitmentActor(input)
      },
    ),
    readMinCommitmentAge: fromResultAsync(
      (input: { publicClient: PublicClient; registrarAddress?: Address }) => {
        return readMinCommitmentAgeActor(input)
      },
    ),
    readPaymentAuthorization: fromResultAsync(
      (input: {
        owner: Address
        name: string
        duration: bigint
        selectedToken: TOKEN_SYMBOL
        readonly paymentTokenAddress?: Address
        publicClient: PublicClient
      }) => {
        return readPaymentAuthorizationActor(input)
      },
    ),
    verifyRegistration: fromResultAsync(
      (
        input: {
          mode: 'eoa' | 'hca'
          name: string
          owner: Address
          hca: Address
          resolverAddress: Address
          publicClient: PublicClient
          commitment: Hash
          duration: bigint
          intentId?: bigint
          fetchIntentStatus?: (
            intentId: bigint,
            signal?: AbortSignal,
          ) => Promise<string | null>
          graceWindowMs?: number
        },
        // Both actors grace-poll for up to 30s; pass the actor's signal so
        // CANCEL stops the poll instead of leaving it running to term.
        { signal }: { signal: AbortSignal },
      ) => {
        // One machine state, two deployments: the HCA path verifies against
        // the standalone registry, the EOA path against the old deployment.
        return input.mode === 'hca'
          ? verifyHcaRegistrationActor({
              name: input.name,
              wallet: input.owner,
              hca: input.hca,
              publicClient: input.publicClient,
              commitment: input.commitment,
              duration: input.duration,
              intentId: input.intentId,
              fetchIntentStatus: input.fetchIntentStatus,
              graceWindowMs: input.graceWindowMs,
              signal,
            })
          : verifyRegistrationActor({ ...input, signal })
      },
    ),
  },

  guards: {
    isRhinestoneSigner: ({ context }) => context.signer?.type === 'rhinestone',
    shouldBundleEoaSetup: ({ context }) => shouldBundleEoaSetup(context),
    shouldSendEthAddressStep: ({ context }) =>
      shouldSendEthAddressStep(context),
    isL2Funded: ({ context }) =>
      context.signer?.type === 'rhinestone' && context.l2Funding !== undefined,
    isEthFunded: ({ context }) =>
      context.signer?.type === 'rhinestone' && context.ethFunding !== undefined,
    // A landed bridge kept for the balance read is not awaited again.
    hasPriorL2BridgeTx: ({ context }) => context.priorL2BridgeTx !== undefined,
    isHcaBudgetMissing: ({ context }) => context.hcaBudget === undefined,
    // Only a retry after the commit stage re-enters funding with a commitment.
    holdsCommitment: ({ context }) => context.commitment !== undefined,
    hasUnsettledL2Bridge: ({ context }) =>
      context.signer?.type === 'rhinestone' &&
      context.unsettledL2Bridge !== undefined &&
      context.hcaBalanceFloor === undefined,
  },

  actions: {
    logTransition: ({ context, event }) => {
      console.log('🔧 [REGISTRATION] State transition:', {
        event: event?.type,
        name: context.name,
        hasCommitment: !!context.commitment,
        commitmentTxId: context.commitmentTxId,
        approvalTxId: context.approvalTxId,
        registrationTxId: context.registrationTxId,
      })
    },

    /**
     * Rehydrate from a `RESUME` event: persisted fields verbatim, runtime deps
     * from the freshly rebuilt bag.
     *
     * Everything the flow can re-derive is explicitly cleared rather than
     * carried: a permit past its 1h deadline, a budget quoted at yesterday's
     * price and a balance read before the tab closed are each worse than no
     * value at all, because the states that consume them treat "present" as
     * "trustworthy".
     */
    applyResumeContext: assign(({ context, event }) => {
      if (event.type !== 'RESUME') return context

      // `signerType` exists only to pick the registrar when reading a record
      // back, and `l2FundingChainId` to rebuild the L2 source; the live deps
      // supersede both here.
      const {
        signerType: _signerType,
        l2FundingChainId: _l2FundingChainId,
        ...restored
      } = event.context

      return {
        ...context,
        ...restored,
        referrer: normalizeReferrer(restored.referrer),
        signer: event.deps.signer,
        approvalSigner: event.deps.approvalSigner,
        approvalFallback: event.deps.approvalFallback,
        approveBeforeCommit: event.deps.approveBeforeCommit,
        canBatchAtomically: event.deps.canBatchAtomically,
        shouldSetEthAddress: event.deps.shouldSetEthAddress,
        isResolverDeployed: undefined,
        publicClient: event.deps.publicClient,
        hcaSessionEnable: event.deps.hcaSessionEnable,
        l2Funding: event.deps.l2Funding,
        l2BridgeTxId: undefined,
        priorL2BridgeTx: carryPriorL2BridgeTx(context),
        fetchRegistrationIntentStatus: event.deps.fetchIntentStatus,
        readL2BridgeEscrow: event.deps.readL2BridgeEscrow,
        onRegistrationQueued: event.deps.onRegistrationQueued,
        reauthorizeSession: event.deps.reauthorizeSession,
        sessionReauthTarget: undefined,
        requiredGasOverhead: undefined,
        sessionReauthorizations: undefined,
        permit: undefined,
        hcaBudget: undefined,
        hcaBudgetBreakdown: undefined,
        hcaUsdcBalance: undefined,
        hcaBalanceFloor: undefined,
        error: undefined,
        retryTarget: undefined,
        suspended: undefined,
      }
    }),

    /** Drop a prior run's landed bridge once the balance read that waited on it is done. */
    settleLandedL2Bridge: assign(({ context }) =>
      context.hcaBalanceFloor === undefined
        ? {}
        : {
            hcaBalanceFloor: undefined,
            unsettledL2Bridge: undefined,
            isL2BridgeFromPriorRun: false,
          },
    ),

    /** Swap in the session `reauthorizingSession` obtained. */
    applySessionReauthorization: assign(({ context, event }) => {
      const output = (event as unknown as { output: SessionReauthorization })
        .output
      return {
        ...context,
        signer: output.signer,
        hcaSessionEnable: output.hcaSessionEnable,
        error: undefined,
        retryTarget: undefined,
        sessionReauthTarget: undefined,
        requiredGasOverhead: undefined,
      }
    }),

    clearRegisterReadyTimestamp: assign({
      registerReadyTimestamp: () => undefined,
    }),

    setFallbackRegisterReadyTimestamp: assign({
      registerReadyTimestamp: () => Date.now() + COMMITMENT_WAIT_DURATION_MS,
    }),

    logRegistrationDuration: ({ context }) => {
      if (
        !context.registrationStartedAt ||
        context.signer?.type !== 'rhinestone'
      ) {
        return
      }

      const totalMs = Date.now() - context.registrationStartedAt
      const totalSeconds = totalMs / 1000

      console.log('✅ [REGISTRATION] START_REGISTRATION elapsed:', {
        name: context.name,
        signerType: context.signer?.type,
        elapsedMs: totalMs,
        elapsedSeconds: Number(totalSeconds.toFixed(2)),
      })
    },

    logRegistrationFailureDuration: ({ context }) => {
      if (
        !context.registrationStartedAt ||
        context.signer?.type !== 'rhinestone'
      ) {
        return
      }

      const totalMs = Date.now() - context.registrationStartedAt
      const totalSeconds = totalMs / 1000

      console.error('❌ [REGISTRATION] START_REGISTRATION elapsed:', {
        name: context.name,
        signerType: context.signer?.type,
        elapsedMs: totalMs,
        elapsedSeconds: Number(totalSeconds.toFixed(2)),
        error: context.error?.message,
        errorName: context.error?.name,
      })
    },
  },
}).createMachine({
  id: 'registration',
  initial: 'idle',

  context: ({ input }) => ({
    signer: undefined,
    accountAddress: undefined,
    ownerAddress: undefined,
    resolverOwnerAddress: undefined,
    publicClient: undefined,
    chainId: input.chainId,
    name: '',
    duration: 0n,
    selectedToken: 'USDC',
    tokenPrice: 0n,
    registrationStartedAt: undefined,
    registerReadyTimestamp: undefined,
    resolverAddress: undefined,
    resolverTxId: undefined,
    resolverSalt: undefined,
  }),

  on: {
    // Arrives from the transport whenever the orchestrator accepts the reveal
    // intent — by then the machine has usually moved past the submitting
    // state, so the id is accepted from anywhere.
    INTENT_SUBMITTED: {
      actions: assign({
        registrationIntentId: ({ event }) => event.intentId,
      }),
    },
    L2_BRIDGE_SUBMITTED: {
      actions: assign({
        unsettledL2Bridge: ({ event }) => ({
          intentId: event.intentId,
          claimableUntil: Date.now() + L2_BRIDGE_CLAIMABLE_MS,
          fundsHcaTo: event.fundsHcaTo,
          ...(event.escrow ? { escrow: event.escrow } : {}),
        }),
        // A run waiting out an earlier run's bridge has sent none of its own.
        isL2BridgeFromPriorRun: ({ context }) =>
          context.priorL2BridgeTx !== undefined,
      }),
    },
    ETH_SWAP_SENT: {
      actions: assign({ pendingEthSwap: ({ event }) => event.swap }),
    },
    // Accepted from anywhere, since the owning wallet can go away at any point
    // of the run. Leaving the state stops whatever it had invoked, as closing
    // the tab would; the flow fields stay for the RESUME that picks it back up.
    SUSPEND: {
      target: '.idle',
      actions: assign({ suspended: () => true }),
    },
  },

  states: {
    idle: {
      on: {
        START_REGISTRATION: {
          target: 'settingUpRegistration',
          actions: [
            // Full-form assign: a function-typed context value inside the
            // property map below would be indistinguishable from a property
            // assigner, so TS drops the `event` inference.
            assign(({ event }) => ({
              fetchRegistrationIntentStatus: event.fetchIntentStatus,
              readL2BridgeEscrow: event.readL2BridgeEscrow,
              onRegistrationQueued: event.onRegistrationQueued,
              reauthorizeSession: event.reauthorizeSession,
            })),
            assign({
              name: ({ event }) => event.name,
              duration: ({ event }) => event.duration,
              referrer: ({ event }) => normalizeReferrer(event.referrer),
              selectedToken: ({ event }) => event.token,
              paymentTokenAddress: ({ event }) => event.paymentTokenAddress,
              tokenPrice: ({ event }) => event.price,
              signer: ({ event }) => event.signer,
              approvalSigner: ({ event }) => event.approvalSigner,
              approvalFallback: ({ event }) => event.approvalFallback,
              approveBeforeCommit: ({ event }) => event.approveBeforeCommit,
              canBatchAtomically: ({ event }) => event.canBatchAtomically,
              shouldSetEthAddress: ({ event }) => event.shouldSetEthAddress,
              isResolverDeployed: () => undefined,
              accountAddress: ({ event }) => event.accountAddress,
              registrationStartedAt: ({ event }) =>
                event.signer.type === 'rhinestone' ? Date.now() : undefined,
              ownerAddress: ({ event }) =>
                event.ownerAddress ?? event.accountAddress, // ENS name owner. Default to accountAddress if not provided
              resolverOwnerAddress: ({ event }) =>
                event.resolverOwnerAddress ??
                event.ownerAddress ??
                event.accountAddress, // EACL grantee for the dedicated resolver. Should be the EOA.
              publicClient: ({ event }) => event.publicClient,
              registerReadyTimestamp: () => undefined,
              hcaBudget: ({ event }) => event.hcaBudget,
              displayedWalletDebit: ({ event }) => event.displayedWalletDebit,
              hcaSessionEnable: ({ event }) => event.hcaSessionEnable,
              l2Funding: ({ event }) => event.l2Funding,
              l2BridgeTxId: () => undefined,
              priorL2BridgeTx: ({ context }) => carryPriorL2BridgeTx(context),
              unsettledL2Bridge: ({ event }) => event.unsettledL2Bridge,
              isL2BridgeFromPriorRun: ({ event }) =>
                event.unsettledL2Bridge !== undefined,
              hcaBalanceFloor: () => undefined,
              displayedL2Charge: ({ event }) => event.displayedL2Charge,
              ethFunding: ({ event }) => event.ethFunding,
              pendingEthSwap: ({ event }) => event.pendingEthSwap,
              primaryName: ({ event }) => event.primaryName,
              resolverAddress: () => undefined,
              resolverTxId: () => undefined,
              resolverSalt: () => undefined,
              commitment: () => undefined,
              commitmentTxId: () => undefined,
              permit: () => undefined,
              // Balance is re-read by `checkingHcaFunding` on every run, but
              // clear it so a stale value can never size a permit if some future
              // path reaches `signingFundingPermit` without the read.
              hcaUsdcBalance: () => undefined,
              approvalTxId: () => undefined,
              registrationTxId: () => undefined,
              ethAddressTxId: () => undefined,
              registrationIntentId: () => undefined,
              suspended: () => undefined,
              error: () => undefined,
              retryTarget: () => undefined,
              nameUnavailable: () => undefined,
              revealSubmitFailed: () => undefined,
              sessionReauthTarget: () => undefined,
              requiredGasOverhead: () => undefined,
              sessionReauthorizations: () => undefined,
            }),
          ],
        },

        // Re-enter an interrupted run. The target set is exactly
        // `ResumeTarget` — no `submitting*` and no `signingFundingPermit`, so
        // a resume can never re-send a request that may already be in flight.
        RESUME: [
          {
            guard: ({ event }) =>
              getResumeTarget(event) === 'verifyingRegistration',
            target: 'verifyingRegistration',
            actions: 'applyResumeContext',
          },
          {
            guard: ({ event }) =>
              getResumeTarget(event) === 'validatingCommitment',
            target: 'validatingCommitment',
            actions: 'applyResumeContext',
          },
          {
            target: 'settingUpRegistration',
            actions: 'applyResumeContext',
          },
        ],
      },
    },

    settingUpRegistration: {
      entry: ({ context }) => {
        console.log('📝 [REGISTRATION] Setup complete, context populated:', {
          hasPublicClient: !!context.publicClient,
          hasAccountAddress: !!context.accountAddress,
          hasSigner: !!context.signer,
          name: context.name,
        })
      },
      always: [
        {
          // Standalone-HCA: compute the funding budget at runtime, check
          // whether the HCA already holds enough USDC (skips the funding
          // permit), then fund+enable+commit in ONE session-signed request.
          // The session authorization was signed in the app before the machine
          // started.
          guard: 'isRhinestoneSigner',
          target: 'computingHcaBudget',
        },
        // Pure-EOA: an EOA can't batch, so the resolver (when the wallet has
        // none yet) and the commit go out as separate transactions.
        {
          guard: ({ context }) => context.approveBeforeCommit === true,
          target: 'checkingAllowance',
        },
        { target: 'checkingResolver' },
      ],
    },

    // Standalone-HCA: size the wallet→HCA funding permit at runtime from the
    // live registration price + Rhinestone-rail gas quote (commit + register
    // legs + 3% register buffer). A caller-supplied `hcaBudget` override wins.
    computingHcaBudget: {
      entry: ['logTransition'],
      always: [
        {
          guard: ({ context }) => context.hcaBudget !== undefined,
          target: 'checkingHcaFunding',
        },
      ],
      invoke: {
        src: 'estimateHcaBudget',
        input: ({ context }) => ({
          name: context.name,
          duration: context.duration,
          referrer: context.referrer,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
          chainId: context.chainId,
          signer: context.signer,
          sessionEnable: context.hcaSessionEnable,
          // Sizes the permit for the batch that will actually be submitted:
          // the primary-name opt-in adds a call to the reveal leg.
          primaryName: context.primaryName,
          paymentToken: context.paymentTokenAddress,
        }),
        onDone: {
          target: 'checkingHcaFunding',
          actions: assign({
            hcaBudget: ({ event }) =>
              (event.output as HcaBudgetBreakdown).total,
            hcaBudgetBreakdown: ({ event }) =>
              event.output as HcaBudgetBreakdown,
          }),
        },
        // On estimator failure, fail loudly rather than silently under/over-
        // funding — the permit amount must be correct.
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              retryTarget: () => 'computingHcaBudget' as const,
            }),
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    checkingHcaFunding: {
      entry: ['logTransition'],
      always: [
        // A resume drops the budget, and a retry can land here without one.
        { guard: 'isHcaBudgetMissing', target: 'computingHcaBudget' },
        { guard: 'hasPriorL2BridgeTx', target: 'awaitingPriorL2BridgeTx' },
      ],
      invoke: {
        src: 'readHcaUsdcBalance',
        input: ({ context }) => ({
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          hca: context.accountAddress!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
          chainId: context.chainId,
          token: context.paymentTokenAddress,
          atLeast: context.hcaBalanceFloor,
        }),
        onDone: [
          {
            // The HCA already holds enough USDC (e.g. leftover budget from a
            // prior registration) — no funding permit needed. 0 extra prompts.
            // With no permit the batch carries no enable call either, so it
            // takes the steady-state policy path (commit only), which is legal.
            guard: ({ context, event }) => {
              const balance = event.output as bigint
              // biome-ignore lint/style/noNonNullAssertion: set by computingHcaBudget
              return balance >= context.hcaBudget!
            },
            target: 'submittingSetupBundle',
            actions: [
              assign({
                hcaUsdcBalance: ({ event }) => event.output as bigint,
              }),
              'settleLandedL2Bridge',
            ],
          },
          {
            // A bridge already sent may still fill: settle it before paying again.
            guard: 'hasUnsettledL2Bridge',
            target: 'awaitingL2Bridge',
            actions: assign({
              hcaUsdcBalance: ({ event }) => event.output as bigint,
            }),
          },
          {
            // Paid from an L2: bridge the shortfall in instead of a permit.
            guard: 'isL2Funded',
            target: 'bridgingFromL2',
            actions: [
              assign({
                hcaUsdcBalance: ({ event }) => event.output as bigint,
              }),
              'settleLandedL2Bridge',
            ],
          },
          {
            // Paid with ETH: buy the USDC the permit needs first.
            guard: 'isEthFunded',
            target: 'swappingEth',
            actions: [
              assign({
                hcaUsdcBalance: ({ event }) => event.output as bigint,
              }),
              'settleLandedL2Bridge',
            ],
          },
          {
            target: 'signingFundingPermit',
            actions: [
              assign({
                hcaUsdcBalance: ({ event }) => event.output as bigint,
              }),
              'settleLandedL2Bridge',
            ],
          },
        ],
        // If the read fails, fall back to authorizing rather than blocking.
        // Treat the balance as 0 so the permit covers the FULL budget: an
        // over-large permit still registers (the surplus stays in the
        // user-owned HCA and is credited on the next run), whereas assuming a
        // balance we could not read risks an under-funded, reverting reveal.
        // An L2 bridge is sized the same way.
        onError: [
          {
            // Only waits on a bridge already paid, so it never over-asks.
            guard: 'hasUnsettledL2Bridge',
            target: 'awaitingL2Bridge',
            actions: assign({ hcaUsdcBalance: () => 0n }),
          },
          {
            // A commit already landed, so the HCA likely still holds the
            // register leg's funds: stop for Retry instead of over-asking.
            guard: 'holdsCommitment',
            target: 'error',
            actions: assign({
              error: ({ event }) => event.error as Error,
              retryTarget: () => 'signingFundingPermit' as const,
            }),
          },
          {
            guard: 'isL2Funded',
            target: 'bridgingFromL2',
            actions: [
              assign({ hcaUsdcBalance: () => 0n }),
              'settleLandedL2Bridge',
            ],
          },
          {
            guard: 'isEthFunded',
            target: 'swappingEth',
            actions: [
              assign({ hcaUsdcBalance: () => 0n }),
              'settleLandedL2Bridge',
            ],
          },
          {
            target: 'signingFundingPermit',
            actions: [
              assign({ hcaUsdcBalance: () => 0n }),
              'settleLandedL2Bridge',
            ],
          },
        ],
      },
      on: {
        CANCEL: 'idle',
      },
    },

    signingFundingPermit: {
      entry: ['logTransition'],
      invoke: {
        src: 'signFundingPermit',
        input: ({ context }) => ({
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          wallet: context.ownerAddress ?? context.accountAddress!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          hca: context.accountAddress!,
          value: fundingShortfall(context),
          // The funding permit MUST be signed by the wallet (EOA); the HCA
          // cannot produce an EIP-2612 signature for the wallet's balance.
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          approvalSigner: context.approvalSigner ?? context.signer!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
          chainId: context.chainId,
          bounds: fundingBounds(context),
          ...(context.paymentTokenAddress
            ? {
                token: {
                  address: context.paymentTokenAddress,
                  symbol: 'USDC',
                  decimals: 6,
                },
              }
            : {}),
        }),
        onDone: {
          target: 'submittingSetupBundle',
          actions: assign({
            permit: ({ event }) => event.output,
          }),
        },
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              retryTarget: () => 'signingFundingPermit' as const,
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Funding permit signing failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    bridgingFromL2: {
      entry: ['logTransition'],
      invoke: {
        src: 'submitL2Bridge',
        input: ({ context, self }) => {
          // It delivers at least the shortfall to this run's budget, even if
          // accepted after the run ended.
          const fundsHcaTo = context.hcaBudget ?? 0n
          return {
            // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
            hca: context.accountAddress!,
            payment: {
              // biome-ignore lint/style/noNonNullAssertion: guarded by isL2Funded
              source: context.l2Funding!,
              amount: fundingShortfall(context),
              bounds: fundingBounds(context),
              displayedCharge: context.displayedL2Charge,
            },
            // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
            signer: context.signer!,
            // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
            publicClient: context.publicClient!,
            id: REGISTRATION_TX_IDS.l2Bridge,
            onIntentSubmitted: (intentId: bigint, escrow?: L2BridgeEscrow) =>
              self.send({
                type: 'L2_BRIDGE_SUBMITTED',
                intentId,
                fundsHcaTo,
                escrow,
              }),
            paymentToken: context.paymentTokenAddress,
          }
        },
        onDone: {
          target: 'waitingForL2Bridge',
          actions: assign({ l2BridgeTxId: ({ event }) => event.output }),
        },
        // Refused before the wallet was asked; retried like the permit.
        onError: {
          target: 'error',
          actions: assign({
            error: ({ event }) => event.error as Error,
            retryTarget: () => 'signingFundingPermit' as const,
          }),
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    waitingForL2Bridge: {
      entry: ['logTransition'],
      invoke: {
        src: 'pollTransactionStatus',
        // biome-ignore lint/style/noNonNullAssertion: set by bridgingFromL2
        input: ({ context }) => ({ txId: context.l2BridgeTxId! }),
        // Filled, so the HCA holds the budget and commits as if it always had.
        // Not re-read: a lagging read would bridge the budget a second time.
        onDone: {
          target: 'submittingSetupBundle',
          actions: assign({
            l2BridgeTxId: () => undefined,
            unsettledL2Bridge: () => undefined,
          }),
        },
        // Retried like the permit. The intent id stays, so the retry settles
        // that bridge first: one reported failed may still fill.
        onError: {
          target: 'error',
          actions: assign({
            error: ({ event }) => event.error as Error,
            retryTarget: () => 'signingFundingPermit' as const,
            l2BridgeTxId: () => undefined,
          }),
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    // An ended run's bridge transaction is still running, and this run would
    // otherwise start its own under the same id and take the old one over.
    awaitingPriorL2BridgeTx: {
      entry: ['logTransition'],
      invoke: {
        src: 'pollTransactionStatus',
        // biome-ignore lint/style/noNonNullAssertion: guarded by hasPriorL2BridgeTx
        input: ({ context }) => ({ txId: context.priorL2BridgeTx!.txId }),
        // Filled, but sized for that run: read the balance it guarantees.
        onDone: {
          target: 'checkingHcaFunding',
          actions: assign({
            hcaBalanceFloor: ({ context }) =>
              context.priorL2BridgeTx?.fundsHcaTo,
            priorL2BridgeTx: () => undefined,
          }),
        },
        // Failed or gone; an intent it got accepted is in `unsettledL2Bridge`.
        onError: {
          target: 'checkingHcaFunding',
          actions: assign({ priorL2BridgeTx: () => undefined }),
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    // A bridge from an earlier attempt or tab: wait for the orchestrator's
    // verdict. Filled → commit as `waitingForL2Bridge` does; dead → pay anew.
    awaitingL2Bridge: {
      entry: ['logTransition'],
      invoke: {
        src: 'awaitL2Bridge',
        input: ({ context }) => ({
          // biome-ignore lint/style/noNonNullAssertion: guarded by hasUnsettledL2Bridge
          intentId: context.unsettledL2Bridge!.intentId,
          // biome-ignore lint/style/noNonNullAssertion: guarded by hasUnsettledL2Bridge
          claimableUntil: context.unsettledL2Bridge!.claimableUntil,
          fetchIntentStatus: context.fetchRegistrationIntentStatus,
          escrow: context.unsettledL2Bridge?.escrow,
          readEscrow: context.readL2BridgeEscrow,
        }),
        onDone: [
          {
            // This run's bridge, and still enough: a resumed run re-quotes the
            // budget, which may have grown since the bridge was sized.
            guard: ({ context, event }) =>
              event.output === 'landed' &&
              !context.isL2BridgeFromPriorRun &&
              // biome-ignore lint/style/noNonNullAssertion: guarded by hasUnsettledL2Bridge
              context.unsettledL2Bridge!.fundsHcaTo >= context.hcaBudget!,
            target: 'submittingSetupBundle',
            actions: assign({ unsettledL2Bridge: () => undefined }),
          },
          {
            // Sized for another registration or budget, so read again; but only
            // a read that shows the bridge, or a lagging one asks for it again.
            // The bridge stays until then, so a reload mid-read waits for it.
            guard: ({ event }) => event.output === 'landed',
            target: 'checkingHcaFunding',
            actions: assign({
              hcaBalanceFloor: ({ context }) =>
                context.unsettledL2Bridge?.fundsHcaTo,
            }),
          },
          {
            target: 'checkingHcaFunding',
            actions: assign({
              unsettledL2Bridge: () => undefined,
              isL2BridgeFromPriorRun: () => false,
            }),
          },
        ],
        onError: {
          target: 'error',
          actions: assign({
            error: ({ event }) => event.error as Error,
            retryTarget: () => 'signingFundingPermit' as const,
          }),
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    // Paid with ETH: the wallet buys the USDC it is short of the permit on
    // Uniswap, then signs the permit as if it had held the USDC all along.
    swappingEth: {
      entry: ['logTransition'],
      invoke: {
        src: 'swapEthForUsdc',
        input: ({ context, self }) => ({
          permitValue: fundingShortfall(context),
          funding: context.ethFunding,
          // The swap is the wallet's own transaction, like the permit.
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          approvalSigner: context.approvalSigner ?? context.signer!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
          pendingSwap: context.pendingEthSwap,
          onSwapSent: (swap: PendingEthSwap) =>
            self.send({ type: 'ETH_SWAP_SENT', swap }),
        }),
        onDone: {
          target: 'signingFundingPermit',
          actions: assign({ pendingEthSwap: () => undefined }),
        },
        // Retried like the permit: the wallet's USDC is read again, so a swap
        // that landed is counted rather than bought twice.
        onError: {
          target: 'error',
          actions: assign({
            error: ({ event }) => event.error as Error,
            retryTarget: () => 'signingFundingPermit' as const,
          }),
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    submittingSetupBundle: {
      entry: ['logTransition'],
      invoke: {
        src: 'submitFundingAndCommit',
        input: ({ context }) => ({
          name: context.name,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          wallet: context.ownerAddress ?? context.accountAddress!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          hca: context.accountAddress!,
          duration: context.duration,
          referrer: context.referrer,
          permit: context.permit,
          approvalFallback:
            context.approvalFallback &&
            context.approvalSigner?.type === 'eoa' &&
            context.hcaBudget !== undefined
              ? {
                  ...context.approvalFallback,
                  walletClient: context.approvalSigner.walletClient,
                  targetBalance: context.hcaBudget,
                }
              : undefined,
          // Always attach the proof: the validator rejects any session
          // signature without it (see `hcaSessionEnable`). It costs no wallet
          // prompt, since it is rebuilt from the stored authorization.
          sessionEnable: context.hcaSessionEnable,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          signer: context.signer!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
          id: REGISTRATION_TX_IDS.commit,
          paymentToken: context.paymentTokenAddress,
        }),
        onDone: {
          target: 'waitingForCommitment',
          actions: assign({
            resolverAddress: ({ event }) => event.output.resolverAddress,
            commitment: ({ event }) => event.output.commitment,
            commitmentTxId: ({ event }) => event.output.txId,
          }),
        },
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              retryTarget: () => 'submittingSetupBundle' as const,
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Funding+commit request failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    // The wallet's resolver sits at a fixed address, so only its first
    // registration deploys it; every later one goes straight to the commit.
    checkingResolver: {
      entry: ['logTransition'],
      invoke: {
        src: 'checkResolverDeployment',
        input: ({ context }) => ({
          owner:
            context.resolverOwnerAddress ??
            context.ownerAddress ??
            // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
            context.accountAddress!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          signer: context.signer!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
        }),
        onDone: [
          {
            guard: ({ event }) => event.output.deployed,
            target: 'preparingCommitment',
            actions: assign({
              resolverAddress: ({ event }) => event.output.resolverAddress,
              isResolverDeployed: () => true,
            }),
          },
          // The resolver's address is fixed, so the commitment can name it
          // before the bundle that deploys it lands.
          {
            guard: 'shouldBundleEoaSetup',
            target: 'preparingCommitment',
            actions: assign({
              resolverAddress: ({ event }) => event.output.resolverAddress,
              isResolverDeployed: () => false,
            }),
          },
          { target: 'deployingResolver' },
        ],
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              retryTarget: () => 'checkingResolver' as const,
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Resolver check failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    deployingResolver: {
      entry: ['logTransition'],
      invoke: {
        src: 'deployResolver',
        input: ({ context }) => ({
          name: context.name,
          // Resolver init grants EACL roles to this address. The dedicated
          // resolver unwraps SCA→EOA at write time, so the grantee must be the
          // EOA (not the SCA) or `setText`/etc. will revert with
          // EACUnauthorizedAccountRoles. See discussion in this file's history.
          owner:
            context.resolverOwnerAddress ??
            context.ownerAddress ??
            // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
            context.accountAddress!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          signer: context.signer!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
          id: REGISTRATION_TX_IDS.deployResolver,
        }),
        onDone: {
          target: 'waitingForResolverDeployment',
          actions: assign({
            resolverTxId: ({ event }) => event.output.txId,
            resolverSalt: ({ event }) => event.output.salt,
          }),
        },
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              // A deploy that landed anyway can't be sent again: the address
              // is fixed, so a repeat reverts. Check first.
              retryTarget: () => 'checkingResolver' as const,
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Resolver deployment submission failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    waitingForResolverDeployment: {
      entry: ['logTransition'],
      invoke: {
        src: 'resolveResolverDeployment',
        input: ({ context }) => ({
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          txId: context.resolverTxId!,
          chainId: context.chainId,
        }),
        onDone: {
          target: 'preparingCommitment',
          actions: assign({
            resolverAddress: ({ event }) => event.output.resolverAddress,
          }),
        },
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              // A deploy that landed anyway can't be sent again: the address
              // is fixed, so a repeat reverts. Check first.
              retryTarget: () => 'checkingResolver' as const,
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Resolver deployment failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    preparingCommitment: {
      entry: ['logTransition'],
      invoke: {
        src: 'generateCommitment',
        input: ({ context }) => {
          console.log('🔍 [REGISTRATION] preparingCommitment invoke input:', {
            hasPublicClient: !!context.publicClient,
            hasAccountAddress: !!context.accountAddress,
            name: context.name,
          })

          return {
            name: context.name,
            // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
            owner: context.ownerAddress ?? context.accountAddress!,
            duration: context.duration,
            referrer: context.referrer,
            // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
            publicClient: context.publicClient!,
            selectedToken: context.selectedToken,
            // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
            resolverAddress: context.resolverAddress!,
          }
        },
        onDone: [
          {
            guard: 'shouldBundleEoaSetup',
            target: 'submittingEoaSetupBundle',
            actions: assign({
              commitment: ({ event }) => event.output,
            }),
          },
          {
            target: 'committingTransaction',
            actions: assign({
              commitment: ({ event }) => event.output,
            }),
          },
        ],
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              // Nothing was committed and `commitment` is still unset, so the
              // retry has to regenerate it here. Targeting the commit itself
              // would submit `undefined` and throw.
              retryTarget: () => 'preparingCommitment' as const,
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Commitment preparation failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    committingTransaction: {
      entry: ['logTransition'],
      invoke: {
        src: 'submitCommitment',
        input: ({ context }) => ({
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          commitment: context.commitment!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          signer: context.signer!,
          name: context.name,
          duration: context.duration,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
          id: REGISTRATION_TX_IDS.commit,
        }),
        onDone: {
          target: 'waitingForCommitment',
          actions: assign({
            commitmentTxId: ({ event }) => event.output,
          }),
        },
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              retryTarget: () => 'preparingCommitment' as const,
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Commitment submission failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    // Resolver (first registration only) + commit + approval (when short) as
    // ONE atomic bundle. Then the ordinary EOA spine takes over: wait for the
    // commit, cool down, and `checkingAllowance` finds the approval in place.
    submittingEoaSetupBundle: {
      entry: ['logTransition'],
      invoke: {
        src: 'submitEoaSetupBundle',
        input: ({ context }) => ({
          name: context.name,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          commitment: context.commitment!,
          resolverOwner:
            context.resolverOwnerAddress ??
            context.ownerAddress ??
            // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
            context.accountAddress!,
          shouldDeployResolver: context.isResolverDeployed === false,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          owner: context.ownerAddress ?? context.accountAddress!,
          duration: context.duration,
          selectedToken: context.selectedToken,
          paymentTokenAddress: context.paymentTokenAddress,
          tokenPrice: context.tokenPrice,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          signer: context.signer!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
          id: REGISTRATION_TX_IDS.setupBundle,
        }),
        onDone: {
          target: 'waitingForCommitment',
          actions: assign({
            commitmentTxId: ({ event }) => event.output.txId,
            tokenPrice: ({ context, event }) =>
              event.output.approvedPrice ?? context.tokenPrice,
          }),
        },
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              // Re-read the resolver: a retry must not bundle a deploy that
              // has since landed, or the whole bundle reverts.
              retryTarget: () => 'checkingResolver' as const,
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Setup bundle submission failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    waitingForCommitment: {
      entry: ['logTransition'],
      invoke: {
        src: 'pollTransactionStatus',
        // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
        input: ({ context }) => ({ txId: context.commitmentTxId! }),
        onDone: {
          target: 'fetchingCommitmentAge',
        },
        // Receipt polling can fail (timeout / lost tx actor) even after the
        // commitment lands on-chain — especially for the HCA bundle, where the
        // commit is one call inside `submittingSetupBundle`. Don't surface a
        // false failure and resubmit a standalone `commit` (the registrar
        // rejects an already-recorded commitment, stranding the user in
        // `error`). Instead verify on-chain via `validatingCommitment`: if
        // `commitmentAt` is set we continue, otherwise that state's retry
        // resubmits the correct (signer-aware) commit path.
        onError: [
          // The quoted refund outgrew the session's caps, so the commit was
          // refused before signing. A session sized from that quote accepts it.
          {
            guard: ({ context, event }) =>
              canReauthorizeSession(context, event.error),
            target: 'reauthorizingSession',
            actions: assign({
              error: ({ event }) => event.error as Error,
              sessionReauthTarget: () => 'submittingSetupBundle' as const,
              requiredGasOverhead: ({ event }) =>
                (event.error as SessionRefundCapExceededError)
                  .requiredGasOverhead,
              sessionReauthorizations: ({ context }) =>
                (context.sessionReauthorizations ?? 0) + 1,
              // Assigned when the request was queued, but nothing reached the
              // chain: a resume must not go looking for this commitment.
              commitment: () => undefined,
              commitmentTxId: () => undefined,
            }),
          },
          // A commit that never reached the chain has nothing to verify.
          // Validating anyway would keep the user waiting out its retries and
          // then replace the real error with a "not found" one, hiding from
          // persistence that the run stopped here. Warp can fill after a
          // reported failure, so only HCA verifies a retryable send error.
          //
          // `isUserRejectionError` is checked on its own because
          // `isRetryableSubmissionError` only tests `TransactionUserRejectedError`
          // at the top level and walks at most ten causes, so a rejection nested
          // deeper reads as retryable there.
          {
            guard: ({ context, event }) =>
              isUserRejectionError(event.error) ||
              !isRetryableSubmissionError(event.error) ||
              (context.signer?.type !== 'rhinestone' &&
                event.error instanceof TransactionSubmissionError),
            target: 'error',
            actions: assign({
              error: ({ event }) => event.error as Error,
              retryTarget: ({ context }) => commitRetryTarget(context),
              // An HCA commit here never landed, so neither a reload nor its
              // retry should go looking for it. EOA keeps the tx id, which a
              // timed-out bundle's retry waits on.
              commitment: ({ context }) =>
                context.signer?.type === 'rhinestone'
                  ? undefined
                  : context.commitment,
              commitmentTxId: ({ context }) =>
                context.signer?.type === 'rhinestone'
                  ? undefined
                  : context.commitmentTxId,
              // A declined 7702 upgrade sent nothing from the bundle, so the
              // retry re-reads the resolver and goes out as separate steps.
              canBatchAtomically: ({ context, event }) =>
                isUpgradeDeclineError(event.error)
                  ? false
                  : context.canBatchAtomically,
            }),
          },
          {
            target: 'validatingCommitment',
            actions: ({ event }) => {
              console.warn(
                '⚠️ [REGISTRATION] Commitment receipt polling failed; verifying on-chain before retrying:',
                event.error,
              )
            },
          },
        ],
      },
      on: {
        CANCEL: 'idle',
      },
    },

    fetchingCommitmentAge: {
      entry: ['logTransition'],
      invoke: {
        src: 'readMinCommitmentAge',
        input: ({ context }) => ({
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
          // The HCA path committed on the standalone registrar; read ITS
          // cooldown window, not the old deployment's.
          registrarAddress:
            context.signer?.type === 'rhinestone'
              ? hcaRegistrarAddress(context.chainId)
              : undefined,
        }),
        onDone: [
          {
            // Standalone-HCA: the HCA was funded pre-commit and pays the
            // registrar from its own balance in the reveal batch — no
            // allowance/permit step after the cooldown.
            guard: ({ context }) =>
              context.signer?.type === 'rhinestone' ||
              context.approveBeforeCommit === true,
            target: 'commitmentCooldown',
            actions: assign({
              registerReadyTimestamp: ({ event }) => {
                const minAgeSeconds = Number(event.output as bigint)
                return Date.now() + minAgeSeconds * 1000
              },
            }),
          },
          {
            target: 'checkingAllowance',
            actions: assign({
              registerReadyTimestamp: ({ event }) => {
                const minAgeSeconds = Number(event.output as bigint)
                return Date.now() + minAgeSeconds * 1000
              },
            }),
          },
        ],
        onError: [
          // Fall back to the default cooldown so registration can still
          // proceed even if the read fails.
          {
            guard: ({ context }) =>
              context.signer?.type === 'rhinestone' ||
              context.approveBeforeCommit === true,
            target: 'commitmentCooldown',
            actions: 'setFallbackRegisterReadyTimestamp',
          },
          {
            target: 'checkingAllowance',
            actions: 'setFallbackRegisterReadyTimestamp',
          },
        ],
      },
      on: {
        CANCEL: 'idle',
      },
    },

    validatingCommitment: {
      entry: ['logTransition'],
      invoke: {
        src: 'validateCommitment',
        input: ({ context }) => ({
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          commitment: context.commitment!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
          registrarAddress:
            context.signer?.type === 'rhinestone'
              ? hcaRegistrarAddress(context.chainId)
              : undefined,
        }),
        onDone: [
          // The commitment is confirmed on-chain; HCA needs no allowance step.
          // Either way `commitmentCooldown` waits out the rest of its age.
          {
            guard: 'isRhinestoneSigner',
            target: 'commitmentCooldown',
            actions: assign({
              registerReadyTimestamp: ({ event }) =>
                event.output.registerReadyTimestamp,
            }),
          },
          {
            target: 'checkingAllowance',
            actions: assign({
              registerReadyTimestamp: ({ event }) =>
                event.output.registerReadyTimestamp,
            }),
          },
        ],
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              // The commitment never landed, so resubmit it — but via the path
              // that originally produced it. The HCA flow commits inside the
              // session-signed `submittingSetupBundle` (fund + enable +
              // commit), so it must re-run the whole request with a fresh
              // commitment (the batch is atomic: a revert leaves the permit
              // unconsumed, so it is safely reused). Pure-EOA commits
              // standalone, so it retries `committingTransaction`.
              retryTarget: ({ context }) => commitRetryTarget(context),
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Commitment validation failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    commitmentCooldown: {
      entry: ['logTransition'],
      invoke: {
        src: 'waitAfterCommitment',
        input: ({ context }) => {
          // Wait until the wall-clock (or dev time-travel) clock reaches this
          // timestamp. If it's missing (for example after restoring an older
          // snapshot), fall back to now so we don't reintroduce an artificial
          // cooldown when the commitment is already old enough on-chain.
          const targetMs = context.registerReadyTimestamp ?? Date.now()
          return { targetMs }
        },
        onDone: [
          {
            // Standalone-HCA: cooldown elapsed → session-signed reveal batch
            // (price re-read inside the actor). No wallet prompt.
            guard: 'isRhinestoneSigner',
            target: 'submittingRhinestoneBundle',
          },
          { target: 'registeringDomain' },
        ],
        onError: {
          target: 'error',
          actions: assign({
            error: ({ event }) => event.error as Error,
            retryTarget: ({ context }) => commitRetryTarget(context),
          }),
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    submittingRhinestoneBundle: {
      entry: ['logTransition', 'clearRegisterReadyTimestamp'],
      invoke: {
        src: 'submitRevealBatch',
        input: ({ context, self }) => ({
          name: context.name,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          wallet: context.ownerAddress ?? context.accountAddress!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          hca: context.accountAddress!,
          duration: context.duration,
          referrer: context.referrer,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          secret: context.commitment!.secret,
          sessionEnable: context.hcaSessionEnable,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          signer: context.signer!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
          primaryName: context.primaryName,
          id: REGISTRATION_TX_IDS.register,
          onRegistrationQueued: context.onRegistrationQueued,
          verification: getRegistrationVerification(context),
          paymentToken: context.paymentTokenAddress,
          // Fires from the transport once the orchestrator accepts the
          // intent — typically AFTER this invoke has already resolved (the
          // submit actor returns as soon as the tx is queued), so the id is
          // delivered as a machine event rather than through the result.
          onIntentSubmitted: (intentId: bigint) =>
            self.send({ type: 'INTENT_SUBMITTED', intentId }),
        }),
        onDone: {
          target: 'waitingForRhinestoneBundle',
          actions: assign({
            registrationTxId: ({ event }) => event.output,
          }),
        },
        // Same as the pure-EOA reveal: a rejected batch is what losing a
        // same-name race looks like, so let the on-chain check decide between
        // "someone else owns it" (terminal) and a retryable failure.
        onError: {
          target: 'verifyingRegistration',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              revealSubmitFailed: () => true,
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Reveal batch submission failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    waitingForRhinestoneBundle: {
      entry: ['logTransition'],
      invoke: {
        src: 'pollTransactionStatus',
        // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
        input: ({ context }) => ({ txId: context.registrationTxId! }),
        onDone: 'success',
        onError: [
          // Refused before signing because the quoted refund outgrew the
          // session's caps. Nothing was submitted, so there is nothing to
          // verify; a session sized from that quote accepts it.
          {
            guard: ({ context, event }) =>
              canReauthorizeSession(context, event.error),
            target: 'reauthorizingSession',
            actions: assign({
              error: ({ event }) => event.error as Error,
              sessionReauthTarget: () => 'submittingRhinestoneBundle' as const,
              requiredGasOverhead: ({ event }) =>
                (event.error as SessionRefundCapExceededError)
                  .requiredGasOverhead,
              sessionReauthorizations: ({ context }) =>
                (context.sessionReauthorizations ?? 0) + 1,
              // Assigned when the request was queued. A resume reads a
              // reveal-side id as "the register may be out" and verifies.
              registrationTxId: () => undefined,
              registrationIntentId: () => undefined,
            }),
          },
          // Refused before signing for a cap a new session would not raise.
          // Nothing was submitted, so skip the on-chain grace poll.
          {
            guard: ({ event }) =>
              event.error instanceof SessionRefundCapExceededError,
            target: 'error',
            actions: assign({
              error: ({ event }) => event.error as Error,
              retryTarget: () => 'submittingRhinestoneBundle' as const,
              registrationTxId: () => undefined,
              registrationIntentId: () => undefined,
            }),
          },
          // Receipt polling can flake after the reveal actually landed. Check
          // the registry before declaring failure — the user may already own
          // the name.
          {
            target: 'verifyingRegistration',
            actions: assign({
              error: ({ event }) => event.error as Error,
            }),
          },
        ],
      },
      on: {
        CANCEL: 'idle',
      },
    },

    // A leg's quoted refund outgrew the session's caps. Ask the host app for a
    // session sized from that quote (one wallet signature), then send the leg
    // again under it. The commit leg goes straight back to its request while
    // its funding permit is still good — it was never used, so it is not
    // signed again. A permit that expired meanwhile is dropped, and the commit
    // re-runs the funding check like an ordinary commit retry.
    reauthorizingSession: {
      entry: ['logTransition'],
      invoke: {
        src: 'reauthorizeSession',
        input: ({ context }) => ({
          // biome-ignore lint/style/noNonNullAssertion: guarded on entry
          reauthorize: context.reauthorizeSession!,
          minGasOverhead: context.requiredGasOverhead ?? 0n,
          // The new session must refund in the token this run pays in.
          refundToken: context.paymentTokenAddress,
        }),
        onDone: [
          {
            guard: ({ context }) =>
              context.sessionReauthTarget === 'submittingRhinestoneBundle',
            target: 'submittingRhinestoneBundle',
            actions: 'applySessionReauthorization',
          },
          {
            guard: ({ context }) => isPermitStale(context.permit),
            target: 'checkingHcaFunding',
            actions: [
              'applySessionReauthorization',
              assign({
                permit: () => undefined,
                resolverAddress: () => undefined,
                resolverTxId: () => undefined,
                resolverSalt: () => undefined,
                commitment: () => undefined,
                commitmentTxId: () => undefined,
                registrationIntentId: () => undefined,
                registerReadyTimestamp: () => undefined,
              }),
            ],
          },
          {
            target: 'submittingSetupBundle',
            actions: 'applySessionReauthorization',
          },
        ],
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              retryTarget: () => 'reauthorizingSession' as const,
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Session re-authorization failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    checkingAllowance: {
      entry: ['logTransition'],
      invoke: {
        src: 'readPaymentAuthorization',
        input: ({ context }) => ({
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          owner: context.ownerAddress ?? context.accountAddress!,
          name: context.name,
          duration: context.duration,
          selectedToken: context.selectedToken,
          paymentTokenAddress: context.paymentTokenAddress,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
        }),
        onDone: [
          {
            guard: ({ context, event }) =>
              context.approveBeforeCommit === true &&
              !context.commitment &&
              !context.commitmentTxId &&
              event.output.allowance >= event.output.livePrice,
            target: 'checkingResolver',
          },
          {
            // Skip payment authorization entirely when the registrar already
            // has enough allowance for this registration's LIVE price (e.g. a
            // prior max permit/approve). The EOA signs nothing extra.
            //
            // The price is sampled before the commitment cooldown on BOTH
            // branches (the approve branch submits this same sampled amount),
            // and it cannot rise on its own during the cooldown: base is
            // time-independent and the expiry premium only decays. The one
            // exception — an admin re-pricing the oracle mid-cooldown — is not
            // defended here; a bare EOA cannot make approve+register atomic,
            // which is what the HCA batch path is for.
            guard: ({ event }) => {
              const { allowance, livePrice } = event.output as {
                allowance: bigint
                livePrice: bigint
              }
              return allowance >= livePrice
            },
            target: 'commitmentCooldown',
          },
          // Pure-EOA: a bare EOA can't batch or sponsor, so it sets the
          // allowance with a plain on-chain `approve`. (The HCA path never
          // reaches this state — it funds pre-commit and pays from the HCA.)
          // Approve the live price, not the UI quote: the registrar pulls the
          // CURRENT price at settlement, so a quote gone stale between token
          // selection and submission would under-approve and revert register
          // with ERC20InsufficientAllowance.
          {
            target: 'approvingToken',
            actions: assign({
              tokenPrice: ({ event }) =>
                (event.output as { allowance: bigint; livePrice: bigint })
                  .livePrice,
            }),
          },
        ],
        // If the read fails, fall back to authorizing the quoted price rather
        // than blocking.
        onError: { target: 'approvingToken' },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    approvingToken: {
      entry: ['logTransition'],
      invoke: {
        src: 'submitApproval',
        input: ({ context }) => ({
          tokenPrice: context.tokenPrice,
          selectedToken: context.selectedToken,
          paymentTokenAddress: context.paymentTokenAddress,
          // The registrar pulls the payment token from the name owner (the
          // EOA), so the approve must be signed by the EOA. Use the dedicated
          // EOA `approvalSigner` when provided (HCA flows); otherwise fall back
          // to the main signer (pure-EOA flows already sign with the EOA).
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          signer: context.approvalSigner ?? context.signer!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
          id: REGISTRATION_TX_IDS.approve,
        }),
        onDone: {
          target: 'waitingForApproval',
          actions: assign({
            approvalTxId: ({ event }) => event.output,
          }),
        },
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              retryTarget: () => 'approvingToken' as const,
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Token approval submission failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    waitingForApproval: {
      entry: ['logTransition'],
      invoke: {
        src: 'pollTransactionStatus',
        // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
        input: ({ context }) => ({ txId: context.approvalTxId! }),
        onDone: [
          {
            guard: ({ context }) =>
              context.approveBeforeCommit === true &&
              !context.commitment &&
              !context.commitmentTxId,
            target: 'checkingResolver',
          },
          { target: 'commitmentCooldown' },
        ],
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              retryTarget: () => 'approvingToken' as const,
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Token approval transaction failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    registeringDomain: {
      entry: ['logTransition'],
      invoke: {
        src: 'submitRegistration',
        input: ({ context }) => ({
          name: context.name,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          commitment: context.commitment!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          signer: context.signer!,
          duration: context.duration,
          referrer: context.referrer,
          selectedToken: context.selectedToken,
          paymentTokenAddress: context.paymentTokenAddress,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          owner: context.ownerAddress ?? context.accountAddress!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          resolverAddress: context.resolverAddress!,
          // Like the manager's reveal batch: the name goes public with register, never before.
          shouldSetEthAddress:
            shouldSetEthAddress(context) && shouldBundleEoaSetup(context),
          id: REGISTRATION_TX_IDS.register,
          onRegistrationQueued: context.onRegistrationQueued,
          verification: getRegistrationVerification(context),
        }),
        onDone: {
          target: 'waitingForRegistration',
          actions: assign({
            registrationTxId: ({ event }) => event.output,
          }),
        },
        // A failed reveal is exactly what losing a same-name race looks like:
        // the registrar rejects the register because the label is already
        // owned. Ask the chain who owns it before declaring a retryable
        // failure — `verifyingRegistration` ends the flow when it's someone
        // else, and falls back to the ordinary retryable error otherwise
        // (a declined prompt included).
        onError: {
          target: 'verifyingRegistration',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              revealSubmitFailed: () => true,
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Registration submission failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    waitingForRegistration: {
      entry: ['logTransition'],
      invoke: {
        src: 'pollTransactionStatus',
        // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
        input: ({ context }) => ({ txId: context.registrationTxId! }),
        onDone: [
          { guard: 'shouldSendEthAddressStep', target: 'settingEthAddress' },
          { target: 'success' },
        ],
        // If the poll fails (wallet flake, retry storm, persistence loss…)
        // fall back to a fresh on-chain check before declaring the flow
        // failed. The user may have already paid for and received the name.
        onError: {
          target: 'verifyingRegistration',
          actions: assign({
            error: ({ event }) => event.error as Error,
          }),
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    verifyingRegistration: {
      entry: ['logTransition'],
      invoke: {
        src: 'verifyRegistration',
        input: ({ context }) => ({
          mode:
            context.signer?.type === 'rhinestone'
              ? ('hca' as const)
              : ('eoa' as const),
          name: context.name,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          owner: context.ownerAddress ?? context.accountAddress!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          hca: context.accountAddress!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          resolverAddress: context.resolverAddress!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          publicClient: context.publicClient!,
          // biome-ignore lint/style/noNonNullAssertion: value guaranteed by machine state
          commitment: context.commitment!.commitment,
          duration: context.duration,
          intentId: context.registrationIntentId,
          // A reveal rejected at submission sent nothing, so there is nothing
          // to wait for: read once and let the result decide.
          ...(context.revealSubmitFailed
            ? { graceWindowMs: 0 }
            : { fetchIntentStatus: context.fetchRegistrationIntentStatus }),
        }),
        onDone: [
          {
            // A resumed or unconfirmed register may or may not have carried the ETH address.
            guard: ({ context, event }) =>
              event.output.verified && shouldSetEthAddress(context),
            target: 'checkingEthAddress',
            actions: assign({
              error: () => undefined,
              nameUnavailable: () => undefined,
              revealSubmitFailed: () => undefined,
            }),
          },
          {
            guard: ({ event }) => event.output.verified,
            target: 'success',
            actions: assign({
              error: () => undefined,
              nameUnavailable: () => undefined,
              revealSubmitFailed: () => undefined,
            }),
          },
          {
            // Someone else registered the name first. Resubmitting can only
            // fail the same way, so end here with a message that says why
            // rather than offering a retry that loops forever.
            guard: ({ event }) => event.output.registeredToOther,
            target: 'error',
            actions: [
              assign({
                error: ({ context }) =>
                  new Error(
                    `${context.name} was registered by another address first. The name is no longer available.`,
                  ),
                nameUnavailable: () => true,
                retryTarget: () => undefined,
                revealSubmitFailed: () => undefined,
              }),
              ({ context }) => {
                console.error(
                  '❌ [REGISTRATION] Name registered by another address:',
                  context.name,
                )
              },
            ],
          },
          {
            target: 'error',
            actions: [
              assign({
                // Prefer why the check refused: a wrong owner, resolver or
                // expiry is the useful answer, whatever went wrong first.
                // The exception is an unregistered label, where the check can
                // only restate that nothing landed — then the failure that
                // stopped the reveal (a declined prompt, a rejected intent) is
                // what the user needs to see.
                error: ({ context, event }) =>
                  event.output.isUnregistered && context.error
                    ? context.error
                    : event.output.reason
                      ? new Error(
                          `This registration could not be confirmed as yours: ${event.output.reason}`,
                          { cause: context.error },
                        )
                      : context.error,
                retryTarget: ({ context }) =>
                  context.signer?.type === 'rhinestone'
                    ? ('submittingRhinestoneBundle' as const)
                    : ('registeringDomain' as const),
                revealSubmitFailed: () => undefined,
                // A declined upgrade sent nothing, so the retry registers alone.
                canBatchAtomically: ({ context }) =>
                  isUpgradeDeclineError(context.error)
                    ? false
                    : context.canBatchAtomically,
              }),
              ({ event }) => {
                console.error(
                  '❌ [REGISTRATION] Registration not confirmed as ours after fallback check:',
                  event.output.reason,
                )
              },
            ],
          },
        ],
        onError: {
          target: 'error',
          actions: [
            assign({
              retryTarget: ({ context }) =>
                context.signer?.type === 'rhinestone'
                  ? ('submittingRhinestoneBundle' as const)
                  : ('registeringDomain' as const),
              revealSubmitFailed: () => undefined,
              canBatchAtomically: ({ context }) =>
                isUpgradeDeclineError(context.error)
                  ? false
                  : context.canBatchAtomically,
            }),
            ({ event }) => {
              console.error(
                '❌ [REGISTRATION] Registration transaction failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    // Read before writing: a resumed run may have set it already.
    checkingEthAddress: {
      entry: ['logTransition'],
      invoke: {
        src: 'readEthAddress',
        input: ({ context }) => ({
          name: context.name,
          owner: context.ownerAddress ?? context.accountAddress,
          resolverAddress: context.resolverAddress,
          publicClient: context.publicClient,
        }),
        onDone: [
          { guard: ({ event }) => event.output, target: 'success' },
          { target: 'settingEthAddress' },
        ],
        // Setting it again is harmless; a read that failed proves nothing.
        onError: { target: 'settingEthAddress' },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    settingEthAddress: {
      entry: ['logTransition'],
      invoke: {
        src: 'submitEthAddress',
        input: ({ context }) => ({
          name: context.name,
          owner: context.ownerAddress ?? context.accountAddress,
          resolverAddress: context.resolverAddress,
          signer: context.signer,
          publicClient: context.publicClient,
          id: REGISTRATION_TX_IDS.setEthAddress,
        }),
        onDone: {
          target: 'waitingForEthAddress',
          actions: assign({
            ethAddressTxId: ({ event }) => event.output,
          }),
        },
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              retryTarget: () => 'settingEthAddress' as const,
            }),
            ({ event }) => {
              console.error(
                '[REGISTRATION] ETH address submission failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    waitingForEthAddress: {
      entry: ['logTransition'],
      invoke: {
        src: 'pollTransactionStatus',
        input: ({ context }) => ({
          txId: context.ethAddressTxId ?? REGISTRATION_TX_IDS.setEthAddress,
        }),
        onDone: { target: 'success' },
        onError: {
          target: 'error',
          actions: [
            assign({
              error: ({ event }) => event.error as Error,
              // Setting the same address again is harmless if it landed anyway.
              retryTarget: () => 'settingEthAddress' as const,
            }),
            ({ event }) => {
              console.error(
                '[REGISTRATION] ETH address transaction failed:',
                event.error,
              )
            },
          ],
        },
      },
      on: {
        CANCEL: 'idle',
      },
    },

    success: {
      // Not `type: 'final'` so `CANCEL` can return to `idle` for a new registration
      // (e.g. register-v2 after another name); `START_REGISTRATION` only runs from `idle`.
      // Clearing the persisted record is the subscriber's job (see
      // `subscribeRegistrationPersistence`), which keeps storage out of the
      // machine entirely.
      entry: ['logTransition', 'logRegistrationDuration'],
      on: {
        CANCEL: {
          target: 'idle',
        },
      },
    },

    error: {
      entry: [
        'logTransition',
        'logRegistrationFailureDuration',
        ({ context }) => {
          console.error('❌ [REGISTRATION MACHINE] Entered error state:', {
            error: context.error?.message,
            errorName: context.error?.name,
            errorStack: context.error?.stack,
            registrationTxId: context.registrationTxId,
            approvalTxId: context.approvalTxId,
            commitmentTxId: context.commitmentTxId,
          })
        },
      ],
      on: {
        RETRY: [
          {
            // The name belongs to someone else now. Every target below would
            // resubmit a registration that cannot succeed — and the catch-all
            // would restart the whole flow, paying for a fresh commitment on
            // each press. Stay put; only CANCEL leaves.
            guard: ({ context }) => context.nameUnavailable === true,
            actions: ({ context }) => {
              console.warn(
                '⚠️ [REGISTRATION] Retry refused — name already registered by another address:',
                context.name,
              )
            },
          },
          {
            // The wallet accepted the setup bundle but it timed out, so it may
            // still land. Wait on it with the same commitment: a fresh one
            // would send (and pay for) the whole bundle again.
            guard: ({ context }) =>
              shouldBundleEoaSetup(context) &&
              context.commitmentTxId !== undefined &&
              transactionManager.hasTimedOutBundle(context.commitmentTxId),
            target: 'waitingForCommitment',
            actions: [
              assign({ error: undefined, retryTarget: undefined }),
              ({ context }) => {
                // biome-ignore lint/style/noNonNullAssertion: checked by the guard
                transactionManager.resumeTimedOutBundle(context.commitmentTxId!)
              },
            ],
          },
          {
            guard: ({ context }) =>
              context.retryTarget === 'reauthorizingSession',
            target: 'reauthorizingSession',
            actions: assign(({ context }) => ({
              ...context,
              error: undefined,
              retryTarget: undefined,
            })),
          },
          {
            guard: ({ context }) => context.retryTarget === 'settingEthAddress',
            target: 'settingEthAddress',
            actions: assign(({ context }) => ({
              ...context,
              error: undefined,
              retryTarget: undefined,
              ethAddressTxId: undefined,
            })),
          },
          {
            guard: ({ context }) => context.retryTarget === 'registeringDomain',
            target: 'registeringDomain',
            actions: assign(({ context }) => ({
              ...context,
              error: undefined,
              retryTarget: undefined,
              registrationTxId: undefined,
              registrationIntentId: undefined,
            })),
          },
          {
            guard: ({ context }) =>
              context.retryTarget === 'computingHcaBudget',
            // Recompute the budget from scratch: clear the stale value so the
            // estimator re-quotes the live price + gas.
            target: 'computingHcaBudget',
            actions: assign(({ context }) => ({
              ...context,
              error: undefined,
              retryTarget: undefined,
              hcaBudget: undefined,
              hcaBudgetBreakdown: undefined,
              registrationIntentId: undefined,
            })),
          },
          {
            guard: ({ context }) =>
              context.retryTarget === 'signingFundingPermit',
            // Re-check the HCA balance first: a prior attempt may have funded
            // the HCA already (skip the permit, or the L2 bridge) and a fresh
            // funding signature is needed otherwise.
            target: 'checkingHcaFunding',
            actions: assign(({ context }) => ({
              ...context,
              error: undefined,
              retryTarget: undefined,
              permit: undefined,
              registrationTxId: undefined,
              registrationIntentId: undefined,
            })),
          },
          {
            guard: ({ context }) =>
              context.retryTarget === 'submittingRhinestoneBundle',
            // Re-submit the reveal batch: the actor re-reads the CURRENT price
            // and re-checks resolver deployment, so a stale quote or transient
            // relayer failure self-heals.
            target: 'submittingRhinestoneBundle',
            actions: assign(({ context }) => ({
              ...context,
              error: undefined,
              retryTarget: undefined,
              registrationTxId: undefined,
              // The DEAD intent's id. Until the retried submit reports its own
              // via INTENT_SUBMITTED, carrying this would let verification (or
              // a persisted record) ask the orchestrator about the old intent
              // and declare the NEW one dead while it is still filling.
              registrationIntentId: undefined,
            })),
          },
          {
            guard: ({ context }) => context.retryTarget === 'approvingToken',
            target: 'approvingToken',
            actions: assign(({ context }) => ({
              ...context,
              error: undefined,
              retryTarget: undefined,
              approvalTxId: undefined,
              registrationTxId: undefined,
              registrationIntentId: undefined,
            })),
          },
          {
            guard: ({ context }) =>
              context.retryTarget === 'preparingCommitment',
            // The failed commitment may have landed, and a repeat reverts.
            target: 'preparingCommitment',
            actions: assign(({ context }) => ({
              ...context,
              error: undefined,
              retryTarget: undefined,
              commitment: undefined,
              commitmentTxId: undefined,
              approvalTxId: undefined,
              registrationTxId: undefined,
              registrationIntentId: undefined,
              registerReadyTimestamp: undefined,
            })),
          },
          {
            guard: ({ context }) =>
              context.retryTarget === 'submittingSetupBundle',
            // Re-run the whole commit request through `checkingHcaFunding`: a
            // fresh secret + commitment are generated there, and the funding is
            // re-evaluated. The signed EIP-2612 permit has a 1-hour deadline, so
            // a retry after that window would submit an EXPIRED permit and
            // revert every attempt. Clearing it and re-entering the funding
            // check either skips the permit (the HCA is now funded from a prior
            // partial attempt — `checkingHcaFunding` detects the balance) or
            // re-signs a fresh permit via `signingFundingPermit`.
            // The last commitment and its resolver stay until the new commit
            // replaces them, so a reload meanwhile can still resume it. Its
            // transaction id goes: apps read one as "this run's commit is sent".
            target: 'checkingHcaFunding',
            actions: assign(({ context }) => ({
              ...context,
              error: undefined,
              retryTarget: undefined,
              permit: undefined,
              commitmentTxId: undefined,
              resolverTxId: undefined,
              resolverSalt: undefined,
              registrationIntentId: undefined,
              registerReadyTimestamp: undefined,
            })),
          },
          {
            target: 'checkingResolver',
            actions: assign(({ context }) => ({
              ...context,
              error: undefined,
              retryTarget: undefined,
              resolverAddress: undefined,
              resolverTxId: undefined,
              resolverSalt: undefined,
              commitment: undefined,
              commitmentTxId: undefined,
              approvalTxId: undefined,
              registrationTxId: undefined,
              registerReadyTimestamp: undefined,
            })),
          },
        ],
        CANCEL: 'idle',
      },
    },
  },
})
