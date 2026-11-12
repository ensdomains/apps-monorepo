/**
 * Standalone-HCA session construction (scoped SmartSessions).
 *
 * A "session" here is a scoped ERC-7579 SmartSession on the standalone
 * `HCAOwnerAndSessionValidator` — NOT the old ephemeral-owner model. The wallet
 * signs ONE multi-chain authorization up front (before route selection). The
 * validator is stateless: nothing is enabled on-chain, and EVERY session-signed
 * intent carries that authorization plus the session config as its
 * `enableData` (envelope mode 0x05). No ENABLE transaction or call.
 *
 * The authorization covers the HCA alone. Never add another account's session
 * to it: the SDK encodes an action-less session as SUDO with no expiry, which a
 * generic account's SmartSession module would honour.
 *
 * Field orders in the salt encoders are EXACT and load-bearing (they must match
 * the on-chain validator + the reference `liveHcaRhinestoneRegistration`
 * script). Do not reorder.
 */

import type {
  ChainSessionConfig,
  RhinestoneAccount,
  Session,
} from '@rhinestone/sdk'
import { getPermissionId } from '@rhinestone/sdk/smart-sessions'
import {
  errAsync,
  fromPromise,
  fromSafePromise,
  okAsync,
  type ResultAsync,
} from 'neverthrow'
import {
  type Account,
  type Address,
  type Chain,
  encodeAbiParameters,
  type Hex,
  keccak256,
  type PublicClient,
  parseAbi,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import {
  SessionAuthorizationSignerError,
  SessionEnableError,
} from '../../errors'
import { type DestinationContracts, getDestinationContracts } from './manifest'
import { LEGACY_REFUND_CAPS, type RefundCaps } from './refund-caps'
import { isOwnerSessionAuthorization } from './session-authorization'

const standaloneHcaAbi = parseAbi([
  'function ownerAndSessionNonce() view returns (address owner, uint96 sessionNonce)',
])

type SdkSessionEnableData = NonNullable<ChainSessionConfig['enableData']>

/** The session limits the validator re-derives the permission salt from. */
export type HcaSessionConfig = NonNullable<
  SdkSessionEnableData['hcaSessionConfig']
>

/**
 * Per-session enable-data (the value passed to the Rhinestone signer). NOTE:
 * this is NOT the raw authorization bytes — each entry references the session
 * by index into the signed session set. Only the destination entry carries
 * the HCA nonce.
 *
 * `hcaSessionNonce` and `hcaSessionConfig` are the ENS SDK patch's
 * standalone-HCA fields, required here: the patch packs them into the proof
 * the validator checks on every session-signed intent.
 */
export type SessionEnableData = SdkSessionEnableData & {
  readonly hcaSessionNonce: bigint
  readonly hcaSessionConfig: HcaSessionConfig
}

/** Standalone sessions bind the permission to one HCA address. */
export type StandaloneHcaSession = Session & {
  readonly account: Address
  readonly salt: Hex
}

/** One chain digest entry from `SessionDetails.hashesAndChainIds`. */
export type ChainDigest = SessionEnableData['hashesAndChainIds'][number]

export interface DestinationSessionParams {
  /** Live SDK account (used for getSessionDetails / signEnableSession). */
  readonly rhinestoneAccount: RhinestoneAccount
  /** Public client for reading `ownerAndSessionNonce()` on existing HCAs. */
  readonly publicClient: PublicClient
  readonly chain: Chain
  readonly hca: Address
  /** The HCA's owner, who must sign the authorization; a deployed HCA's on-chain owner takes precedence. */
  readonly owner: Address
  /** The resolver this session is bound to (a PermissionedResolver proxy). */
  readonly resolver: Address
  /** Ephemeral session key (single ECDSA session owner). */
  readonly sessionAccount: Account
  /** Session expiry (unix seconds). */
  readonly validUntil: bigint
  /** Whether the HCA already has code (determines the nonce source). */
  readonly alreadyDeployed: boolean
  /**
   * The refund caps to authorize (see `refund-caps.ts`). Defaults to the
   * legacy caps.
   */
  readonly refundCaps?: RefundCaps
  /** The token its intents refund gas in, and the only one their permit may pull; default the deployment's USDC. */
  readonly refundToken?: Address
}

export interface DestinationSessionResult {
  readonly session: StandaloneHcaSession
  readonly permissionId: Hex
  readonly enableData: SessionEnableData
  readonly hcaSessionNonce: bigint
  readonly validUntil: bigint
  readonly refundCaps: RefundCaps
  readonly refundToken: Address
}

/**
 * Compute the destination (HCA-side) session salt. EXACT field order:
 * uint96 nonce, uint48 validUntil, address resolver, address refundToken,
 * uint96 maxRefundExchangeRate, uint48 maxRefundGasOverhead,
 * uint96 maxRefundAmount. Caps default to `LEGACY_REFUND_CAPS`.
 */
export function computeDestinationSessionSalt(params: {
  readonly hcaSessionNonce: bigint
  readonly validUntil: bigint
  readonly resolver: Address
  readonly refundToken: Address
  readonly maxRefundExchangeRate?: bigint
  readonly maxRefundGasOverhead?: bigint
  readonly maxRefundAmount?: bigint
}): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: 'uint96' },
        { type: 'uint48' },
        { type: 'address' },
        { type: 'address' },
        { type: 'uint96' },
        { type: 'uint48' },
        { type: 'uint96' },
      ],
      [
        params.hcaSessionNonce,
        Number(params.validUntil),
        params.resolver,
        params.refundToken,
        params.maxRefundExchangeRate ??
          LEGACY_REFUND_CAPS.maxRefundExchangeRate,
        Number(
          params.maxRefundGasOverhead ??
            LEGACY_REFUND_CAPS.maxRefundGasOverhead,
        ),
        params.maxRefundAmount ?? LEGACY_REFUND_CAPS.maxRefundAmount,
      ],
    ),
  )
}

/**
 * Read the HCA session nonce, and the owner the validator checks. Undeployed
 * HCAs use nonce 0 and have no on-chain owner yet; deployed HCAs must read
 * `ownerAndSessionNonce()` before a new authorization.
 */
async function readSessionNonce(params: {
  publicClient: PublicClient
  hca: Address
  alreadyDeployed: boolean
}): Promise<{ readonly nonce: bigint; readonly owner: Address | undefined }> {
  if (!params.alreadyDeployed) return { nonce: 0n, owner: undefined }
  const [owner, nonce] = await params.publicClient.readContract({
    address: params.hca,
    abi: standaloneHcaAbi,
    functionName: 'ownerAndSessionNonce',
  })
  return { nonce, owner }
}

/**
 * Build + sign the destination HCA session authorization (same-chain route).
 *
 * This is the FIRST wallet prompt. The returned `enableData` goes to the
 * Rhinestone signer with every session-signed intent; nothing is enabled
 * on-chain.
 */
export function createDestinationSession(
  params: DestinationSessionParams,
): ResultAsync<
  DestinationSessionResult,
  SessionEnableError | SessionAuthorizationSignerError
> {
  return fromPromise(
    (async () => {
      const refundToken =
        params.refundToken ?? getDestinationContracts(params.chain.id).usdc
      const refundCaps = params.refundCaps ?? LEGACY_REFUND_CAPS
      const { nonce: hcaSessionNonce, owner } = await readSessionNonce({
        publicClient: params.publicClient,
        hca: params.hca,
        alreadyDeployed: params.alreadyDeployed,
      })

      const salt = computeDestinationSessionSalt({
        hcaSessionNonce,
        validUntil: params.validUntil,
        resolver: params.resolver,
        refundToken,
        ...refundCaps,
      })

      const session: StandaloneHcaSession = {
        chain: params.chain,
        account: params.hca,
        salt,
        owners: { type: 'ecdsa', accounts: [params.sessionAccount] },
      }

      const permissionId = getPermissionId(session)

      // ONE multi-chain authorization signature (destination only for now).
      const details = withSessionAuthorizationDomain(
        await params.rhinestoneAccount.experimental_getSessionDetails([
          session,
        ]),
        getDestinationContracts(params.chain.id).sessionAuthorizationDomain,
      )
      const userSignature =
        await params.rhinestoneAccount.experimental_signEnableSession(details)

      const enableData: SessionEnableData = {
        userSignature,
        hashesAndChainIds: details.hashesAndChainIds,
        sessionToEnableIndex: 0,
        hcaSessionNonce,
        hcaSessionConfig: buildHcaSessionConfig({
          chainId: params.chain.id,
          sessionKey: params.sessionAccount.address,
          validUntil: params.validUntil,
          resolver: params.resolver,
          refundCaps,
          refundToken,
        }),
      }

      return {
        owner: owner ?? params.owner,
        result: {
          session,
          permissionId,
          enableData,
          hcaSessionNonce,
          validUntil: params.validUntil,
          refundCaps,
          refundToken,
        },
      }
    })(),
    (error: unknown) =>
      new SessionEnableError({
        message: 'Failed to create destination HCA session authorization',
        cause: error,
      }),
  ).andThen(({ owner, result }) =>
    fromSafePromise(
      isOwnerSessionAuthorization({
        owner,
        chainId: params.chain.id,
        hashesAndChainIds: result.enableData.hashesAndChainIds,
        userSignature: result.enableData.userSignature,
      }),
    ).andThen((isOwner) =>
      isOwner
        ? okAsync(result)
        : errAsync(
            new SessionAuthorizationSignerError({
              cause: new Error(
                `Session authorization does not recover to the HCA owner ${owner}`,
              ),
            }),
          ),
    ),
  )
}

type SessionDetails = Awaited<
  ReturnType<RhinestoneAccount['experimental_getSessionDetails']>
>

/** Replaces the SDK's Smart Session domain when the validator expects its own. */
function withSessionAuthorizationDomain(
  details: SessionDetails,
  domain: DestinationContracts['sessionAuthorizationDomain'],
): SessionDetails {
  if (!domain) return details
  return { ...details, data: { ...details.data, domain } }
}

/**
 * The session config the SDK packs into the enable proof. The validator hashes
 * these (with the HCA nonce) back into the permission salt, so they must be the
 * exact values `computeDestinationSessionSalt` used.
 */
export function buildHcaSessionConfig(params: {
  readonly chainId: number
  readonly sessionKey: Address
  readonly validUntil: bigint
  readonly resolver: Address
  /** The caps the session was authorized with. Defaults to the legacy caps. */
  readonly refundCaps?: RefundCaps
  /** The session's refund token. Defaults to the deployment's USDC. */
  readonly refundToken?: Address
}): HcaSessionConfig {
  const caps = params.refundCaps ?? LEGACY_REFUND_CAPS
  return {
    sessionKey: params.sessionKey,
    validUntil: Number(params.validUntil),
    resolver: params.resolver,
    refundToken:
      params.refundToken ?? getDestinationContracts(params.chainId).usdc,
    maxRefundExchangeRate: caps.maxRefundExchangeRate,
    maxRefundGasOverhead: Number(caps.maxRefundGasOverhead),
    maxRefundAmount: caps.maxRefundAmount,
  }
}

/**
 * Rebuild the SDK `Session` object from a stored/persisted session, WITHOUT a
 * new wallet prompt. Recomputes the exact salt (so the `permissionId` matches)
 * and re-derives the ephemeral session-key account from its private key.
 *
 * Used on resume: the app persists the scalar fields (nonce, validUntil,
 * resolver, key) and rebuilds the `Session` + `SessionEnableData` to hand to
 * the Rhinestone signer.
 */
export function rebuildDestinationSession(params: {
  readonly chain: Chain
  readonly hca: Address
  readonly resolver: Address
  readonly hcaSessionNonce: bigint
  readonly validUntil: bigint
  readonly sessionPrivateKey: Hex
  /** The caps the session was authorized with. Defaults to the legacy caps. */
  readonly refundCaps?: RefundCaps
  /** The session's refund token. Defaults to the deployment's USDC. */
  readonly refundToken?: Address
}): { session: StandaloneHcaSession; permissionId: Hex } {
  const salt = computeDestinationSessionSalt({
    hcaSessionNonce: params.hcaSessionNonce,
    validUntil: params.validUntil,
    resolver: params.resolver,
    refundToken:
      params.refundToken ?? getDestinationContracts(params.chain.id).usdc,
    ...(params.refundCaps ?? LEGACY_REFUND_CAPS),
  })
  const session: StandaloneHcaSession = {
    chain: params.chain,
    account: params.hca,
    salt,
    owners: {
      type: 'ecdsa',
      accounts: [privateKeyToAccount(params.sessionPrivateKey)],
    },
  }
  return { session, permissionId: getPermissionId(session) }
}
