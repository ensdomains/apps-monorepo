/**
 * Standalone-HCA contract manifest.
 *
 * Provenance, per chain:
 *   - Sepolia: the 2026-12-07 Sepolia v2 redeploy, contracts-v2
 *     `contracts/deployments/sepolia` @ `2d1a5f27` (pull request 511).
 *   - Mainnet: the 2026-10-26 v2 namespace (first written 2026-10-02). It
 *     lists addresses but no deploy blocks, so the factory block below was
 *     read on chain.
 *
 * ENS-side addresses come from ensjs (ensdomains/ensjs#461 for Sepolia, #423
 * for mainnet). The rest are pinned below because ensjs does not expose them
 * yet.
 *
 * Re-point the remaining hardcoded extras to `getChainContractAddress(...)`
 * when ensjs exposes them. Until then, this local, chain-keyed table remains
 * the complete source. Keep it grouped per chain so a redeploy is a
 * single-block edit.
 *
 * SDK patch SHA-256: 805bf1463590449f22dea003cae7f68471945c029cb685406c54af47a18714bf
 * (byte-identical to contracts-v2 `patches/@rhinestone%2Fsdk@1.8.0.patch` @ 2d1a5f27,
 * the patch built for this deployment's validator). It reads the factory,
 * implementation, validator and proxy logic from the account config, so the
 * same pinned SDK works on both chains.
 */

import { ensL1Contracts, supportedL1Chains } from '@ensdomains/ensjs/chain'
import { type Address, encodeAbiParameters, keccak256, stringToHex } from 'viem'
import { mainnet, sepolia } from 'viem/chains'

/**
 * The ENS-side contracts are sourced from ensjs, which is the source of truth
 * for the deployment the apps ship against. The standalone-HCA extras below
 * stay hardcoded only because ensjs has no entry for them yet.
 */
const ensjsSepolia = ensL1Contracts[supportedL1Chains.sepolia]
const ensjsMainnet = ensL1Contracts[supportedL1Chains.mainnet]

export const SEPOLIA_CHAIN_ID = sepolia.id

export const STANDALONE_HCA_VERSION = 'ens-standalone-1.1.0' as const
export const ONCHAIN_ACCOUNT_ID = 'ens-standalone-hca.1.1.0' as const
export const USER_SALT = 0n

/** Contracts on a supported registration chain. */
export interface DestinationContracts {
  readonly standaloneHcaFactory: Address
  readonly standaloneHcaImplementation: Address
  readonly hcaOwnerAndSessionValidator: Address
  readonly verifiableFactory: Address
  readonly verifiableFactoryProxyLogic: Address
  /** Block where this VerifiableFactory was deployed; used as the log-scan floor. */
  readonly verifiableFactoryDeployBlock: bigint
  readonly permissionedResolverImpl: Address
  /** VerifiableFactory for UserRegistry proxies; HCAs and resolvers stay on `verifiableFactory`. */
  readonly userRegistryFactory: Address
  /** The `proxyLogic` of `userRegistryFactory`, hashed into every registry proxy address. */
  readonly userRegistryFactoryProxyLogic: Address
  readonly ethRegistrar: Address
  readonly ethRegistry: Address
  readonly rootRegistry: Address
  readonly migrationHelper: Address
  readonly unlockedMigrationController: Address
  readonly lockedMigrationController: Address
  /** Allowlist used to identify legacy public resolvers during migration. */
  readonly publicResolverSet: Address
  /** Implementation deployed for user registries recreated during migration. */
  readonly userRegistryImpl: Address
  /** Implementation deployed for wrapper registries created by locked migration. */
  readonly wrapperRegistryImpl: Address
  /** Replacement/default resolver written during migration. */
  readonly publicResolverV2: Address
  readonly defaultReverseRegistrarHcaAdapter: Address
  /** The `addr.reverse` adapter; the reveal clears a shadowing entry through it. */
  readonly reverseRegistrarHcaAdapter: Address
  /** The v1 registry, which holds the `addr.reverse` resolver. */
  readonly legacyRegistry: Address
  readonly usdc: Address
  /**
   * EIP-712 domain this chain's validator expects on the session
   * authorization. Unset: the SDK's default Smart Session domain.
   */
  readonly sessionAuthorizationDomain?: {
    readonly name: string
    readonly version: string
  }
}

export const DESTINATION_CONTRACTS: Record<number, DestinationContracts> = {
  [sepolia.id]: {
    standaloneHcaFactory: ensjsSepolia.ensHcaFactory.address,
    verifiableFactory: ensjsSepolia.ensVerifiableFactory.address,
    permissionedResolverImpl: ensjsSepolia.ensPermissionedResolverImpl.address,
    ethRegistrar: ensjsSepolia.ensEthRegistrar.address,
    ethRegistry: ensjsSepolia.ensRegistry.address,
    // HCA-aware: resolves an HCA caller to its owner through the standalone
    // HCA factory's `authorizedOwnerOf`.
    migrationHelper: ensjsSepolia.ensMigrationHelper.address,
    unlockedMigrationController:
      ensjsSepolia.ensUnlockedMigrationController.address,
    lockedMigrationController:
      ensjsSepolia.ensLockedMigrationController.address,
    userRegistryImpl: ensjsSepolia.ensUserRegistryImpl.address,
    userRegistryFactory: ensjsSepolia.ensUserRegistryFactory.address,
    defaultReverseRegistrarHcaAdapter:
      ensjsSepolia.ensDefaultReverseRegistrarAdapter.address,
    reverseRegistrarHcaAdapter: ensjsSepolia.ensReverseRegistrarAdapter.address,
    legacyRegistry: ensjsSepolia.ensLegacyRegistry.address,

    // Not in ensjs yet — contracts-v2 `deployments/sepolia` @ 2d1a5f27.
    //
    // The validator pins the whole registration batch: it rebuilds the
    // expected `deployProxy` calldata and compares keccak hashes, and only
    // accepts known selectors on known targets. Its `VERIFIABLE_PROXY_LOGIC()`,
    // `PERMITTED_RESOLVER_IMPL()`, `VERIFIABLE_FACTORY()`, `ETH_REGISTRY()` and
    // `DEFAULT_REVERSE_REGISTRAR_HCA_ADAPTER()` and
    // `REVERSE_REGISTRAR_HCA_ADAPTER()` getters all agree with the
    // values in this table. Re-read them after any redeploy.
    //
    // The implementation is the one the factory approves
    // (`approvedImplementations`), and was constructed with this validator.
    standaloneHcaImplementation: '0x33A32aecf5309Da11d03bf21478e6B7c41D9F75e',
    hcaOwnerAndSessionValidator: '0xD7B6F9a5778354791184EBdaC88C68e8D737730a',
    // Not deployed as its own artifact — VerifiableFactory creates it in its
    // constructor and exposes it as the immutable `proxyLogic`, so this is read
    // off `ensVerifiableFactory` above. It MUST stay paired with that factory:
    // it is the EIP-1167 runtime hashed into every CREATE2 proxy address.
    verifiableFactoryProxyLogic: '0x9F055d8fAec47A2255EEB6fEF42DaC3ee834aFB6',
    verifiableFactoryDeployBlock: 12_287_099n,
    // Sepolia registries still deploy through `ensVerifiableFactory`.
    userRegistryFactoryProxyLogic: '0x9F055d8fAec47A2255EEB6fEF42DaC3ee834aFB6',
    rootRegistry: '0x256E2630f8d137066320Be9c5cD8fa9766E428F0',
    publicResolverSet: '0xBEc5CDa9e4fA356680779Ef7a7A94b7743A0a56E',
    wrapperRegistryImpl: '0x5e3F47539C2f3792a8eBF71E420F957dDf07f5DC',
    publicResolverV2: '0x744dA9061F3Bfb2e4FBfBC76d312B590126b471C',
    sessionAuthorizationDomain: { name: 'ENS HCA Authorization', version: '1' },

    // MockUSDC (L1 Sepolia only), the token the Explorer pays in and the
    // api-worker faucet mints. The registrar's oracle accepts it and the
    // orchestrator lists it (`ensUSDC4`), so the intent fee and refund settle in it.
    usdc: ensjsSepolia.usdc.address,
  },
  [mainnet.id]: {
    standaloneHcaFactory: ensjsMainnet.ensHcaFactory.address,
    verifiableFactory: ensjsMainnet.ensVerifiableFactory.address,
    permissionedResolverImpl: ensjsMainnet.ensPermissionedResolverImpl.address,
    ethRegistrar: ensjsMainnet.ensEthRegistrar.address,
    ethRegistry: ensjsMainnet.ensRegistry.address,
    unlockedMigrationController:
      ensjsMainnet.ensUnlockedMigrationController.address,
    lockedMigrationController:
      ensjsMainnet.ensLockedMigrationController.address,
    migrationHelper: ensjsMainnet.ensMigrationHelper.address,
    // Matches WRAPPER_REGISTRY_IMPL() on the current locked controller.
    wrapperRegistryImpl: '0xe86A4ef4d7A210aAA1d6A9594fC7Add7cD2Cf888',
    userRegistryImpl: ensjsMainnet.ensUserRegistryImpl.address,
    userRegistryFactory: ensjsMainnet.ensUserRegistryFactory.address,
    defaultReverseRegistrarHcaAdapter:
      ensjsMainnet.ensDefaultReverseRegistrarAdapter.address,
    reverseRegistrarHcaAdapter: ensjsMainnet.ensReverseRegistrarAdapter.address,
    legacyRegistry: ensjsMainnet.ensLegacyRegistry.address,
    // Canonical mainnet USDC. The registrar charges it; the funding permit
    // and the intent fee are denominated in it.
    usdc: ensjsMainnet.usdc.address,

    // Not in ensjs. These are from the 2026-10-26 mainnet namespace; the
    // validator's factory, proxy logic, resolver, registry and reverse
    // registrar getters return the values below (checked 2026-10-27).
    //
    // Keep the implementation paired with this deployment's validator.
    standaloneHcaImplementation: '0x116F462FA078ec0009e9b25DCd60309E70aaC4F4',
    hcaOwnerAndSessionValidator: '0xa818428ed2F3F949bdc71b8A15bDD7B5D27ce938',
    // The factory deploys this in its constructor and exposes it as
    // proxyLogic, so it is read from ensVerifiableFactory above. Keep the two
    // in sync: proxy addresses are derived from this bytecode.
    verifiableFactoryProxyLogic: '0x8E77da0dAb32EfCc1C75e0Bd0e17680EBe0b1414',
    // First block with code, 2026-10-02 — ~76 minutes before the namespace
    // write, so proxies exist in between. This is the fromBlock for the
    // proxy scan; the namespace block would be too late.
    verifiableFactoryDeployBlock: 26_105_299n,
    // `proxyLogic()` of `ensUserRegistryFactory` (0x6B9B…053F).
    userRegistryFactoryProxyLogic: '0x573a82d5EB7C88d041056168678bF328fe3520c0',
    rootRegistry: '0x2553c09bE6447BeFfdB86FA622ad41fB8f77A91e',
    publicResolverSet: '0xfFCedA021CBDF20f1a66ebbef32E49d208cAbf62',
    publicResolverV2: '0x66f9F566fF2f26309C1Bd9134388478A801dA3e1',
  },
}

/**
 * Resolve the destination contract table for a chain, throwing a clear error if
 * the chain is not a supported registration chain.
 */
export function getDestinationContracts(chainId: number): DestinationContracts {
  const contracts = DESTINATION_CONTRACTS[chainId]
  if (!contracts) {
    throw new Error(
      `No standalone-HCA destination contracts configured for chain ${chainId}`,
    )
  }
  return contracts
}

/**
 * `ROLES.ALL` from contracts-v2 `script/deploy-constants.ts` — every nibble set
 * to 1 (role bit per 4-bit group), NOT all bits set. Verified against the
 * `feat/hca-final-maybe` branch.
 */
export const ROLES_ALL =
  0x1111111111111111111111111111111111111111111111111111111111111111n

export const COIN_TYPE_ETH = 60n

/**
 * Default registration duration (1 year). Duration is part of the commitment
 * hash, so the SAME value must flow through makeCommitment → register; builders
 * take it as a parameter and this is only the app-level default.
 */
export const DEFAULT_REGISTRATION_DURATION = 31536000n

export const DEFAULT_SESSION_VALIDITY_SECONDS = 24 * 60 * 60

// Session gas-refund CAPS (baked into the destination session salt via
// `computeDestinationSessionSalt`). These bound the executor reimbursement the
// orchestrator may pull from the HCA inside a session action — the on-chain
// `HCAOwnerAndSessionValidator._checkGasRefund` reverts `GasRefundNotAllowed()`
// (wrapped by the emissary as `InvalidSignature()`) when the orchestrator's
// quoted refund exceeds any cap. They are NOT the amount actually charged; they
// are ceilings.
//
// `MAX_REFUND_AMOUNT` and `MAX_REFUND_EXCHANGE_RATE` are fixed: they grow with
// gas and ETH prices, and they are the dollar bound on what a session can let
// the executor pull. `MAX_REFUND_GAS_OVERHEAD` is only the FLOOR of the
// overhead cap — Rhinestone encodes its relay fee as `fee ÷ gas price` gas
// units, so the quoted overhead grows as gas gets CHEAPER, and the real cap is
// sized per session from a live quote (see `refund-caps.ts`).
//
// These three values are also what every session stored before per-session
// caps existed was signed with (`LEGACY_REFUND_CAPS`). Changing them breaks
// those sessions' permission IDs — do not, without bumping the storage key.
export const MAX_REFUND_EXCHANGE_RATE = 20_000_000_000n
export const MAX_REFUND_GAS_OVERHEAD = 500_000n
export const MAX_REFUND_AMOUNT = 100_000_000n // 100 USDC ceiling

/**
 * Derive the per-HCA resolver salt passed to `VerifiableFactory.deployProxy`.
 *
 * The doc says "the frontend selects one resolver salt for the HCA"; we make
 * that selection deterministic per HCA so the same HCA always resolves to the
 * same resolver proxy (one stable resolver per HCA, reusable across
 * registrations under the same session).
 *
 * NOTE: this deploys a **PermissionedResolver** proxy — initialized with
 * `PermissionedResolver.initialize(HCA, ROLES.ALL, [])`. The `"OwnedResolver"`
 * string below is only a domain-separator seed inside the salt derivation
 * (matching the reference `liveHcaRhinestoneRegistration` script); it does NOT
 * mean an OwnedResolver contract is deployed.
 *
 * Returns a `uint256` (bigint) — `deployProxy`'s `salt` arg — not a `bytes32`.
 */
export function computeResolverSalt(hca: Address): bigint {
  return BigInt(
    keccak256(
      encodeAbiParameters(
        [
          { name: 'id', type: 'bytes32' },
          { name: 'owner', type: 'address' },
          { name: 'version', type: 'uint256' },
        ],
        [keccak256(stringToHex('OwnedResolver')), hca, 0n],
      ),
    ),
  )
}
