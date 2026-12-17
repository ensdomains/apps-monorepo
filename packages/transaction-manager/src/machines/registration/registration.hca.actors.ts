/**
 * Standalone-HCA registration actors (user-paid USDC route).
 *
 * These target the STANDALONE-HCA deployment (via `@ens-apps/smart-account`'s
 * manifest) — a different contract set from the chain's ENS contracts, which the
 * pure-EOA path (portal) keeps using untouched.
 *
 * Route shape (per the "HCA: New" handoff doc; NO gas sponsorship):
 *   - Commit leg (first HCA action, session-signed, one request):
 *       USDC.permit(wallet, HCA, budget)        — only when funding is needed
 *       USDC.transferFrom(wallet, HCA, budget)  — only when funding is needed
 *       ETHRegistrar.commit(commitment)
 *     The same request lazily deploys the HCA. Like every session-signed
 *     intent, it carries the session authorization as `enableData`: the
 *     validator keeps no session state. `sponsored: { gas:false,
 *     bridging:false, swaps:false }`, `feeAsset: 'USDC'` — execution costs are
 *     refunded from the HCA's USDC.
 *     Paid from an L2, the permit pair is replaced by an L2 bridge before the
 *     commit (`submitL2BridgeActor`): the wallet signs an intent there that
 *     delivers the same amount to the HCA and runs nothing on Sepolia.
 *   - Reveal leg (after cooldown, session-signed, no wallet prompt):
 *       price re-read immediately before; exact-ordered reveal batch from
 *       `buildRevealBatch` (deployProxy? → approve(price) → register(wallet) →
 *       setters → setNameWithHCA? → claimWithHCA?).
 */

import { requireChainId } from '@ens-apps/config'
import {
  buildCommitCall,
  buildRevealBatch,
  commitLegGasLimit,
  computeResolverAddress,
  estimateHcaBudget,
  getDestinationContracts,
  type HcaBudgetBreakdown,
  type Call as HcaCall,
  type HcaLeg,
  hasAddrReverseResolver,
  L2_BRIDGE_MAX_PERMIT_LIFETIME_S,
  type L2BridgeEscrow,
  L2BridgeEscrowReadError,
  type L2BridgeEscrowState,
  type QuoteLegResult,
  readCommitment,
  readQuotedGasRefunds,
  readRegisterPrice,
  registerLegGasLimit,
  withBudgetDrift,
} from '@ens-apps/smart-account'
import { fromSync, ResultFn, TaggedError } from '@ens-apps/utils/neverthrow'
import { ethRegistrarCommitmentsSnippet } from '@ensdomains/ensjs-abi/v2/ethRegistrar'
import {
  permissionedRegistryGetResolverSnippet,
  permissionedRegistryGetStateSnippet,
  permissionedRegistryGetSubregistrySnippet,
} from '@ensdomains/ensjs-abi/v2/permissionedRegistry'
import type { Transaction } from '@rhinestone/sdk'
import {
  err,
  errAsync,
  fromPromise,
  fromThrowable,
  ok,
  okAsync,
  type Result,
  type ResultAsync,
} from 'neverthrow'
import type {
  Address,
  Chain,
  Hash,
  Hex,
  PublicClient,
  WalletClient,
} from 'viem'
import {
  bytesToHex,
  formatUnits,
  isAddressEqual,
  keccak256,
  parseAbi,
  parseSignature,
  stringToHex,
  zeroAddress,
} from 'viem'
import { getEip712Domain, readContract, signTypedData } from 'viem/actions'
import { normalize } from 'viem/ens'
import { preflightOwnerIntentQuote } from '../../actors/warp-owner-quote'
import { assertHcaFundingWallet } from '../../helpers/hca-funding-approval'
import { transactionManager } from '../../providers/transactionManager'
import type {
  L2FundingSource,
  RhinestoneSigner,
  Signer,
} from '../../types/signer.types'
import type {
  Call,
  RhinestoneTransactionRequest,
  SessionEnableData,
} from '../../types/transaction.types'
import {
  type DaiPermitSignature,
  type PermitSignature,
  pollUntilVerified,
  sleepUnlessAborted,
  type VerifyPollOptions,
} from './registration.actors'

import {
  getRegistrationCommitSigner,
  getRegistrationOwnerIntentLimits,
  prepareRegistrationFunding,
  type RegistrationFundingApproval,
  RegistrationFundingError,
} from './registration.funding'

type CommitmentData = {
  commitment: Hash
  secret: Hex
}

/** The session authorization threaded from the manager, sent with every leg. */
export interface HcaSessionEnableParams {
  readonly enableData: SessionEnableData
  readonly permissionId: Hex
  readonly sessionKey: Address
  readonly validUntil: bigint
}

const erc2612Abi = parseAbi([
  'function nonces(address owner) view returns (uint256)',
  'function allowance(address owner,address spender) view returns (uint256)',
  'function name() view returns (string)',
  'function version() view returns (string)',
  'function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)',
  'function transferFrom(address from, address to, uint256 amount) returns (bool)',
  'function balanceOf(address account) view returns (uint256)',
])

/** `IPermissionedRegistry.Status.REGISTERED` */
const STATUS_REGISTERED = 2

// `expiry` is `registerTime + duration`, so this only has to cover reveal →
// check latency. Far below any registerable duration, so a hostile
// minimum-duration registration can't hide inside it.
const EXPIRY_SLACK_SECONDS = 60n * 60n

// Comfortably covers the commitment cooldown plus relayer latency. Permits are
// single-use (nonce-bound), so a generous deadline is not a replay risk.
const PERMIT_DEADLINE_SECONDS = 60 * 60

/** The standalone-HCA registrar for a chain (for the shared cooldown spine). */
export function hcaRegistrarAddress(chainId: number): Address {
  return getDestinationContracts(chainId).ethRegistrar
}

/**
 * Read the USDC (6dp) an intent will spend, from `intentCost.tokensSpent`.
 *
 * NOT `tokensReceived`: that array describes tokens the orchestrator delivers
 * TO the account to satisfy `tokenRequests`, so on this route -- same-chain,
 * nothing bridged in, `tokenRequests: []` -- it is ALWAYS `[]` and reading
 * `[0].amountSpent` always yielded `undefined`. Every budget therefore fell
 * back to the local gas model while reporting itself as a quote failure, which
 * is what the 3% buffer was quietly compensating for. Verified live: a
 * commit-only intent returns `tokensReceived: []` alongside
 * `tokensSpent: {11155111: {<usdc>: {locked: '0', unlocked: '905736'}}}` and
 * `gasCost.totalUSD: 0.9065`, i.e. `unlocked` IS the cost, in 6dp USDC.
 *
 * `locked` covers funds already committed to a resource lock; both are spent
 * by the account, so the cost is their sum.
 *
 * Returns `null` if the quote can't be read, `0n` if it prices the intent at
 * nothing (see `declaresZeroCost`).
 */
export function readUsdcSpend(
  cost: IntentCostShape | undefined,
  chainId: number,
  /** The USDC the intent pays in. Defaults to the deployment's. */
  paymentToken: Address = getDestinationContracts(chainId).usdc,
): bigint | null {
  const perToken = cost?.tokensSpent?.[String(chainId)]

  // The orchestrator echoes token addresses LOWERCASED while our contract
  // constants are checksummed, so an exact key lookup silently misses and
  // degrades to the fallback -- the same class of bug this function fixes.
  const usdc = paymentToken.toLowerCase()
  const entry = perToken
    ? Object.entries(perToken).find(
        ([token]) => token.toLowerCase() === usdc,
      )?.[1]
    : undefined

  if (!entry) return cost && declaresZeroCost(cost) ? 0n : null

  return BigInt(entry.locked ?? '0') + BigInt(entry.unlocked ?? '0')
}

/**
 * Whether the quote affirmatively prices the intent at nothing.
 *
 * Only consulted when `tokensSpent` carries no entry for our token, because an
 * empty `tokensSpent` is ambiguous: it means EITHER "this intent is free" OR
 * "this quote has no cost data". Treating both as unreadable is what breaks the
 * E2E orchestrator, which fills nothing in and settles every leg for free:
 *
 *   tokensSpent: {}, tokensReceived: [],
 *   gasCost: {destination: {chainId: 11155111, gasUSD: 0}, totalUSD: 0},
 *   feeBreakdownUSD: {..., totalFeeUSD: 0}
 *
 * A total of exactly $0 disambiguates it — the orchestrator has priced the
 * intent and the price is zero, so `0n` is the true spend rather than a guess.
 *
 * Deliberately requires an explicit numeric zero: a quote that simply OMITS its
 * totals stays `null` and still trips the no-fallback guard, so a real quote
 * that fails to price a leg can never be mistaken for a free one.
 */
function declaresZeroCost(cost: IntentCostShape): boolean {
  const totals = [
    cost.feeBreakdownUSD?.totalFeeUSD,
    cost.gasCost?.totalUSD,
  ].filter((total): total is number => typeof total === 'number')

  return totals.length > 0 && totals.every((total) => total === 0)
}

/**
 * Read the USDC (6dp) an intent will spend, straight from a Rhinestone
 * `prepareTransaction` quote. This is the amount the orchestrator actually
 * pulls, so it is immune to the caller's local gas-price reads.
 */
async function quoteIntentSpendUsdc(
  account: RhinestoneSigner['account'],
  chain: Chain,
  calls: Call[],
  gasLimit: bigint,
  signers?: Transaction['signers'],
  /**
   * USDC (6dp) the HCA will hold by fill time but does not hold yet. Without
   * it the planner refuses to price any leg while the HCA sits below the fee,
   * and the budget silently degrades to the gas-limit fallback.
   */
  incomingUsdc?: bigint,
  /** The USDC the HCA pays in, as the transport will name it. */
  paymentToken: Address = getDestinationContracts(chain.id).usdc,
): Promise<QuoteLegResult> {
  const prepared = (await account.prepareTransaction({
    sourceChains: [chain],
    targetChain: chain,
    calls: [...calls],
    sponsored: { gas: false, bridging: false, swaps: false },
    feeAsset: 'USDC',
    sourceAssets: [paymentToken],
    tokenRequests: [],
    gasLimit,
    ...(incomingUsdc !== undefined && incomingUsdc > 0n
      ? {
          auxiliaryFunds: {
            [chain.id]: { [paymentToken]: incomingUsdc },
          } as Transaction['auxiliaryFunds'],
        }
      : {}),
    ...(signers ? { signers } : {}),
  } as Transaction)) as PreparedQuote

  const route = prepared.intentRoute
  const spend = readUsdcSpend(route?.intentCost, chain.id, paymentToken)

  // The same response carries the orchestrator's own ETH/USDC prices and the
  // destination gas price. Surface them so the fallback model never needs the
  // internal `/deposit-processor/prices` route, which has no CORS headers and
  // therefore always failed in the browser.
  const meta = route?.intentOp?.signedMetadata
  const ethUsd = meta?.tokenPrices?.ETH
  const usdcUsd = meta?.tokenPrices?.USDC
  const gasPriceRaw = meta?.gasPrices?.[String(chain.id)]
  const market =
    ethUsd && ethUsd > 0 && usdcUsd && usdcUsd > 0 && gasPriceRaw
      ? {
          ethUsd8: BigInt(Math.round(ethUsd * 1e8)),
          usdcUsd8: BigInt(Math.round(usdcUsd * 1e8)),
          gasPriceWei: BigInt(gasPriceRaw),
        }
      : undefined

  // The refund the intent would be signed with. The spend leaves out the
  // relay fee carried in its overhead, so the budget sizes the leg from both
  // (`legFeeUsdc`).
  const gasRefund = readQuotedGasRefunds(route).find(
    (refund) => !isAddressEqual(refund.token, zeroAddress),
  )

  return {
    // `readUsdcSpend` already encodes readability: `null` means the quote could
    // not be priced, `0n` means it was priced at nothing. Re-testing `> 0n`
    // here would collapse that second case back into "unreadable" and drop the
    // budget to the fallback model, which the no-fallback guard then turns into
    // a hard registration failure -- exactly what breaks against an
    // orchestrator that settles for free.
    spendUsdc: spend,
    ...(market ? { market } : {}),
    ...(gasRefund ? { gasRefund } : {}),
  }
}

/**
 * Compute the same-chain HCA funding budget at runtime:
 * `commitCost + registerCost + 3%·registerCost + registrationPrice`.
 *
 * Prefers Rhinestone's per-leg quote (`prepareTransaction` → `intentCost`),
 * which reflects the exact USDC the orchestrator pulls and is immune to
 * Sepolia gas-price spikes. Falls back to a clamped gas-limit model per leg
 * when the account/session isn't available or a quote fails.
 */
/**
 * The subset of `intentCost` this module reads, keyed chain -> token.
 *
 * Mirrors the SDK's `IntentCost['tokensSpent']`, but deliberately re-declared
 * as loose/optional: the SDK types the amounts as required and `tokensReceived`
 * as a 1-tuple, while the wire really returns an empty array and may omit
 * fields. Trusting the SDK's shape here is what hid the empty `tokensReceived`.
 */
type IntentCostShape = {
  tokensSpent?: Record<
    string,
    Record<string, { locked?: string; unlocked?: string }>
  >
  /** Aggregate of gas + bridge + protocol + swap + settlement fees. */
  feeBreakdownUSD?: { totalFeeUSD?: number }
  gasCost?: { totalUSD?: number }
}

/** The subset of `prepareTransaction`'s response this module reads. */
type PreparedQuote = {
  intentRoute?: {
    intentCost?: IntentCostShape
    intentOp?: {
      signedMetadata?: {
        tokenPrices?: Record<string, number>
        gasPrices?: Record<string, string>
      }
    }
  }
}

/** The session-signed variant of the SDK's `signers` union. */
type SessionSigners = Extract<
  NonNullable<Transaction['signers']>,
  { type: 'experimental_session' }
>

/**
 * Session-signed `signers` for a quote, or `undefined` to quote owner-signed.
 * Carries the session authorization (`enableData`) exactly as the transport
 * will, so the quote prices the same envelope.
 */
function sessionSigners(
  activeSession: RhinestoneSigner['session'],
  enableData: SessionEnableData | undefined,
): SessionSigners | undefined {
  if (!activeSession) return undefined
  const authorization = enableData ?? activeSession.enableData
  return {
    type: 'experimental_session',
    session: activeSession.session,
    ...(authorization ? { enableData: authorization } : {}),
    verifyExecutions: true,
  }
}

/**
 * Decides whether `buildRevealBatch` prepends `deployProxy`, and therefore
 * whether `registerLegGasLimit` funds it. Shared so the budget and the
 * submitted batch cannot disagree.
 */
async function hasCode(
  publicClient: PublicClient,
  address: Address,
): Promise<boolean> {
  const code = await publicClient.getCode({ address })
  return Boolean(code && code !== '0x')
}

/**
 * What the two conditional deploys in the batches cost: the resolver, which
 * the reveal prepends on a first registration, and the HCA itself, which the
 * first commit deploys. One read each, feeding both the batch and the gas
 * limit that funds it. Not caught: an unsized leg must fail loudly, not fund
 * the permit short.
 */
async function isResolverDeployed(params: {
  publicClient: PublicClient
  chainId: number
  hca: Address
}): Promise<boolean> {
  return hasCode(
    params.publicClient,
    computeResolverAddress({ chainId: params.chainId, hca: params.hca }),
  )
}

async function readDeploymentState(params: {
  readonly publicClient: PublicClient
  readonly chainId: number
  readonly hca?: Address
}): Promise<{
  readonly isResolverDeployed: boolean
  readonly isHcaDeployed: boolean
}> {
  const { publicClient, chainId, hca } = params
  if (!hca) return { isResolverDeployed: false, isHcaDeployed: false }
  const [isResolverDeployed, isHcaDeployed] = await Promise.all([
    hasCode(publicClient, computeResolverAddress({ chainId, hca })),
    hasCode(publicClient, hca),
  ])
  return { isResolverDeployed, isHcaDeployed }
}

export function estimateHcaBudgetActor(input: {
  name: string
  duration: bigint
  readonly referrer?: Hex
  publicClient: PublicClient
  chainId: number
  signer?: Signer
  sessionEnable?: HcaSessionEnableParams
  /**
   * The primary name the reveal batch will set, when the user opted in. Must
   * be the SAME value handed to `submitRevealBatchActor` — it changes the
   * batch, and this budget sizes the funding permit.
   */
  primaryName?: string
  /** The USDC the run pays in. Defaults to the deployment's. */
  readonly paymentToken?: Address
}): ResultAsync<HcaBudgetBreakdown, Error> {
  // This label prices the registration and sizes the funding permit, so a
  // non-canonical one funds a different name than the reveal batch registers.
  // Wrapped because the refusal must be an `err`, not a throw.
  const labelResult = fromThrowable(canonicalLabel, (error) =>
    error instanceof Error ? error : new Error(String(error)),
  )(input.name)
  if (labelResult.isErr()) return errAsync(labelResult.error)
  const label = labelResult.value

  const chainId = input.chainId
  const paymentToken =
    input.paymentToken ?? getDestinationContracts(chainId).usdc

  // Build a best-effort per-leg quoter whenever we have a Rhinestone account.
  //
  // An active session is NOT required. A first-time user has no session at
  // budget time (it is authorized later in the flow), so gating the quoter
  // on one meant new users could never quote and always fell through to the
  // fallback model — which, because the price service is unreachable from the
  // browser (see `estimateHcaBudget`), degrades further to a flat per-leg fee
  // and massively over-funds the HCA. Without a session we still quote, just
  // owner-signed: the batch shape (and therefore its cost) is the same.
  const rhinestone =
    input.signer?.type === 'rhinestone' ? input.signer : undefined
  const chain = input.publicClient.chain
  const activeSession = rhinestone?.session

  // Takes the deployment flags rather than reading them per call, so the batch
  // and the gas limit that funds it are built from one value.
  const makeQuoter = (isResolverDeployed: boolean, isHcaDeployed: boolean) =>
    rhinestone && chain
      ? async (leg: HcaLeg, incomingUsdc?: bigint): Promise<QuoteLegResult> => {
          const hca = rhinestone.account.getAddress() as Address
          const resolver = computeResolverAddress({ chainId, hca })
          const signers = sessionSigners(
            activeSession,
            input.sessionEnable?.enableData,
          )
          if (leg === 'commit') {
            // Quote the SAME shape `submitFundingAndCommitActor` submits. The
            // funding permit/transferFrom pair is two cheap ERC-20 calls on
            // top; the `commitLegGasLimit` bound covers them, and the HCA
            // deploy when this is the account's first commit, so a successful
            // quote never underfunds the HCA.
            const calls: Call[] = []
            const commitCall = buildCommitCall({
              chainId,
              commitment: `0x${'11'.repeat(32)}` as Hex,
            })
            calls.push({
              to: commitCall.to,
              value: commitCall.value,
              data: commitCall.data,
            })
            return quoteIntentSpendUsdc(
              rhinestone.account,
              chain,
              calls,
              commitLegGasLimit({ isHcaDeployed }),
              signers,
              incomingUsdc,
              paymentToken,
            )
          }
          // register leg: full reveal batch at the current price, signed with
          // the same session authorization as the commit.
          const price = await readRegisterPrice({
            publicClient: input.publicClient,
            chainId,
            label,
            duration: input.duration,
            paymentToken,
          })
          const revealCalls = buildRevealBatch({
            chainId,
            hca,
            resolver,
            resolverDeployed: isResolverDeployed,
            label,
            // The name recipient (wallet). A placeholder is fine for a gas/cost
            // quote — the orchestrator prices the intent by size, not by owner.
            wallet: hca,
            secret: `0x${'22'.repeat(32)}` as Hex,
            price,
            duration: input.duration,
            referrer: input.referrer,
            paymentToken,
            // Quote the SAME batch `submitRevealBatchActor` submits.
            //
            // This is for fidelity, NOT for pricing. Measured against the live
            // orchestrator: an identical request differing only in this call
            // prices to the same USDC unit (450k gas limit, 5 vs 6 executions
            // → 3277666 both times). The rail prices `/intents/route` purely
            // on `destinationGasUnits`, so what actually funds these calls is
            // `registerLegGasLimit` below, built from the same inputs.
            ...(input.primaryName
              ? { setPrimaryName: input.primaryName, clearAddrReverse: true }
              : {}),
          })
          return quoteIntentSpendUsdc(
            rhinestone.account,
            chain,
            toCalls(revealCalls),
            registerLegGasLimit({
              isResolverDeployed,
              ...(input.primaryName ? { primaryName: input.primaryName } : {}),
            }),
            signers,
            incomingUsdc,
            paymentToken,
          )
        }
      : undefined

  return fromPromise(
    (async () => {
      const hca = rhinestone
        ? (rhinestone.account.getAddress() as Address)
        : undefined

      // Read the HCA balance here rather than relying on `checkingHcaFunding`,
      // which runs AFTER this state — the auxiliary-funds declaration must not
      // include funds the HCA already holds.
      const hcaBalanceUsdc = hca
        ? await readHcaUsdcBalanceActor({
            hca,
            publicClient: input.publicClient,
            chainId,
            token: paymentToken,
          }).unwrapOr(0n)
        : 0n

      const { isResolverDeployed, isHcaDeployed } = await readDeploymentState({
        publicClient: input.publicClient,
        chainId,
        ...(hca ? { hca } : {}),
      })

      const quoteLegCostUsdc = makeQuoter(isResolverDeployed, isHcaDeployed)

      const breakdown = await estimateHcaBudget({
        publicClient: input.publicClient,
        chainId,
        label,
        duration: input.duration,
        hcaBalanceUsdc,
        isResolverDeployed,
        isHcaDeployed,
        ...(input.primaryName ? { primaryName: input.primaryName } : {}),
        ...(quoteLegCostUsdc ? { quoteLegCostUsdc } : {}),
      })

      // `source` tells you whether the leg costs came from Rhinestone's own
      // quote or from the clamped gas-limit fallback. Without it there is no
      // way to tell which model actually sized the permit at runtime — a
      // silent fallback just over-funds and looks identical to a good quote.
      console.log('🔧 [REGISTRATION] HCA budget:', {
        source: breakdown.source,
        total: breakdown.total,
        commitCost: breakdown.commitCost,
        registerCost: breakdown.registerCost,
        registrationPrice: breakdown.registrationPrice,
        hcaBalanceUsdc,
        ...(breakdown.fallbackReasons
          ? { fallbackReasons: breakdown.fallbackReasons }
          : {}),
      })

      // Fail loudly instead of funding off a guess.
      //
      // The budget carries no buffer any more — it is the sum of two real
      // quotes plus the price — so a fallback is not a slightly-worse estimate,
      // it is an unpriced guess that will over- or under-fund. Now that
      // auxiliary funds let the planner price a low-balance HCA, a fallback
      // means something genuinely broke and the reason is worth surfacing.
      if (breakdown.source !== 'quote') {
        throw new Error(
          `HCA budget could not be quoted (source: ${breakdown.source}). ` +
            `Refusing to size the funding permit from the fallback model. ` +
            `Reasons: ${breakdown.fallbackReasons?.join('; ') ?? 'unknown'}`,
        )
      }

      return breakdown
    })(),
    (error) => (error instanceof Error ? error : new Error(String(error))),
  )
}

const toCalls = (calls: readonly HcaCall[]): Call[] =>
  calls.map((c) => ({ to: c.to, data: c.data, value: c.value }))

const cleanLabel = (name: string): string => name.replace(/\.eth$/, '')

/**
 * The label for a call that will be signed, hashed or registered.
 *
 * `keccak256(label)` is the name's identity, so a non-canonical label buys a
 * different name than the confirm step displayed and priced. The app
 * canonicalises at the entry of the flow; this is the last line before the
 * wallet, and it refuses rather than signs.
 */
const canonicalLabel = (name: string): string => {
  const label = cleanLabel(name)

  // `normalize` throws on a label ENS can never issue; its own error says
  // which, so let it through.
  const normalized = normalize(label)

  if (normalized !== label) {
    throw new Error(
      `Refusing to register "${label}": its canonical form is "${normalized}", so it would register a different name than the one shown.`,
    )
  }

  return label
}

/** User-paid request shape shared by both legs. */
function buildUserPaidRequest(params: {
  from: Address
  chainId: number
  calls: Call[]
  sessionEnableData?: SessionEnableData
  ownerIntentLimits?: RhinestoneTransactionRequest['rhinestoneParams']['ownerIntentLimits']
  /**
   * USDC (6dp) this intent will pull into the HCA before it spends anything —
   * i.e. the funding permit's value. Omit when the batch carries no funding
   * pair. See `auxiliaryFunds` on `RhinestoneIntentParams` for why the planner
   * needs telling.
   */
  incomingUsdc?: bigint
  /** USDC (6dp) an L2 payment delivers to the HCA. */
  deliveredUsdc?: bigint
  /** The USDC the HCA pays in. Defaults to the deployment's. */
  paymentToken?: Address
}): RhinestoneTransactionRequest {
  const paymentToken =
    params.paymentToken ?? getDestinationContracts(params.chainId).usdc
  return {
    type: 'rhinestone-intent',
    from: params.from,
    chainId: params.chainId,
    rhinestoneParams: {
      calls: params.calls,
      feeAsset: 'USDC',
      paymentToken,
      ...(params.sessionEnableData
        ? { sessionEnableData: params.sessionEnableData }
        : {}),
      ...(params.ownerIntentLimits
        ? { ownerIntentLimits: params.ownerIntentLimits }
        : {}),
      ...(params.deliveredUsdc !== undefined
        ? {
            tokenRequests: [
              { address: paymentToken, amount: params.deliveredUsdc },
            ],
          }
        : {}),
      ...(params.incomingUsdc !== undefined && params.incomingUsdc > 0n
        ? {
            auxiliaryFunds: {
              [params.chainId]: { [paymentToken]: params.incomingUsdc },
            },
          }
        : {}),
    },
  }
}

/**
 * Read the HCA's USDC balance (standalone-deployment USDC). Used to skip the
 * funding permit when the HCA already holds enough from a prior registration.
 */
export function readHcaUsdcBalanceActor(input: {
  hca: Address
  publicClient: PublicClient
  chainId: number
  /** The USDC to read. Defaults to the deployment's. */
  readonly token?: Address
}): ResultAsync<bigint, Error> {
  return fromPromise(
    readContract(input.publicClient, {
      address: input.token ?? getDestinationContracts(input.chainId).usdc,
      abi: erc2612Abi,
      functionName: 'balanceOf',
      args: [input.hca],
    }),
    (error) => (error instanceof Error ? error : new Error(String(error))),
  )
}

const HCA_CREDIT_POLL_MS = 4_000
const HCA_CREDIT_WAIT_MS = 2 * 60_000

/**
 * The HCA's balance once a read shows at least `atLeast`, which a bridge that
 * landed guarantees: a lagging node still reads the balance from before it.
 * Gives the last read after `timeoutMs`, as a balance spent since never gets there.
 */
export const readHcaUsdcBalanceAtLeastActor = ResultFn(async function* (input: {
  readonly hca: Address
  readonly publicClient: PublicClient
  readonly chainId: number
  readonly token?: Address
  readonly atLeast: bigint
  readonly signal?: AbortSignal
  readonly pollIntervalMs?: number
  readonly timeoutMs?: number
}) {
  const deadline = Date.now() + (input.timeoutMs ?? HCA_CREDIT_WAIT_MS)
  let balance: bigint | undefined
  let read: Result<bigint, Error>
  do {
    read = await readHcaUsdcBalanceActor(input)
    if (read.isOk()) {
      balance = read.value
      if (balance >= input.atLeast) return ok(balance)
    }
    await sleepUnlessAborted(
      input.pollIntervalMs ?? HCA_CREDIT_POLL_MS,
      input.signal,
    )
  } while (!input.signal?.aborted && Date.now() < deadline)
  // No read succeeded, so the last one's error is the result.
  return ok(balance ?? (yield* read))
})

/**
 * Bounds a funding permit's value must satisfy before the wallet is asked to
 * sign it. Both are optional and independent — each rules out a different way
 * the value could be wrong.
 */
export interface PermitValueBounds {
  /**
   * Ceiling (in the permitted token's units) derived WITHOUT the
   * orchestrator's figures — the on-chain registration price plus a fixed
   * execution-cost margin (`hcaBudgetMaximum`). Catches a quote that is simply
   * too large, whatever the user was or was not shown.
   */
  readonly expectedMaximum?: bigint
  /**
   * The figure (same units) the user was shown for THIS debit before the
   * prompt. Catches a value that is plausible on its own but is not the one
   * consented to. Only an upward divergence beyond `withBudgetDrift` refuses:
   * being asked to approve less than was displayed has not misled anyone, and
   * the two figures come from separate quotes that legitimately drift with gas.
   */
  readonly displayedValue?: bigint
}

/** Which permit a token implements. */
export type PermitKind = 'eip2612' | 'dai-legacy'

/** The token a funding permit is signed over. */
export interface PermitToken {
  readonly address: Address
  readonly symbol: string
  readonly decimals: number
  /**
   * Which permit shape the token implements. Defaults to EIP-2612.
   *
   * Mainnet DAI predates the EIP and only has its own `permit`, so it must be
   * declared as `'dai-legacy'`. Testnet DAI mocks do implement EIP-2612.
   */
  readonly permitKind?: PermitKind
}

/**
 * What a funding permit pays for, in the words its errors use. Registration is
 * the default; standalone intents (renewal, primary name, records) pass theirs.
 */
export interface PermitPurpose {
  /** What the permit funds, e.g. "the registration". */
  readonly subject: string
  /** Where the user saw the amount, e.g. "at checkout". */
  readonly shownAt: string
  /** Why the amount can exceed the price the user saw. */
  readonly costNote: string
}

export const REGISTRATION_PERMIT_PURPOSE: PermitPurpose = {
  subject: 'the registration',
  shownAt: 'at checkout',
  costNote:
    'The funding amount covers the registration price plus the execution ' +
    'costs of both the commit and register legs, so it is larger than the ' +
    'price shown at checkout.',
}

const USDC_PERMIT_UNITS = { symbol: 'USDC', decimals: 6 } as const

/**
 * Why this permit value must not be signed, or `null` when it is in bounds.
 *
 * Pure and exported so the refusal is testable without a wallet: the whole
 * point of the check is that it happens BEFORE any signature is requested.
 * Amounts are in `token`'s units, USDC by default.
 */
export function rejectPermitValue(
  value: bigint,
  bounds: PermitValueBounds,
  token: Pick<PermitToken, 'symbol' | 'decimals'> = USDC_PERMIT_UNITS,
  purpose: PermitPurpose = REGISTRATION_PERMIT_PURPOSE,
): string | null {
  const amount = (units: bigint) =>
    `${formatUnits(units, token.decimals)} ${token.symbol}`

  if (bounds.expectedMaximum !== undefined && value > bounds.expectedMaximum) {
    return (
      `Refusing to request a signature: the funding permit would authorize ` +
      `${amount(value)}, above the expected maximum of ` +
      `${amount(bounds.expectedMaximum)} for ${purpose.subject}. ` +
      `The amount is quoted by the payment relayer and this bound is computed ` +
      `independently from the on-chain price, so a value above it means the ` +
      `quote cannot be trusted.`
    )
  }

  if (bounds.displayedValue !== undefined) {
    const allowed = withBudgetDrift(bounds.displayedValue)
    if (value > allowed) {
      return (
        `Refusing to request a signature: the funding permit would authorize ` +
        `${amount(value)}, but ${amount(bounds.displayedValue)} was shown ` +
        `${purpose.shownAt}. Please start ${purpose.subject} again so the ` +
        `amount you approve is the amount you were quoted.`
      )
    }
  }

  return null
}

/**
 * A resolved permit request: everything the wallet prompt must not happen
 * without.
 */
interface FundingPermitContext {
  readonly walletClient: WalletClient
  readonly account: NonNullable<WalletClient['account']>
  /** Current permit nonce for the wallet, read from the token. */
  readonly nonce: bigint
  /**
   * Absolute Unix timestamp the permit expires at. DAI calls it `expiry`;
   * EIP-2612 calls it `deadline`. They mean the same thing.
   */
  readonly expiry: bigint
  readonly domain: {
    readonly name: string
    readonly version: string
    readonly chainId: number
    readonly verifyingContract: Address
  }
}

/** The inputs both funding-permit shapes accept. */
export interface SignFundingPermitInput {
  wallet: Address
  hca: Address
  value: bigint
  approvalSigner: Signer
  publicClient: PublicClient
  chainId: number
  bounds?: PermitValueBounds
  /** The token permitted. Defaults to the deployment's USDC. */
  token?: PermitToken
  /** What the permit funds, for its errors. Defaults to a registration. */
  purpose?: PermitPurpose
}

/** The token and purpose a permit is signed over, with the kind defaulted. */
const fundingPermitTerms = (
  input: SignFundingPermitInput,
): {
  token: PermitToken & { permitKind: PermitKind }
  purpose: PermitPurpose
} => {
  const token = input.token ?? {
    address: getDestinationContracts(input.chainId).usdc,
    symbol: 'USDC',
    decimals: 6,
  }
  return {
    token: { ...token, permitKind: token.permitKind ?? 'eip2612' },
    purpose: input.purpose ?? REGISTRATION_PERMIT_PURPOSE,
  }
}

/**
 * Observability contract — do not remove. The resume e2e counts wallet
 * prompts by matching this exact line, because the whole cost of a resumed
 * registration is meant to be ONE permit re-signature: the permit is
 * deliberately not persisted (1h deadline, untracked nonce), so
 * `checkingAllowance → signingPermit` re-signs it. A second prompt means the
 * flow restarted rather than resumed. Values are interpolated into the string,
 * not passed as an object arg — Playwright's `msg.text()` renders object args
 * as `JSHandle@object`, which is unmatchable.
 */
const logFundingPermit = (input: SignFundingPermitInput): void => {
  console.log(
    `📊 [TRANSACTION MANAGER] Funding permit signing: wallet=${input.wallet} value=${input.value.toString()}`,
  )
}

/** The permit's EIP-712 domain, preferring ERC-5267 and falling back to getters. */
async function resolvePermitDomain(
  publicClient: PublicClient,
  token: PermitToken,
  chainId: number,
): Promise<FundingPermitContext['domain']> {
  // Prefer ERC-5267 `eip712Domain()`; fall back to `name()` + `version()`.
  // Circle's Sepolia USDC (FiatTokenV2_2) does NOT implement ERC-5267 (it
  // reverts), and its EIP-712 domain version is "2" — so the fallback MUST
  // read the token's `version()` getter, not assume "1", or the permit
  // signature is computed over the wrong domain and reverts with
  // `EIP2612: invalid signature`.
  try {
    const resolved = await getEip712Domain(publicClient, {
      address: token.address,
    })
    return {
      name: resolved.domain.name ?? '',
      version: resolved.domain.version ?? '1',
      chainId: Number(resolved.domain.chainId ?? chainId),
      verifyingContract:
        (resolved.domain.verifyingContract as Address) ?? token.address,
    }
  } catch {
    const [name, version] = await Promise.all([
      readContract(publicClient, {
        address: token.address,
        abi: erc2612Abi,
        functionName: 'name',
      }),
      // `version()` is optional on ERC-2612 tokens; default to "1" only when
      // the token doesn't expose it. DAI exposes it as the constant "1".
      readContract(publicClient, {
        address: token.address,
        abi: erc2612Abi,
        functionName: 'version',
      }).catch(() => '1'),
    ])
    return { name, version, chainId, verifyingContract: token.address }
  }
}

/**
 * Check the signer, the wallet's balance and the token's domain, in that
 * order, before either permit shape can reach the wallet.
 */
function prepareFundingPermit(
  input: SignFundingPermitInput,
  token: PermitToken & { permitKind: PermitKind },
  purpose: PermitPurpose,
): ResultAsync<FundingPermitContext, Error> {
  if (input.approvalSigner.type !== 'eoa') {
    return errAsync(
      new Error('Funding permit requires an EOA signer (the wallet).'),
    )
  }
  const walletClient = input.approvalSigner.walletClient
  const account = walletClient.account
  if (!account) {
    return errAsync(new Error('EOA wallet client has no account connected'))
  }
  if (!isAddressEqual(account.address, input.wallet)) {
    return errAsync(
      new Error(
        `Permit signer ${account.address} does not match the wallet ${input.wallet}`,
      ),
    )
  }

  return fromPromise(
    (async () => {
      const [nonce, walletBalance] = await Promise.all([
        readContract(input.publicClient, {
          address: token.address,
          abi: erc2612Abi,
          functionName: 'nonces',
          args: [input.wallet],
        }),
        readContract(input.publicClient, {
          address: token.address,
          abi: erc2612Abi,
          functionName: 'balanceOf',
          args: [input.wallet],
        }),
      ])

      // Preflight the WALLET's balance before prompting for a signature.
      //
      // A permit only authorizes a transfer; it does not make one possible. The
      // pair is honoured by `transferFrom(wallet, HCA, value)` inside the
      // session-signed commit batch, where USDC checks the balance for real. A
      // wallet short by even one 6dp unit reverts that call, and because it is
      // one leg of an atomic batch the WHOLE intent fails — surfacing from the
      // orchestrator as `Simulation failed: UnclassifiedRevert` with
      // `errorSelector: 0x00000000`, which names neither the token nor the
      // shortfall and is not in the validator's error table (see
      // DEBUGGING_INTENTS.md). Catch it here, where both numbers are known.
      //
      // This bound is NOT the one the pricing UI enforces. That screen gates on
      // the registration PRICE; `value` is the funding shortfall for the whole
      // HCA BUDGET (price + both Rhinestone leg costs), which is materially
      // larger — on Sepolia an 8.00 USDC name has run to a ~20.20 USDC budget.
      // A wallet holding between the two passes the UI and then fails
      // simulation, which is exactly the window this check closes.
      if (walletBalance < input.value) {
        const amount = (value: bigint) =>
          `${formatUnits(value, token.decimals)} ${token.symbol}`
        throw new Error(
          `Insufficient ${token.symbol} to fund ${purpose.subject}. Need ` +
            `${amount(input.value)} in ${input.wallet}, ` +
            `but it holds ${amount(walletBalance)} ` +
            `(short by ${amount(input.value - walletBalance)}). ` +
            purpose.costNote,
        )
      }

      const expiry = BigInt(
        Math.floor(Date.now() / 1000) + PERMIT_DEADLINE_SECONDS,
      )
      const domain = await resolvePermitDomain(
        input.publicClient,
        token,
        input.chainId,
      )

      return { walletClient, account, nonce, expiry, domain }
    })(),
    (error) => (error instanceof Error ? error : new Error(String(error))),
  )
}

/** Funding the HCA from an L2: `amount` is what the permit would have carried. */
export interface L2BridgePayment {
  readonly source: L2FundingSource
  readonly amount: bigint
  readonly bounds?: PermitValueBounds
  /** What checkout showed the L2 being charged, fee included. */
  readonly displayedCharge?: bigint
}

/**
 * Bridge the funding into the HCA from an L2: an intent the wallet signs
 * there, delivering `payment.amount` and running nothing on Sepolia. Across
 * runs an intent's Sepolia calls from its own handler, not the HCA, so the
 * legs stay session-signed from the HCA once it is funded.
 */
export function submitL2BridgeActor(input: {
  readonly hca: Address
  readonly payment: L2BridgePayment
  readonly signer: Signer
  readonly publicClient: PublicClient
  readonly id?: string
  /** Receives the bridge intent's id, and its escrow if any, once the orchestrator accepts it. */
  readonly onIntentSubmitted?: (
    intentId: bigint,
    escrow?: L2BridgeEscrow,
  ) => void
  /** The USDC the bridge delivers and the run pays in. Defaults to the deployment's. */
  readonly paymentToken?: Address
}): ResultAsync<string, Error> {
  const { payment, signer } = input
  // Like the permit: a refusal must never reach the wallet.
  const refusal =
    payment.bounds && rejectPermitValue(payment.amount, payment.bounds)
  if (refusal) return errAsync(new Error(refusal))
  if (signer.type !== 'rhinestone') {
    return errAsync(new Error('Paying from an L2 needs the HCA signer.'))
  }
  return fromPromise(
    (async () => {
      const chainId = requireChainId(input.publicClient, 'HCA registration')
      const request = buildUserPaidRequest({
        from: input.hca,
        chainId,
        calls: [],
        deliveredUsdc: payment.amount,
        paymentToken: input.paymentToken,
      })
      return transactionManager.startTransaction(
        {
          type: 'custom',
          request: {
            ...request,
            rhinestoneParams: {
              ...request.rhinestoneParams,
              onIntentSubmitted: input.onIntentSubmitted,
            },
          },
        },
        // The wallet signs this one itself, so no session goes with it.
        {
          type: 'rhinestone',
          account: signer.account,
          config: signer.config,
          l2Funding: payment.source,
          l2DisplayedCharge: payment.displayedCharge,
        },
        {
          id: input.id,
          description: `Pay from ${payment.source.chain.name}`,
          publicClient: input.publicClient,
          timeout: 120_000,
          // A resend would ask the wallet to sign a second payment.
          retryCount: 0,
        },
      )
    })(),
    (error) => (error instanceof Error ? error : new Error(String(error))),
  )
}

const L2_BRIDGE_POLL_MS = 4_000
const L2_BRIDGE_WAIT_MS = 10 * 60_000

/**
 * How long after its id reaches the machine a bridge can still be claimed: its
 * permit's deadline is at most this far past signing, which came first.
 */
export const L2_BRIDGE_CLAIMABLE_MS =
  Number(L2_BRIDGE_MAX_PERMIT_LIFETIME_S) * 1_000

/** What a bridge's status settles it as, or undefined to keep waiting. */
const l2BridgeVerdict = (
  status: string | null,
  claimableUntil: number,
): 'landed' | 'dead' | undefined => {
  if (status === 'FILLED' || status === 'COMPLETED') return 'landed'
  if (status === 'FAILED' || status === 'EXPIRED') return 'dead'
  // A submission whose answer was lost may still arrive until then.
  if (status === 'NOT_FOUND' && Date.now() >= claimableUntil) return 'dead'
  return undefined
}

/** Reads what a bridge's escrow holds on its source chain. */
export type ReadL2BridgeEscrow = (
  escrow: L2BridgeEscrow,
) => ResultAsync<L2BridgeEscrowState, L2BridgeEscrowReadError>

/** Thrown while a bridge's escrow still holds a payment the orchestrator gave up on. */
export class L2BridgeHeldError extends TaggedError('L2BridgeHeldError')<{
  message: string
  escrow: L2BridgeEscrow
}> {}

/** What the user is told; a stored date no `Date` can hold is left out. */
export function heldL2BridgeMessage(refundableAt: number): string {
  const held =
    'Your earlier payment left your wallet but has not arrived, so you are ' +
    'not asked to pay again.'
  const date = new Date(refundableAt)
  return Number.isNaN(date.getTime())
    ? `${held} If it does not arrive, it is refunded to your wallet.`
    : `${held} If it does not arrive, it is refunded to your wallet after ${date.toISOString().slice(0, 10)}.`
}

/**
 * What a bridge the orchestrator gave up on left behind. Its escrow may have
 * taken the payment all the same: held, it must not be paid a second time;
 * delivered, it landed after all.
 */
function settleDeadL2Bridge(
  escrow: L2BridgeEscrow | undefined,
  readEscrow: ReadL2BridgeEscrow | undefined,
): ResultAsync<'landed' | 'dead', Error> {
  if (!escrow) return okAsync('dead')
  if (!readEscrow) {
    return errAsync(
      new L2BridgeEscrowReadError({
        message: 'Cannot check the earlier L2 payment, so not paying again.',
        cause: undefined,
      }),
    )
  }
  return readEscrow(escrow).andThen(
    (state): Result<'landed' | 'dead', Error> => {
      switch (state) {
        case 'held':
          return err(
            new L2BridgeHeldError({
              message: heldL2BridgeMessage(escrow.refundableAt),
              escrow,
            }),
          )
        case 'delivered':
          return ok('landed')
        case 'released':
          return ok('dead')
      }
    },
  )
}

/**
 * Settle a bridge an earlier attempt (or tab) already sent before paying
 * again: `'landed'` once it filled, `'dead'` once the orchestrator gives up on
 * it, or once it is still unknown to the orchestrator after `claimableUntil`.
 * Anything else keeps waiting, and running out of time is an error, so an
 * unconfirmed payment is never followed by a second one. A dead bridge with an
 * `escrow` is settled by what the escrow holds; see `settleDeadL2Bridge`.
 */
export function awaitL2BridgeActor(input: {
  readonly intentId: bigint
  /** Epoch ms past which the bridge's permit can no longer be claimed. */
  readonly claimableUntil: number
  readonly fetchIntentStatus?: (
    intentId: bigint,
    signal?: AbortSignal,
  ) => Promise<string | null>
  /** Where the bridge held the payment before delivering it, if it did. */
  readonly escrow?: L2BridgeEscrow
  readonly readEscrow?: ReadL2BridgeEscrow
  readonly signal?: AbortSignal
  readonly pollIntervalMs?: number
  readonly timeoutMs?: number
}): ResultAsync<'landed' | 'dead', Error> {
  const { fetchIntentStatus, signal } = input
  if (!fetchIntentStatus) {
    return errAsync(
      new Error('Cannot check the earlier L2 payment, so not paying again.'),
    )
  }
  const deadline = Date.now() + (input.timeoutMs ?? L2_BRIDGE_WAIT_MS)
  return fromPromise(
    (async () => {
      while (!signal?.aborted && Date.now() < deadline) {
        const verdict = l2BridgeVerdict(
          await fetchIntentStatus(input.intentId, signal),
          input.claimableUntil,
        )
        if (verdict) return verdict
        await sleepUnlessAborted(
          input.pollIntervalMs ?? L2_BRIDGE_POLL_MS,
          signal,
        )
      }
      throw new Error(
        'The earlier L2 payment has not settled yet, so not paying again. ' +
          'Try again in a few minutes.',
      )
    })(),
    (error) => (error instanceof Error ? error : new Error(String(error))),
  ).andThen((verdict) =>
    verdict === 'dead'
      ? settleDeadL2Bridge(input.escrow, input.readEscrow)
      : okAsync(verdict),
  )
}

/**
 * Sign the HCA funding permit — the SECOND (and last) wallet prompt:
 * EIP-2612 permit with `owner = wallet`, `spender = HCA`, `value = budget`.
 *
 * NOT a registrar allowance: the registrar is paid by the HCA itself inside
 * the reveal batch (`approve(price)` from the HCA's own balance).
 *
 * `value` ultimately traces back to figures the orchestrator returned over
 * HTTP, so callers pass {@link PermitValueBounds} and this refuses outright
 * rather than prompting. Both are optional because one caller (a `hcaBudget`
 * override supplied by the app itself) has no orchestrator figure to bound.
 */
export function signFundingPermitActor(
  input: SignFundingPermitInput,
): ResultAsync<PermitSignature, Error> {
  const { token, purpose } = fundingPermitTerms(input)

  // Before anything else, including the RPC reads: a refusal must never reach
  // the wallet, and must not depend on a network round-trip succeeding first.
  const refusal = input.bounds
    ? rejectPermitValue(input.value, input.bounds, token, purpose)
    : null
  if (refusal) return errAsync(new Error(refusal))

  return prepareFundingPermit(input, token, purpose).andThen((context) =>
    fromPromise(
      (async () => {
        logFundingPermit(input)

        const signature = await signTypedData(context.walletClient, {
          account: context.account,
          domain: context.domain,
          types: {
            Permit: [
              { name: 'owner', type: 'address' },
              { name: 'spender', type: 'address' },
              { name: 'value', type: 'uint256' },
              { name: 'nonce', type: 'uint256' },
              { name: 'deadline', type: 'uint256' },
            ],
          },
          primaryType: 'Permit',
          message: {
            owner: input.wallet,
            spender: input.hca,
            value: input.value,
            nonce: context.nonce,
            deadline: context.expiry,
          },
        })

        const { r, s, v, yParity } = parseSignature(signature)

        return {
          owner: input.wallet,
          spender: input.hca,
          value: input.value,
          deadline: context.expiry,
          v: Number(v ?? BigInt(yParity + 27)),
          r,
          s,
        } satisfies PermitSignature
      })(),
      (error) => (error instanceof Error ? error : new Error(String(error))),
    ),
  )
}

/**
 * Sign DAI's legacy funding permit.
 *
 * Mainnet DAI predates EIP-2612 and signs a different struct: `holder`,
 * `spender`, `nonce`, `expiry`, `allowed`, with no per-value amount. The
 * on-chain `permit` can only set the allowance to `type(uint256).max` (or
 * zero), so `allowed` is always `true` and the caller must disclose the
 * unlimited allowance to the user before this is called.
 *
 * `expiry` is absolute, like EIP-2612's `deadline`, so the same one-hour
 * deadline applies. The nonce is the same `nonces(address)` getter.
 */
export function signDaiFundingPermitActor(
  input: SignFundingPermitInput,
): ResultAsync<DaiPermitSignature, Error> {
  const { token, purpose } = fundingPermitTerms(input)

  // Same order as the EIP-2612 signer: refuse a bad value before any RPC.
  const refusal = input.bounds
    ? rejectPermitValue(input.value, input.bounds, token, purpose)
    : null
  if (refusal) return errAsync(new Error(refusal))

  return prepareFundingPermit(input, token, purpose).andThen((context) =>
    fromPromise(
      (async () => {
        logFundingPermit(input)

        const signature = await signTypedData(context.walletClient, {
          account: context.account,
          domain: context.domain,
          types: {
            Permit: [
              { name: 'holder', type: 'address' },
              { name: 'spender', type: 'address' },
              { name: 'nonce', type: 'uint256' },
              { name: 'expiry', type: 'uint256' },
              { name: 'allowed', type: 'bool' },
            ],
          },
          primaryType: 'Permit',
          message: {
            holder: input.wallet,
            spender: input.hca,
            nonce: context.nonce,
            expiry: context.expiry,
            allowed: true,
          },
        })

        const { r, s, v, yParity } = parseSignature(signature)

        return {
          holder: input.wallet,
          spender: input.hca,
          nonce: context.nonce,
          expiry: context.expiry,
          allowed: true,
          v: Number(v ?? BigInt(yParity + 27)),
          r,
          s,
        } satisfies DaiPermitSignature
      })(),
      (error) => (error instanceof Error ? error : new Error(String(error))),
    ),
  )
}

/**
 * A signed funding permit in whichever shape the token implements.
 *
 * Carries `kind` alongside the signature so the caller encodes the matching
 * `permit(...)` overload instead of inferring it from the address.
 */
export type FundingPermit =
  | ({ readonly kind: 'eip2612' } & PermitSignature)
  | ({ readonly kind: 'dai-legacy' } & DaiPermitSignature)

/** Sign the permit `input.token` actually implements, defaulting to EIP-2612. */
export function signFundingPermitForTokenActor(
  input: SignFundingPermitInput,
): ResultAsync<FundingPermit, Error> {
  const kind = input.token?.permitKind ?? 'eip2612'
  if (kind === 'dai-legacy') {
    return signDaiFundingPermitActor(input).map((permit) => ({
      kind,
      ...permit,
    }))
  }
  return signFundingPermitActor(input).map((permit) => ({ kind, ...permit }))
}

/**
 * Commit leg: fund the HCA (when needed) and submit the commitment — ONE
 * user-paid request. Normally session-signed; a proven delegated-wallet
 * permit incompatibility uses an exact approval and owner-signed setup.
 * Deploys the HCA lazily when absent.
 * Generates the secret + commitment here so the reveal binds to the exact same
 * inputs.
 */
export function submitFundingAndCommitActor(input: {
  readonly name: string
  readonly wallet: Address
  readonly hca: Address
  readonly duration: bigint
  readonly referrer?: Hex
  readonly permit?: PermitSignature
  readonly sessionEnable?: HcaSessionEnableParams
  readonly signer: Signer
  readonly publicClient: PublicClient
  readonly id?: string
  readonly approvalFallback?: RegistrationFundingApproval
  readonly signal?: AbortSignal
  /** The USDC the permit moves and the HCA pays in. Defaults to the deployment's. */
  readonly paymentToken?: Address
}): ResultAsync<
  { txId: string; resolverAddress: Address; commitment: CommitmentData },
  Error
> {
  return ResultFn(async function* () {
    const chainId = yield* fromSync(
      () => requireChainId(input.publicClient, 'HCA registration'),
      (cause) => new RegistrationFundingError({ cause }),
    )
    const paymentToken =
      input.paymentToken ?? getDestinationContracts(chainId).usdc
    const label = yield* fromSync(
      () => canonicalLabel(input.name),
      (cause) => new RegistrationFundingError({ cause }),
    )
    const resolverAddress = computeResolverAddress({ chainId, hca: input.hca })
    // Fresh secret per attempt; the reveal reuses all of these commitment inputs.
    const secret = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
    const commitment = yield* fromPromise(
      readCommitment({
        publicClient: input.publicClient,
        chainId,
        label,
        wallet: input.wallet,
        secret,
        resolver: resolverAddress,
        duration: input.duration,
        referrer: input.referrer,
      }),
      (cause) => new RegistrationFundingError({ cause }),
    )
    const commitCall = buildCommitCall({ chainId, commitment })
    const buildRequest = (funding: {
      readonly authority: 'session' | 'owner'
      readonly calls: readonly Call[]
      readonly incomingUsdc: bigint
    }) =>
      buildUserPaidRequest({
        from: input.hca,
        chainId,
        calls: [...funding.calls, commitCall],
        sessionEnableData:
          funding.authority === 'session'
            ? input.sessionEnable?.enableData
            : undefined,
        ownerIntentLimits:
          funding.authority === 'owner'
            ? getRegistrationOwnerIntentLimits({
                refundToken: paymentToken,
                enableData: input.sessionEnable?.enableData,
                signer: input.signer,
              })
            : undefined,
        ...(funding.incomingUsdc > 0n
          ? { incomingUsdc: funding.incomingUsdc }
          : {}),
        paymentToken,
      })
    const funding = yield* prepareRegistrationFunding({
      ...input,
      chainId,
      token: paymentToken,
      permit: input.permit,
      approvalFallback: input.approvalFallback,
      signal: input.signal,
      validateOwnerSetup: (planned) => {
        if (input.signer.type !== 'rhinestone' || !input.publicClient.chain)
          return errAsync(
            new RegistrationFundingError({
              cause:
                'The owner setup signer and funding network are unavailable.',
            }),
          )
        return preflightOwnerIntentQuote({
          request: buildRequest(planned),
          account: input.signer.account,
          chain: input.publicClient.chain,
        })
      },
    })
    // A bare pull is outside the session policy. The owner signs this setup
    // intent only; the machine retains its original session signer for reveal.
    const signer = yield* getRegistrationCommitSigner({
      authority: funding.authority,
      signer: input.signer,
    })
    const request = buildRequest(funding)
    if (funding.authority === 'owner') {
      const allowance = yield* fromPromise(
        input.publicClient.readContract({
          address: paymentToken,
          abi: erc2612Abi,
          functionName: 'allowance',
          args: [input.wallet, input.hca],
        }),
        (cause) => new RegistrationFundingError({ cause }),
      )
      if (allowance !== funding.incomingUsdc)
        return err(
          new RegistrationFundingError({
            cause:
              'The USDC allowance changed. Review a fresh registration attempt before continuing.',
          }),
        )
    }
    if (input.approvalFallback && funding.authority === 'owner') {
      yield* assertHcaFundingWallet({
        ...input.approvalFallback,
        publicClient: input.publicClient,
        owner: input.wallet,
        chainId,
        signal: input.signal,
        operation: 'registration',
      })
    }
    // No detached attempt can enqueue an intent after its last asynchronous read.
    const txId = yield* fromSync(
      () => {
        input.signal?.throwIfAborted()
        return transactionManager.startTransaction(
          { type: 'custom', request },
          signer,
          {
            id: input.id,
            description: `Set up registration for ${label}.eth`,
            publicClient: input.publicClient,
            timeout: 120_000,
            ...(funding.authority === 'owner' ? { retryCount: 0 } : {}),
          },
        )
      },
      (cause) => new RegistrationFundingError({ cause }),
    )
    return ok({ txId, resolverAddress, commitment: { commitment, secret } })
  })()
}

/**
 * Verify that THIS flow's reveal registered the name — a pass sends the machine
 * to `success`, so "some registration exists" is not enough. Status, owner and
 * resolver are all caller-supplied `register` args, and registration is
 * permissionless in the owner, so an attacker can match all three.
 *
 * `commitmentAt == 0` is the unforgeable check: the preimage holds our secret,
 * `register` deletes what it consumes and `commit` only writes. Every path into
 * `commitmentCooldown` confirms the commitment first, so zero means consumed.
 */
export function verifyHcaRegistrationActor(
  input: {
    name: string
    wallet: Address
    hca: Address
    publicClient: PublicClient
    /** The commitment this flow's reveal consumed. */
    commitment: Hash
    /** Duration the commitment bound, to check the expiry we paid for. */
    duration: bigint
    /** The reveal intent's orchestrator id, when a resumed run persisted one. */
    intentId?: bigint
    /**
     * Orchestrator status lookup. `'FAILED'`/`'EXPIRED'` short-circuits the
     * grace poll — that intent will never fill, so polling the registry is
     * waiting for a state that cannot appear. Anything else (PENDING, null,
     * a thrown fetch) is inconclusive and falls back to the poll. Receives the
     * actor's abort signal so CANCEL interrupts the underlying request.
     */
    fetchIntentStatus?: (
      intentId: bigint,
      signal?: AbortSignal,
    ) => Promise<string | null>
  } & VerifyPollOptions,
): ResultAsync<
  {
    verified: boolean
    registeredToOther: boolean
    isUnregistered: boolean
    reason?: string
  },
  Error
> {
  const readRegistryState = async (): Promise<{
    verified: boolean
    registeredToOther: boolean
    isUnregistered: boolean
    reason?: string
  }> => {
    const chainId = requireChainId(input.publicClient, 'HCA registration')
    const contracts = getDestinationContracts(chainId)
    const label = canonicalLabel(input.name)
    const expectedResolver = computeResolverAddress({
      chainId,
      hca: input.hca,
    })

    const [state, registryResolver, registrySubregistry, commitTime] =
      await Promise.all([
        readContract(input.publicClient, {
          address: contracts.ethRegistry,
          abi: permissionedRegistryGetStateSnippet,
          functionName: 'getState',
          args: [BigInt(keccak256(stringToHex(label)))],
        }),
        readContract(input.publicClient, {
          address: contracts.ethRegistry,
          abi: permissionedRegistryGetResolverSnippet,
          functionName: 'getResolver',
          args: [label],
        }),
        readContract(input.publicClient, {
          address: contracts.ethRegistry,
          abi: permissionedRegistryGetSubregistrySnippet,
          functionName: 'getSubregistry',
          args: [label],
        }),
        readContract(input.publicClient, {
          address: contracts.ethRegistrar,
          abi: ethRegistrarCommitmentsSnippet,
          functionName: 'commitmentAt',
          args: [input.commitment],
        }),
      ])

    // Lost the race: registered, but to another wallet. No retry can win it
    // back, so the caller must stop rather than resubmit the reveal.
    const registeredToOther =
      Number(state.status) === STATUS_REGISTERED &&
      !isAddressEqual(state.latestOwner, input.wallet)

    const reason = firstFailure([
      [
        Number(state.status) === STATUS_REGISTERED,
        `label is not REGISTERED (status ${Number(state.status)})`,
      ],
      [
        isAddressEqual(state.latestOwner, input.wallet),
        `owner is ${state.latestOwner}, expected the wallet ${input.wallet}`,
      ],
      [
        isAddressEqual(registryResolver, expectedResolver),
        `resolver is ${registryResolver}, expected the HCA resolver ${expectedResolver}`,
      ],
      [
        // Our reveal sets none, and whoever did set it owns every name
        // beneath this one.
        isAddressEqual(registrySubregistry, zeroAddress),
        `subregistry is ${registrySubregistry}, expected none — this registration is not ours`,
      ],
      [
        BigInt(commitTime) === 0n,
        `our commitment is unconsumed (recorded at ${commitTime}), so a different reveal registered this name`,
      ],
      [
        BigInt(state.expiry) + EXPIRY_SLACK_SECONDS >=
          BigInt(Math.floor(Date.now() / 1000)) + input.duration,
        `expiry ${state.expiry} is shorter than the ${input.duration}s registered`,
      ],
    ])

    return reason
      ? {
          verified: false,
          registeredToOther,
          // Nothing holds the label: the reveal never landed, so `reason` can
          // only restate that. Callers then keep the failure that stopped it.
          isUnregistered: Number(state.status) !== STATUS_REGISTERED,
          reason,
        }
      : { verified: true, registeredToOther: false, isUnregistered: false }
  }

  // A definitive FAILED / EXPIRED from the orchestrator means the fill can
  // never land — the only thing the grace window would add is 30 seconds of
  // false hope in front of the retry screen. Anything else (PENDING, no id,
  // an unreachable orchestrator) is inconclusive and keeps the poll.
  const isRevealIntentDead = async (): Promise<boolean> => {
    if (input.intentId === undefined || !input.fetchIntentStatus) return false
    const status = await input.fetchIntentStatus(input.intentId, input.signal)
    return status === 'FAILED' || status === 'EXPIRED'
  }

  // Grace-polls: a Rhinestone intent keeps filling server-side after the tab
  // closes, so a resumed run reaches here before the reveal has confirmed.
  return fromPromise(
    pollUntilVerified(readRegistryState, {
      ...input,
      isDefinitivelyDead: isRevealIntentDead,
    }),
    (error) => (error instanceof Error ? error : new Error(String(error))),
  )
}

/** The first unmet condition's message, or `undefined` when all hold. */
function firstFailure(
  checks: readonly [boolean, string][],
): string | undefined {
  return checks.find(([held]) => !held)?.[1]
}

/**
 * Reveal leg: re-read the CURRENT price, then submit the exact-ordered reveal
 * batch session-signed (no wallet prompt). It carries the same session
 * authorization as the commit: the validator keeps no session state.
 */
export function submitRevealBatchActor(input: {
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
  /** Receives the orchestrator's intent id the moment the intent is accepted. */
  onIntentSubmitted?: (intentId: bigint) => void
  /** The USDC the registrar is paid in. Defaults to the deployment's. */
  readonly paymentToken?: Address
}): ResultAsync<string, Error> {
  return fromPromise(
    (async () => {
      const chainId = requireChainId(input.publicClient, 'HCA registration')
      const paymentToken =
        input.paymentToken ?? getDestinationContracts(chainId).usdc
      const label = canonicalLabel(input.name)

      const resolverAddress = computeResolverAddress({
        chainId,
        hca: input.hca,
      })

      // Price MUST be read immediately before the reveal, never cached.
      const price = await readRegisterPrice({
        publicClient: input.publicClient,
        chainId,
        label,
        duration: input.duration,
        paymentToken,
      })

      const resolverDeployed = await isResolverDeployed({
        publicClient: input.publicClient,
        chainId,
        hca: input.hca,
      })

      const clearAddrReverse = input.primaryName
        ? await hasAddrReverseResolver({
            publicClient: input.publicClient,
            chainId,
            wallet: input.wallet,
          })
        : false

      const revealCalls = buildRevealBatch({
        chainId,
        hca: input.hca,
        resolver: resolverAddress,
        resolverDeployed,
        label,
        wallet: input.wallet,
        secret: input.secret,
        price,
        duration: input.duration,
        referrer: input.referrer,
        paymentToken,
        ...(input.primaryName
          ? { setPrimaryName: input.primaryName, clearAddrReverse }
          : {}),
      })

      const request = buildUserPaidRequest({
        from: input.hca,
        chainId,
        calls: toCalls(revealCalls),
        sessionEnableData: input.sessionEnable?.enableData,
        paymentToken,
      })

      const txId = transactionManager.startTransaction(
        {
          type: 'custom',
          request: input.onIntentSubmitted
            ? {
                ...request,
                rhinestoneParams: {
                  ...request.rhinestoneParams,
                  onIntentSubmitted: input.onIntentSubmitted,
                },
              }
            : request,
        },
        input.signer,
        {
          id: input.id,
          description: `Register ${label}.eth`,
          publicClient: input.publicClient,
          timeout: 120_000,
          initiatingWalletAddress: input.wallet,
        },
      )

      return txId
    })(),
    (error) => (error instanceof Error ? error : new Error(String(error))),
  )
}
