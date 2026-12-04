import {
  buildHcaOwnerExecutionCall,
  computeResolverAddress,
  computeResolverSalt,
  getDestinationContracts,
  ROLES_ALL,
} from '@ens-apps/smart-account'
import type { Call } from '@ens-apps/transaction-manager'
import { labelToCanonicalId } from '@ensdomains/ensjs/utils/v2'
import { permissionedResolverGrantRootRolesSnippet } from '@ensdomains/ensjs-abi/v2/permissionedResolver'
import { verifiableFactoryDeployProxySnippet } from '@ensdomains/ensjs-abi/v2/verifiableFactory'
import {
  type Address,
  encodeFunctionData,
  type Hex,
  isAddressEqual,
  namehash,
  zeroAddress,
} from 'viem'

import { PERMISSIONED_RESOLVER_ABI } from '../contracts/abis'
import { V2_CONTRACTS } from '../contracts/addresses'
import {
  buildMigrationHelperCall,
  type MigrationHelperNameInput,
} from './buildMigrationHelperCall'
import {
  flattenProfileInnerCalls,
  wrapInnerCallsAsMulticall,
} from './buildProfileReplayCalls'
import { buildRoleGrantCall } from './buildRoleGrantCalls'
import {
  type ClassifiedName,
  type DirectClassifiedName,
  FUSES,
  hasFuse,
} from './classifyNames'
import { parentUserRegistryFor } from './currentParentRegistries'
import {
  computeExpectedWrapperRegistry,
  type DirectMigrationRoute,
  orderDirectMigrationNamesParentFirst,
} from './directMigrationRoutes'
import {
  createMigrationData,
  type MigrationData,
  resolverFor,
} from './encodeMigration'
import type { Profile } from './fetchV1Profiles'
import { profileMapKey } from './fetchV1Profiles'
import {
  type CanExtendExpiryGrant,
  canExtendExpiryGrantFor,
  directMigrationExpiry,
} from './migrationExpiry'
import type { MigrationResolverWriter } from './migrationInvariants'
import {
  computeRetainedManagerResolverAddress,
  computeRetainedManagerResolverSalt,
  needsRetainedManagerResolver,
  RETAINED_MANAGER_RECORD_ROLES,
} from './retainedManagerResolver'
import {
  buildRegisterCopiedSubnameCall,
  buildUserRegistrySetupCalls,
  computeUserRegistrySalt,
} from './userRegistryMigration'

const ROOT_NAME = '0x00' as const
const ROOT_RESOURCE = 0n
const ROLE_REGISTRAR = 1n << 0n
const ROLE_RENEW = 1n << 16n
const ROLE_SET_RESOLVER = 1n << 24n
const ROLE_CAN_NAME = 1n << 120n
const ROLE_UPGRADE = 1n << 124n
const ROLE_CAN_TRANSFER_ADMIN = 1n << 156n

type AtomicMigrationExecutionPhase =
  | 'resolver-deployment'
  | 'wallet-co-admin-grant'
  | 'user-registry-deployment'
  | 'user-registry-wallet-grant'
  | 'user-registry-parent'
  | 'migrate'
  | 'subregistry-attachment'
  | 'copy-register'
  | 'manager-role-grant'
  | 'profile-replay'

export type AtomicMigrationInnerExecution = {
  readonly phase: AtomicMigrationExecutionPhase
  /** First name, retained for single-name UI/profile accounting. */
  readonly name: string
  /** Every name included by this call (multiple for ERC-1155 batches). */
  readonly names: readonly string[]
  readonly call: Call
  /**
   * Profile replay only: the resolver setters before `multicall` wrapping, so
   * the owner wallet can merge every name's records into one call.
   */
  readonly innerCalls?: readonly Hex[]
}

/**
 * A profile replay the owner wallet sends itself. The unwrapped `innerCalls`
 * are required here: a wallet execution that carried no calls would silently
 * never write its records, so it cannot be represented.
 */
export type AtomicMigrationWalletExecution = AtomicMigrationInnerExecution & {
  readonly phase: 'profile-replay'
  readonly innerCalls: readonly Hex[]
}

export type AtomicMigrationRegistryPath =
  | {
      readonly type: 'eth-registry-2ld'
      readonly registry: Address
      readonly label: string
      readonly resource: bigint
    }
  | {
      /** A locked or emancipated child lives in its parent's deterministic WrapperRegistry. */
      readonly type: 'parent-wrapper-registry'
      readonly registry: Address
      readonly label: string
      readonly resource: bigint
    }
  | {
      readonly type: 'parent-subregistry'
      readonly rootRegistry: Address
      readonly parentName: string
      readonly label: string
      readonly resource: bigint
    }

type ResolverImplementationExpectation = {
  readonly id: string
  readonly type: 'resolver-implementation'
  readonly name: string
  readonly resolver: Address
  readonly factory: Address
  readonly expectedImplementation: Address
  readonly deployer: Address
  readonly salt: bigint
}

type ResolverRootRolesExpectation = {
  readonly isExact?: boolean
  readonly id: string
  readonly type: 'resolver-root-roles'
  readonly name: string
  readonly resolver: Address
  readonly account: Address
  readonly rootName: Hex
  readonly roleBitmap: bigint
}

type WalletNameRolesExpectation = {
  readonly isExact?: boolean
  readonly id: string
  readonly type: 'wallet-name-roles'
  readonly name: string
  readonly resolver: Address
  readonly account: Address
  readonly rootName: Hex
  readonly roleBitmap: bigint
}

type NameOwnerExpectation = {
  readonly id: string
  readonly type: 'name-owner'
  readonly name: string
  readonly label: string
  readonly node: Hex
  readonly resource: bigint
  readonly tokenType: ClassifiedName['tokenType']
  readonly registryPath: AtomicMigrationRegistryPath
  readonly expectedOwner: Address
}

type NameResolverExpectation = {
  readonly id: string
  readonly type: 'name-resolver'
  readonly name: string
  readonly label: string
  readonly node: Hex
  readonly resource: bigint
  readonly registryPath: AtomicMigrationRegistryPath
  readonly expectedResolver: Address
}

type NameOwnerRolesExpectation = {
  readonly id: string
  readonly type: 'name-owner-roles'
  readonly name: string
  readonly registryPath: AtomicMigrationRegistryPath
  readonly resource: bigint
  readonly account: Address
  readonly roleBitmap: bigint
}

type WrapperSubregistryExpectation = {
  readonly id: string
  readonly type: 'wrapper-subregistry'
  readonly name: string
  readonly node: Hex
  readonly label: string
  readonly registryPath: AtomicMigrationRegistryPath
  readonly factory: Address
  readonly expectedImplementation: Address
  readonly expectedWrapperRegistry: Address
}

type WrapperRootRolesExpectation = {
  readonly id: string
  readonly type: 'wrapper-root-roles'
  readonly name: string
  readonly label: string
  readonly registryPath: AtomicMigrationRegistryPath
  readonly resource: typeof ROOT_RESOURCE
  readonly account: Address
  readonly roleBitmap: bigint
}

type UserRegistryImplementationExpectation = {
  readonly id: string
  readonly type: 'user-registry-implementation'
  readonly name: string
  readonly registry: Address
  readonly factory: Address
  readonly expectedImplementation: Address
  readonly deployer: Address
  readonly salt: bigint
}

type UserRegistryRootRolesExpectation = {
  readonly id: string
  readonly type: 'user-registry-root-roles'
  readonly name: string
  readonly registry: Address
  readonly account: Address
  readonly roleBitmap: bigint
}

type UserRegistryParentExpectation = {
  readonly id: string
  readonly type: 'user-registry-parent'
  readonly name: string
  readonly registry: Address
  readonly expectedParentRegistry: Address
  readonly expectedParentLabel: string
}

type NameSubregistryExpectation = {
  readonly id: string
  readonly type: 'name-subregistry'
  readonly name: string
  readonly label: string
  readonly registryPath: AtomicMigrationRegistryPath
  readonly expectedSubregistry: Address
}

type NameExpiryExpectation = {
  readonly id: string
  readonly type: 'name-expiry'
  readonly name: string
  readonly registryPath: AtomicMigrationRegistryPath
  readonly resource: bigint
  readonly expectedExpiry: bigint
  /** Older recovery snapshots did not retain the actual reservation expiry. */
  readonly canUseLegacyReservationExpiry?: boolean
}

type ManagerRoleExpectation = {
  readonly id: string
  readonly type: 'manager-role'
  readonly name: string
  readonly label: string
  readonly registry: Address
  readonly resource: bigint
  readonly account: Address
  readonly roleBitmap: bigint
}

type ProfileTextExpectation = {
  readonly id: string
  readonly type: 'profile-text'
  readonly name: string
  readonly node: Hex
  readonly resolver: Address
  readonly key: string
  readonly value: string
}

type ProfileAddressExpectation = {
  readonly id: string
  readonly type: 'profile-address'
  readonly name: string
  readonly node: Hex
  readonly resolver: Address
  readonly coinType: bigint
  readonly value: Hex
}

type ProfileContenthashExpectation = {
  readonly id: string
  readonly type: 'profile-contenthash'
  readonly name: string
  readonly node: Hex
  readonly resolver: Address
  readonly value: Hex
}

type ProfileAbiExpectation = {
  readonly id: string
  readonly type: 'profile-abi'
  readonly name: string
  readonly node: Hex
  readonly resolver: Address
  readonly contentType: bigint
  readonly value: Hex
}

type ProfileInterfaceExpectation = {
  readonly id: string
  readonly type: 'profile-interface'
  readonly name: string
  readonly node: Hex
  readonly resolver: Address
  readonly interfaceId: Hex
  readonly implementer: Address
}

export type AtomicMigrationVerificationExpectation =
  | ResolverImplementationExpectation
  | ResolverRootRolesExpectation
  | WalletNameRolesExpectation
  | NameOwnerExpectation
  | NameResolverExpectation
  | NameOwnerRolesExpectation
  | WrapperSubregistryExpectation
  | WrapperRootRolesExpectation
  | UserRegistryImplementationExpectation
  | UserRegistryRootRolesExpectation
  | UserRegistryParentExpectation
  | NameSubregistryExpectation
  | NameExpiryExpectation
  | ManagerRoleExpectation
  | ProfileTextExpectation
  | ProfileAddressExpectation
  | ProfileContenthashExpectation
  | ProfileAbiExpectation
  | ProfileInterfaceExpectation

export type AtomicMigrationNameExecution = {
  readonly classified: ClassifiedName
  readonly directRoute: DirectMigrationRoute | null
  readonly migrationData: MigrationData | null
  readonly innerExecutions: readonly AtomicMigrationInnerExecution[]
  /**
   * Profile replays the owner wallet must send because the HCA lost the
   * resolver's roles. Empty whenever the HCA is the writer.
   */
  readonly walletExecutions: readonly AtomicMigrationWalletExecution[]
  readonly verificationExpectations: readonly AtomicMigrationVerificationExpectation[]
}

export type AtomicMigrationBatch = {
  readonly index: number
  readonly names: readonly string[]
  readonly operations: readonly {
    readonly name: string
    readonly action: ClassifiedName['action']
  }[]
  readonly nameExecutions: readonly AtomicMigrationNameExecution[]
  readonly innerExecutions: readonly AtomicMigrationInnerExecution[]
  readonly outerCall: Call
  /**
   * Records the HCA cannot write, merged into one owner-wallet call. Sent
   * before `outerCall` so a failed replay never leaves a name migrated with its
   * records missing.
   */
  readonly walletCall: Call | null
  readonly estimatedGas: bigint
  /** Gas for `walletCall`; `0n` when there is none. */
  readonly walletEstimatedGas: bigint
  readonly verificationExpectations: readonly AtomicMigrationVerificationExpectation[]
}

export type AtomicMigrationBatchPlan = {
  readonly resolver: Address
  readonly batches: readonly AtomicMigrationBatch[]
}

type AtomicMigrationGasEstimateRequest = {
  readonly call: Call
  readonly names: readonly string[]
  readonly innerExecutions: readonly AtomicMigrationInnerExecution[]
  /** Set when the owner wallet writes records the HCA cannot. */
  readonly walletCall: Call | null
  readonly walletExecutions: readonly AtomicMigrationInnerExecution[]
}

type AtomicMigrationGasEstimate = {
  readonly outerGas: bigint
  readonly walletGas: bigint
}

type EstimateAtomicMigrationBatchGas = (
  request: AtomicMigrationGasEstimateRequest,
) => AtomicMigrationGasEstimate | Promise<AtomicMigrationGasEstimate>

export class AtomicMigrationNameGasLimitExceededError extends Error {
  readonly ensName: string
  readonly estimatedGas: bigint
  readonly maxOuterGas: bigint

  constructor(params: {
    readonly ensName: string
    readonly estimatedGas: bigint
    readonly maxOuterGas: bigint
  }) {
    super(
      `Atomic migration for "${params.ensName}" estimated at ${params.estimatedGas} gas; exceeds outer executeByOwner limit ${params.maxOuterGas}`,
    )
    this.name = 'AtomicMigrationNameGasLimitExceededError'
    this.ensName = params.ensName
    this.estimatedGas = params.estimatedGas
    this.maxOuterGas = params.maxOuterGas
  }
}

export type BuildAtomicMigrationBatchesParams = {
  readonly chainId: number
  readonly hca: Address
  readonly wallet: Address
  readonly classified: readonly ClassifiedName[]
  /** Full selected tree retained while execution removes completed nodes. */
  readonly registryContext?: readonly ClassifiedName[]
  /** Completed parents whose name now points at a certified replacement registry. */
  readonly currentParentRegistries?: ReadonlyMap<string, Address>
  readonly directRoutes: ReadonlyMap<string, DirectMigrationRoute>
  readonly directMigrationExpiries?: ReadonlyMap<string, bigint>
  readonly profiles: ReadonlyMap<Hex, Profile>
  readonly defaultResolver?: Address
  readonly resolverDeployed: boolean
  readonly walletCoAdminGranted: boolean
  readonly deployedManagerResolvers?: ReadonlySet<string>
  /**
   * Which account writes the resolver's records (default `'hca'`). `'wallet'`
   * means the HCA lost its roles: the co-admin grant step is skipped, the HCA
   * root-roles expectation is dropped, and every profile replay moves to a
   * separate owner-wallet call sent before the batch.
   */
  readonly resolverWriter?: MigrationResolverWriter
  readonly maxOuterGas: bigint
  readonly estimateBatchGas: EstimateAtomicMigrationBatchGas
  /** Execution only: return once the leading executable batch is known. */
  readonly firstBatchOnly?: boolean
  /** Preview only: cumulative names whose groups have a usable gas estimate. */
  readonly onNamesEstimated?: (names: readonly string[]) => void | Promise<void>
  /** Preview-derived leading batch size used to seed live gas discovery. */
  readonly initialBatchSize?: number
}

const expectationId = (
  name: string,
  expectation: AtomicMigrationVerificationExpectation['type'],
  detail?: string,
): string => `${name}:${expectation}${detail ? `:${detail}` : ''}`

const registryPathFor = (name: ClassifiedName): AtomicMigrationRegistryPath => {
  const resource = labelToCanonicalId(name.label)
  const is2ld =
    name.tokenType === 'unwrapped' ||
    name.tokenType === 'unlocked' ||
    name.tokenType === 'locked-2ld'

  if (is2ld) {
    return {
      type: 'eth-registry-2ld',
      registry: V2_CONTRACTS.ETHRegistry,
      label: name.label,
      resource,
    }
  }

  if (!name.parentName) {
    throw new Error(
      `Cannot build verification registry path for "${name.domain.name}" without a parent`,
    )
  }

  // The route certified this registry before signing. Walking subregistry
  // pointers instead would fail while an expired parent hides its pointer.
  if (
    name.tokenType === 'locked-child' ||
    name.tokenType === 'detached-child'
  ) {
    return {
      type: 'parent-wrapper-registry',
      registry: computeExpectedWrapperRegistry({ name: name.parentName }),
      label: name.label,
      resource,
    }
  }

  return {
    type: 'parent-subregistry',
    rootRegistry: V2_CONTRACTS.ETHRegistry,
    parentName: name.parentName,
    label: name.label,
    resource,
  }
}

const isLockedName = (name: ClassifiedName): name is DirectClassifiedName =>
  name.action === 'migrate' &&
  (name.tokenType === 'locked-2ld' || name.tokenType === 'locked-child')

const orderPlannedNamesParentFirst = (
  names: readonly ClassifiedName[],
): readonly ClassifiedName[] => {
  const byName = new Map<string, ClassifiedName>()
  for (const name of names) {
    if (byName.has(name.domain.name)) {
      throw new Error(
        `Migration selection contains duplicate name "${name.domain.name}"`,
      )
    }
    byName.set(name.domain.name, name)
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const ordered: ClassifiedName[] = []

  const visit = (name: ClassifiedName): void => {
    const ensName = name.domain.name
    if (visited.has(ensName)) return
    if (visiting.has(ensName)) {
      throw new Error(`Migration selection contains a cycle at "${ensName}"`)
    }
    visiting.add(ensName)
    if (name.parentName) {
      const parent = byName.get(name.parentName)
      if (parent) visit(parent)
    }
    visiting.delete(ensName)
    visited.add(ensName)
    ordered.push(name)
  }

  for (const name of names) visit(name)
  return ordered
}

const buildUserRegistryAddresses = (params: {
  readonly hca: Address
  readonly registryContext: readonly ClassifiedName[]
  readonly currentParentRegistries?: ReadonlyMap<string, Address>
}): ReadonlyMap<string, Address> => {
  const parentNames = new Set(
    params.registryContext.flatMap((name) =>
      name.action === 'copy' && name.parentName ? [name.parentName] : [],
    ),
  )
  const currentParentRegistries =
    params.currentParentRegistries ?? new Map<string, Address>()
  return new Map(
    [...parentNames].map((parentName) => [
      parentName,
      parentUserRegistryFor({
        hca: params.hca,
        parentName,
        currentParentRegistries,
      }),
    ]),
  )
}

const parentRegistryFor = (params: {
  readonly name: ClassifiedName
  readonly userRegistries: ReadonlyMap<string, Address>
}): Address => {
  if (params.name.parentName === 'eth') return V2_CONTRACTS.ETHRegistry
  if (!params.name.parentName) {
    throw new Error(
      `Cannot locate parent registry for "${params.name.domain.name}"`,
    )
  }
  const registry = params.userRegistries.get(params.name.parentName)
  if (!registry) {
    throw new Error(
      `No UserRegistry planned for parent "${params.name.parentName}"`,
    )
  }
  return registry
}

/** Mirrors LockedWrapperReceiver._tokenRoleBitmapFromFuses(). */
export const lockedNameOwnerRoleBitmap = (
  fuses: bigint,
  options: { readonly canExtendExpiryGrant?: CanExtendExpiryGrant } = {},
): bigint => {
  let roleBitmap = 0n
  if (
    options.canExtendExpiryGrant !== 'max-expiry' &&
    hasFuse(fuses, FUSES.CAN_EXTEND_EXPIRY)
  ) {
    roleBitmap |= ROLE_RENEW
  }
  if (!hasFuse(fuses, FUSES.CANNOT_SET_RESOLVER)) {
    roleBitmap |= ROLE_SET_RESOLVER
  }
  if (!hasFuse(fuses, FUSES.CANNOT_BURN_FUSES)) {
    roleBitmap |= roleBitmap << 128n
  }
  if (!hasFuse(fuses, FUSES.CANNOT_TRANSFER)) {
    roleBitmap |= ROLE_CAN_TRANSFER_ADMIN
  }
  return roleBitmap
}

/** Mirrors LockedWrapperReceiver._subregistryRoleBitmapFromFuses(). */
export const lockedWrapperRootRoleBitmap = (fuses: bigint): bigint => {
  let roleBitmap = ROLE_RENEW | ROLE_UPGRADE | ROLE_CAN_NAME
  if (!hasFuse(fuses, FUSES.CANNOT_CREATE_SUBDOMAIN)) {
    roleBitmap |= ROLE_REGISTRAR
  }
  if (!hasFuse(fuses, FUSES.CANNOT_BURN_FUSES)) {
    roleBitmap |= roleBitmap << 128n
  }
  return roleBitmap
}

const buildResolverDeploymentCall = (params: {
  readonly chainId: number
  readonly hca: Address
  readonly salt: bigint
  readonly wallet: Address
  readonly manager: Address | null
  readonly managerRoles: bigint
}): Call => {
  const contracts = getDestinationContracts(params.chainId)
  const initializeData = encodeFunctionData({
    abi: PERMISSIONED_RESOLVER_ABI,
    functionName: 'initialize',
    args: [
      [
        { account: params.hca, roleBitmap: ROLES_ALL },
        ...(params.manager
          ? [
              { account: params.wallet, roleBitmap: ROLES_ALL },
              ...(isAddressEqual(params.manager, params.wallet)
                ? []
                : [
                    {
                      account: params.manager,
                      roleBitmap: params.managerRoles,
                    },
                  ]),
            ]
          : []),
      ],
      [],
    ],
  })

  return {
    to: contracts.verifiableFactory,
    data: encodeFunctionData({
      abi: verifiableFactoryDeployProxySnippet,
      functionName: 'deployProxy',
      args: [contracts.permissionedResolverImpl, params.salt, initializeData],
    }),
    value: 0n,
  }
}

/**
 * Grants the wallet every role on the resolver's root resource, alongside the
 * HCA. `authorizeNameRoles(ROOT_NAME, ...)` did this before; the V2 resolver
 * scopes roles to the root resource or to a setter argument, never to a name.
 */
const buildWalletCoAdminCall = (params: {
  readonly resolver: Address
  readonly wallet: Address
}): Call => ({
  to: params.resolver,
  data: encodeFunctionData({
    abi: permissionedResolverGrantRootRolesSnippet,
    functionName: 'grantRootRoles',
    args: [ROLES_ALL, params.wallet],
  }),
  value: 0n,
})

const profileForName = (
  name: ClassifiedName,
  profiles: ReadonlyMap<Hex, Profile>,
): { readonly node: Hex; readonly profile: Profile } | null => {
  if (name.resolverStrategy !== 'to-owned-permres') return null

  const node = namehash(name.domain.name) as Hex
  const profile = profiles.get(profileMapKey(node))
  if (!profile) return null

  const hasRecords =
    profile.texts.length > 0 ||
    profile.addresses.length > 0 ||
    profile.contentHash !== null ||
    profile.abis.length > 0 ||
    profile.interfaces.length > 0
  return hasRecords ? { node, profile } : null
}

type BuildNameExecutionParams = {
  readonly directMigrationExpiries?: ReadonlyMap<string, bigint>
  readonly chainId: number
  readonly hca: Address
  readonly wallet: Address
  readonly classified: ClassifiedName
  readonly directRoute: DirectMigrationRoute | null
  readonly userRegistries: ReadonlyMap<string, Address>
  readonly resolver: Address
  readonly resolverSalt: bigint
  readonly resolverManager: Address | null
  readonly managerRoles: bigint
  readonly defaultResolver: Address
  readonly profiles: ReadonlyMap<Hex, Profile>
  readonly resolverWriter: MigrationResolverWriter
  readonly includeResolverVerification: boolean
  readonly includeResolverDeployment: boolean
  readonly includeWalletCoAdminGrant: boolean
}

type NameExecutionFragment = {
  readonly innerExecutions: readonly AtomicMigrationInnerExecution[]
  readonly walletExecutions: readonly AtomicMigrationWalletExecution[]
  readonly verificationExpectations: readonly AtomicMigrationVerificationExpectation[]
}

const EMPTY_NAME_EXECUTION_FRAGMENT: NameExecutionFragment = {
  innerExecutions: [],
  walletExecutions: [],
  verificationExpectations: [],
}

const buildResolverSetupFragment = (params: {
  readonly chainId: number
  readonly hca: Address
  readonly wallet: Address
  readonly name: string
  readonly resolver: Address
  readonly resolverSalt: bigint
  readonly resolverManager: Address | null
  readonly managerRoles: bigint
  readonly resolverWriter: MigrationResolverWriter
  readonly includeResolverVerification: boolean
  readonly includeResolverDeployment: boolean
  readonly includeWalletCoAdminGrant: boolean
}): NameExecutionFragment => {
  const contracts = getDestinationContracts(params.chainId)
  const isHcaWriter = params.resolverWriter === 'hca'
  return {
    innerExecutions: [
      ...(params.includeResolverDeployment
        ? [
            {
              phase: 'resolver-deployment' as const,
              name: params.name,
              names: [params.name],
              call: buildResolverDeploymentCall({
                chainId: params.chainId,
                hca: params.hca,
                salt: params.resolverSalt,
                wallet: params.wallet,
                manager: params.resolverManager,
                managerRoles: params.managerRoles,
              }),
            },
          ]
        : []),
      ...(params.includeWalletCoAdminGrant && isHcaWriter
        ? [
            {
              phase: 'wallet-co-admin-grant' as const,
              name: params.name,
              names: [params.name],
              call: buildWalletCoAdminCall({
                resolver: params.resolver,
                wallet: params.wallet,
              }),
            },
          ]
        : []),
    ],
    walletExecutions: [],
    verificationExpectations: params.includeResolverVerification
      ? [
          {
            id: expectationId(params.name, 'resolver-implementation'),
            type: 'resolver-implementation',
            name: params.name,
            resolver: params.resolver,
            factory: contracts.verifiableFactory,
            expectedImplementation: contracts.permissionedResolverImpl,
            deployer: params.hca,
            salt: params.resolverSalt,
          },
          // The HCA's grant is what it lost; the wallet's is what replaces it.
          ...(isHcaWriter
            ? [
                {
                  id: expectationId(params.name, 'resolver-root-roles'),
                  type: 'resolver-root-roles' as const,
                  name: params.name,
                  resolver: params.resolver,
                  account: params.hca,
                  rootName: ROOT_NAME,
                  roleBitmap: ROLES_ALL,
                },
              ]
            : []),
          {
            id: expectationId(params.name, 'wallet-name-roles'),
            type: 'wallet-name-roles',
            name: params.name,
            resolver: params.resolver,
            account: params.wallet,
            rootName: ROOT_NAME,
            roleBitmap: ROLES_ALL,
          },
          ...(params.resolverManager
            ? [
                {
                  id: expectationId(
                    params.name,
                    'resolver-root-roles',
                    'manager',
                  ),
                  type: 'resolver-root-roles' as const,
                  name: params.name,
                  resolver: params.resolver,
                  account: params.resolverManager,
                  rootName: ROOT_NAME,
                  roleBitmap: params.managerRoles,
                  isExact: true,
                },
              ]
            : []),
        ]
      : [],
  }
}

const buildUserRegistryFragment = (params: {
  readonly chainId: number
  readonly hca: Address
  readonly wallet: Address
  readonly classified: ClassifiedName
  readonly userRegistries: ReadonlyMap<string, Address>
  readonly childRegistry: Address
}): NameExecutionFragment => {
  if (isAddressEqual(params.childRegistry, zeroAddress)) {
    return EMPTY_NAME_EXECUTION_FRAGMENT
  }

  const name = params.classified.domain.name
  const contracts = getDestinationContracts(params.chainId)
  const parentRegistry = parentRegistryFor({
    name: params.classified,
    userRegistries: params.userRegistries,
  })
  const setupCalls = buildUserRegistrySetupCalls({
    hca: params.hca,
    parentName: name,
    parentRegistry,
    parentLabel: params.classified.label,
    wallet: params.wallet,
  })
  const setupPhases = [
    'user-registry-deployment',
    'user-registry-wallet-grant',
    'user-registry-parent',
  ] as const

  return {
    innerExecutions: [
      ...setupCalls.map((call, index) => ({
        phase: setupPhases[index] ?? 'user-registry-parent',
        name,
        names: [name],
        call,
      })),
    ],
    walletExecutions: [],
    verificationExpectations: [
      {
        id: expectationId(name, 'user-registry-implementation'),
        type: 'user-registry-implementation',
        name,
        registry: params.childRegistry,
        factory: contracts.userRegistryFactory,
        expectedImplementation: contracts.userRegistryImpl,
        deployer: params.hca,
        salt: computeUserRegistrySalt(name),
      },
      {
        id: expectationId(name, 'user-registry-root-roles', 'hca'),
        type: 'user-registry-root-roles',
        name,
        registry: params.childRegistry,
        account: params.hca,
        roleBitmap: ROLES_ALL,
      },
      {
        id: expectationId(name, 'user-registry-root-roles', 'wallet'),
        type: 'user-registry-root-roles',
        name,
        registry: params.childRegistry,
        account: params.wallet,
        roleBitmap: ROLES_ALL,
      },
      {
        id: expectationId(name, 'user-registry-parent'),
        type: 'user-registry-parent',
        name,
        registry: params.childRegistry,
        expectedParentRegistry: parentRegistry,
        expectedParentLabel: params.classified.label,
      },
    ],
  }
}

const buildCopyRegistrationExecution = (params: {
  readonly classified: ClassifiedName
  readonly userRegistries: ReadonlyMap<string, Address>
  readonly wallet: Address
  readonly childRegistry: Address
  readonly expectedResolver: Address
}): readonly AtomicMigrationInnerExecution[] => {
  if (params.classified.action !== 'copy') return []

  const name = params.classified.domain.name
  if (!params.classified.parentName) {
    throw new Error(`Copied name "${name}" has no parent`)
  }
  const parentRegistry = params.userRegistries.get(params.classified.parentName)
  if (!parentRegistry) {
    throw new Error(`Copied name "${name}" has no planned parent UserRegistry`)
  }
  return [
    {
      phase: 'copy-register',
      name,
      names: [name],
      call: buildRegisterCopiedSubnameCall({
        registry: parentRegistry,
        label: params.classified.label,
        owner: params.classified.recreationRoot
          ? params.classified.tokenHolder
          : params.wallet,
        childRegistry: params.childRegistry,
        resolver: params.expectedResolver,
        expiry: params.classified.sourceExpiry,
      }),
    },
  ]
}

const buildNameStateExpectations = (params: {
  readonly directMigrationExpiries?: ReadonlyMap<string, bigint>
  readonly classified: ClassifiedName
  readonly directRoute: DirectMigrationRoute | null
  readonly wallet: Address
  readonly expectedResolver: Address
  readonly childRegistry: Address
  readonly chainId: number
}): readonly AtomicMigrationVerificationExpectation[] => {
  const { classified, directRoute, wallet, expectedResolver, childRegistry } =
    params
  const name = classified.domain.name
  const expectedOwner =
    classified.action === 'copy' && classified.recreationRoot
      ? classified.tokenHolder
      : wallet
  const node = namehash(name) as Hex
  const resource = labelToCanonicalId(classified.label)
  const registryPath = registryPathFor(classified)
  const contracts = getDestinationContracts(params.chainId)
  const commonExpectations: readonly AtomicMigrationVerificationExpectation[] =
    [
      {
        id: expectationId(name, 'name-owner'),
        type: 'name-owner',
        name,
        label: classified.label,
        node,
        resource,
        tokenType: classified.tokenType,
        registryPath,
        expectedOwner,
      },
      {
        id: expectationId(name, 'name-resolver'),
        type: 'name-resolver',
        name,
        label: classified.label,
        node,
        resource,
        registryPath,
        expectedResolver,
      },
      {
        id: expectationId(name, 'name-expiry'),
        type: 'name-expiry',
        name,
        registryPath,
        resource,
        expectedExpiry:
          classified.action === 'copy'
            ? classified.sourceExpiry
            : directMigrationExpiry(
                classified,
                params.directMigrationExpiries?.get(name),
                {
                  canExtendExpiryGrant: canExtendExpiryGrantFor(params.chainId),
                },
              ),
        ...(classified.action === 'migrate' &&
        ['unwrapped', 'unlocked', 'locked-2ld'].includes(
          classified.tokenType,
        ) &&
        !params.directMigrationExpiries?.has(name)
          ? { canUseLegacyReservationExpiry: true }
          : {}),
      },
    ]
  const subregistryExpectations: readonly AtomicMigrationVerificationExpectation[] =
    isLockedName(classified)
      ? []
      : [
          {
            id: expectationId(name, 'name-subregistry'),
            type: 'name-subregistry',
            name,
            label: classified.label,
            registryPath,
            expectedSubregistry: childRegistry,
          },
        ]
  const copyExpectations: readonly AtomicMigrationVerificationExpectation[] =
    classified.action === 'copy'
      ? [
          {
            id: expectationId(name, 'name-owner-roles'),
            type: 'name-owner-roles',
            name,
            registryPath,
            resource,
            account: expectedOwner,
            roleBitmap: ROLES_ALL,
          },
        ]
      : []

  let lockedExpectations: readonly AtomicMigrationVerificationExpectation[] = []
  if (isLockedName(classified)) {
    if (!directRoute?.expectedWrapperRegistry) {
      throw new Error(
        `Locked migration route for "${name}" has no deterministic WrapperRegistry`,
      )
    }
    lockedExpectations = [
      {
        id: expectationId(name, 'name-owner-roles'),
        type: 'name-owner-roles',
        name,
        registryPath,
        resource,
        account: wallet,
        roleBitmap: lockedNameOwnerRoleBitmap(classified.fuses, {
          canExtendExpiryGrant: canExtendExpiryGrantFor(params.chainId),
        }),
      },
      {
        id: expectationId(name, 'wrapper-subregistry'),
        type: 'wrapper-subregistry',
        name,
        node,
        label: classified.label,
        registryPath,
        factory: contracts.verifiableFactory,
        expectedImplementation: contracts.wrapperRegistryImpl,
        expectedWrapperRegistry: directRoute.expectedWrapperRegistry,
      },
      {
        id: expectationId(name, 'wrapper-root-roles'),
        type: 'wrapper-root-roles',
        name,
        label: classified.label,
        registryPath,
        resource: ROOT_RESOURCE,
        account: wallet,
        roleBitmap: lockedWrapperRootRoleBitmap(classified.fuses),
      },
    ]
  }

  return [
    ...commonExpectations,
    ...subregistryExpectations,
    ...copyExpectations,
    ...lockedExpectations,
  ]
}

/** Direct .eth managers require the owner's explicit opt-in. */
const buildManagerRoleFragment = (params: {
  readonly classified: ClassifiedName
  readonly userRegistries: ReadonlyMap<string, Address>
  readonly wallet: Address
}): NameExecutionFragment => {
  const { classified } = params
  const manager =
    classified.action === 'migrate' ? classified.managerAddress : null
  if (!manager || isAddressEqual(manager, params.wallet))
    return EMPTY_NAME_EXECUTION_FRAGMENT
  const name = classified.domain.name
  return {
    innerExecutions: [
      {
        phase: 'manager-role-grant',
        name,
        names: [name],
        call: buildRoleGrantCall(classified as DirectClassifiedName),
      },
    ],
    walletExecutions: [],
    verificationExpectations: [
      {
        id: expectationId(name, 'manager-role'),
        type: 'manager-role',
        name,
        label: classified.label,
        registry: V2_CONTRACTS.ETHRegistry,
        resource: labelToCanonicalId(classified.label),
        account: manager,
        roleBitmap: ROLE_SET_RESOLVER,
      },
    ],
  }
}

const buildProfileReplayFragment = (params: {
  readonly classified: ClassifiedName
  readonly profiles: ReadonlyMap<Hex, Profile>
  readonly resolver: Address
  readonly resolverWriter: MigrationResolverWriter
}): NameExecutionFragment => {
  const profileEntry = profileForName(params.classified, params.profiles)
  if (!profileEntry) return EMPTY_NAME_EXECUTION_FRAGMENT

  const name = params.classified.domain.name
  // Keyed by name: the V2 setters take the DNS-encoded name, not the node.
  const profileCalls = flattenProfileInnerCalls(
    new Map([[name, profileEntry.profile]]),
  )
  const execution: AtomicMigrationWalletExecution = {
    phase: 'profile-replay',
    name,
    names: [name],
    call: wrapInnerCallsAsMulticall(params.resolver, profileCalls),
    innerCalls: profileCalls,
  }
  return {
    innerExecutions: params.resolverWriter === 'hca' ? [execution] : [],
    walletExecutions: params.resolverWriter === 'wallet' ? [execution] : [],
    verificationExpectations: [
      ...profileEntry.profile.texts.map((record, index) => ({
        id: expectationId(name, 'profile-text', `${index}:${record.key}`),
        type: 'profile-text' as const,
        name,
        node: profileEntry.node,
        resolver: params.resolver,
        key: record.key,
        value: record.value,
      })),
      ...profileEntry.profile.addresses.map((record, index) => ({
        id: expectationId(
          name,
          'profile-address',
          `${index}:${record.coinType}`,
        ),
        type: 'profile-address' as const,
        name,
        node: profileEntry.node,
        resolver: params.resolver,
        coinType: record.coinType,
        value: record.value,
      })),
      ...(profileEntry.profile.contentHash
        ? [
            {
              id: expectationId(name, 'profile-contenthash'),
              type: 'profile-contenthash' as const,
              name,
              node: profileEntry.node,
              resolver: params.resolver,
              value: profileEntry.profile.contentHash,
            },
          ]
        : []),
      ...profileEntry.profile.abis.map((record, index) => ({
        id: expectationId(
          name,
          'profile-abi',
          `${index}:${record.contentType}`,
        ),
        type: 'profile-abi' as const,
        name,
        node: profileEntry.node,
        resolver: params.resolver,
        contentType: record.contentType,
        value: record.value,
      })),
      ...profileEntry.profile.interfaces.map((record, index) => ({
        id: expectationId(
          name,
          'profile-interface',
          `${index}:${record.interfaceId}`,
        ),
        type: 'profile-interface' as const,
        name,
        node: profileEntry.node,
        resolver: params.resolver,
        interfaceId: record.interfaceId,
        implementer: record.implementer,
      })),
    ],
  }
}

const buildNameExecution = (
  params: BuildNameExecutionParams,
): AtomicMigrationNameExecution => {
  const name = params.classified.domain.name
  const expectedResolver = resolverFor(
    params.classified,
    params.defaultResolver,
    params.resolver,
  )
  const childRegistry = params.userRegistries.get(name) ?? zeroAddress
  const migrationData =
    params.classified.action === 'migrate'
      ? createMigrationData({
          label: params.classified.label,
          owner: params.wallet,
          subregistry: childRegistry,
          resolver: expectedResolver,
        })
      : null
  const resolverSetup = buildResolverSetupFragment({
    ...params,
    name,
  })
  const userRegistrySetup = buildUserRegistryFragment({
    ...params,
    childRegistry,
  })
  const nameState: NameExecutionFragment = {
    innerExecutions: [
      ...buildCopyRegistrationExecution({
        ...params,
        childRegistry,
        expectedResolver,
      }),
    ],
    walletExecutions: [],
    verificationExpectations: buildNameStateExpectations({
      ...params,
      childRegistry,
      expectedResolver,
    }),
  }
  const managerRole = buildManagerRoleFragment(params)
  const profileReplay = buildProfileReplayFragment(params)
  const fragments = [
    resolverSetup,
    userRegistrySetup,
    nameState,
    managerRole,
    profileReplay,
  ]

  return {
    classified: params.classified,
    directRoute: params.directRoute,
    migrationData,
    innerExecutions: fragments.flatMap((fragment) => fragment.innerExecutions),
    walletExecutions: fragments.flatMap(
      (fragment) => fragment.walletExecutions,
    ),
    verificationExpectations: fragments.flatMap(
      (fragment) => fragment.verificationExpectations,
    ),
  }
}

const buildNameExecutions = (params: {
  readonly directMigrationExpiries?: ReadonlyMap<string, bigint>
  readonly chainId: number
  readonly hca: Address
  readonly wallet: Address
  readonly classified: readonly ClassifiedName[]
  readonly registryContext: readonly ClassifiedName[]
  readonly currentParentRegistries?: ReadonlyMap<string, Address>
  readonly directRoutes: ReadonlyMap<string, DirectMigrationRoute>
  readonly profiles: ReadonlyMap<Hex, Profile>
  readonly resolver: Address
  readonly defaultResolver: Address
  readonly resolverWriter: MigrationResolverWriter
  readonly resolverDeployed: boolean
  readonly walletCoAdminGranted: boolean
  readonly deployedManagerResolvers: ReadonlySet<string>
}): readonly AtomicMigrationNameExecution[] => {
  const directNames = params.classified.filter(
    (name): name is DirectClassifiedName => name.action === 'migrate',
  )
  // Preserve the direct migration route validator, then order the complete
  // migrate/copy graph so every copied node follows its selected parent.
  orderDirectMigrationNamesParentFirst(directNames)
  const ordered = orderPlannedNamesParentFirst(params.classified)
  const userRegistries = buildUserRegistryAddresses({
    hca: params.hca,
    registryContext: params.registryContext,
    currentParentRegistries: params.currentParentRegistries,
  })
  const firstResolverNameIndex = ordered.findIndex(
    (name) =>
      name.resolverStrategy === 'to-owned-permres' &&
      !needsRetainedManagerResolver(name),
  )

  return ordered.map((classified, index) => {
    const dedicatedResolver = needsRetainedManagerResolver(classified)
    const receivesResolverSetup = index === firstResolverNameIndex
    const directRoute =
      classified.action === 'migrate'
        ? (params.directRoutes.get(classified.domain.name) ?? null)
        : null
    if (classified.action === 'migrate' && !directRoute) {
      throw new Error(
        `No verified migration route for "${classified.domain.name}"`,
      )
    }
    return buildNameExecution({
      directMigrationExpiries: params.directMigrationExpiries,
      ...params,
      resolver: dedicatedResolver
        ? computeRetainedManagerResolverAddress({
            ...params,
            name: classified.domain.name,
          })
        : params.resolver,
      resolverSalt: dedicatedResolver
        ? computeRetainedManagerResolverSalt(classified.domain.name)
        : computeResolverSalt(params.hca),
      resolverManager: dedicatedResolver ? classified.managerAddress : null,
      managerRoles: RETAINED_MANAGER_RECORD_ROLES,
      resolverWriter: dedicatedResolver ? 'hca' : params.resolverWriter,
      classified,
      directRoute,
      userRegistries,
      includeResolverVerification: dedicatedResolver || receivesResolverSetup,
      includeResolverDeployment: dedicatedResolver
        ? !params.deployedManagerResolvers.has(classified.domain.name)
        : receivesResolverSetup && !params.resolverDeployed,
      includeWalletCoAdminGrant:
        !dedicatedResolver &&
        receivesResolverSetup &&
        (!params.resolverDeployed || !params.walletCoAdminGranted),
    })
  })
}

/**
 * Finalize one outer HCA batch in contract-safe phase order. Helper inputs are
 * rebuilt from the names currently in the batch, so gas splitting and retry
 * removal cannot leave stale migration calldata behind.
 */
export const buildAtomicMigrationInnerExecutions = (params: {
  readonly nameExecutions: readonly AtomicMigrationNameExecution[]
}): readonly AtomicMigrationInnerExecution[] => {
  const existingInner = params.nameExecutions.flatMap(
    (nameExecution) => nameExecution.innerExecutions,
  )
  const helperInputs = params.nameExecutions.flatMap<MigrationHelperNameInput>(
    ({ classified, migrationData }) =>
      classified.action === 'migrate' && migrationData
        ? [
            {
              name: classified.domain.name,
              tokenType: classified.tokenType,
              parentName: classified.parentName,
              data: migrationData,
            },
          ]
        : [],
  )
  const firstMigration = helperInputs[0]
  const helperExecutions: readonly AtomicMigrationInnerExecution[] =
    firstMigration
      ? [
          {
            phase: 'migrate',
            name: firstMigration.name,
            names: helperInputs.map(({ name }) => name),
            call: buildMigrationHelperCall(helperInputs),
          },
        ]
      : []

  const executionsForPhase = (
    phase: Exclude<AtomicMigrationExecutionPhase, 'migrate'>,
  ): readonly AtomicMigrationInnerExecution[] =>
    existingInner.filter((execution) => execution.phase === phase)

  return [
    ...executionsForPhase('resolver-deployment'),
    ...executionsForPhase('wallet-co-admin-grant'),
    ...executionsForPhase('user-registry-deployment'),
    ...executionsForPhase('user-registry-wallet-grant'),
    ...executionsForPhase('user-registry-parent'),
    ...helperExecutions,
    ...executionsForPhase('subregistry-attachment'),
    ...executionsForPhase('copy-register'),
    ...executionsForPhase('manager-role-grant'),
    ...executionsForPhase('profile-replay'),
  ]
}

/**
 * Merge every wallet-owned record replay of a batch into one resolver
 * `multicall`, so the owner gets a single prompt however many names it covers.
 */
export const buildAtomicMigrationWalletCall = (params: {
  readonly resolver: Address
  readonly executions: readonly AtomicMigrationWalletExecution[]
}): Call | null => {
  const innerCalls = params.executions.flatMap(
    (execution) => execution.innerCalls,
  )
  if (innerCalls.length === 0) return null
  return wrapInnerCallsAsMulticall(params.resolver, innerCalls)
}

/**
 * Names whose records the owner wallet writes for this batch. Only names with a
 * replay appear, so step copy and progress describe what the call actually
 * carries rather than every name in the batch.
 */
export const walletReplayNames = (
  batch: Pick<AtomicMigrationBatch, 'nameExecutions'>,
): readonly string[] =>
  batch.nameExecutions.flatMap((nameExecution) =>
    nameExecution.walletExecutions.flatMap((execution) => execution.names),
  )

const estimateBatch = async (params: {
  readonly index: number
  readonly hca: Address
  readonly wallet: Address
  readonly resolver: Address
  readonly nameExecutions: readonly AtomicMigrationNameExecution[]
  readonly estimateBatchGas: EstimateAtomicMigrationBatchGas
}): Promise<AtomicMigrationBatch> => {
  const innerExecutions = buildAtomicMigrationInnerExecutions({
    nameExecutions: params.nameExecutions,
  })
  const walletExecutions = params.nameExecutions.flatMap(
    (nameExecution) => nameExecution.walletExecutions,
  )
  const names = params.nameExecutions.map(
    (nameExecution) => nameExecution.classified.domain.name,
  )
  const outerCall: Call = buildHcaOwnerExecutionCall({
    hca: params.hca,
    calls: innerExecutions.map((execution) => execution.call),
  })
  const walletCall = buildAtomicMigrationWalletCall({
    resolver: params.resolver,
    executions: walletExecutions,
  })
  const { outerGas, walletGas } = await params.estimateBatchGas({
    call: outerCall,
    names,
    innerExecutions,
    walletCall,
    walletExecutions,
  })

  return {
    index: params.index,
    names,
    operations: params.nameExecutions.map(({ classified }) => ({
      name: classified.domain.name,
      action: classified.action,
    })),
    nameExecutions: params.nameExecutions,
    innerExecutions,
    outerCall,
    walletCall,
    estimatedGas: outerGas,
    walletEstimatedGas: walletGas,
    verificationExpectations: params.nameExecutions.flatMap(
      (nameExecution) => nameExecution.verificationExpectations,
    ),
  }
}

type EstimateAtomicPrefix = (size: number) => Promise<AtomicMigrationBatch>

const createAtomicPrefixEstimator = (params: {
  readonly hca: Address
  readonly wallet: Address
  readonly resolver: Address
  readonly nameExecutions: readonly AtomicMigrationNameExecution[]
  readonly estimateBatchGas: EstimateAtomicMigrationBatchGas
}): EstimateAtomicPrefix => {
  const attempts = new Map<number, Promise<AtomicMigrationBatch>>()

  return (size) => {
    const cached = attempts.get(size)
    if (cached) return cached

    const pending = estimateBatch({
      index: 0,
      hca: params.hca,
      wallet: params.wallet,
      resolver: params.resolver,
      nameExecutions: params.nameExecutions.slice(0, size),
      estimateBatchGas: params.estimateBatchGas,
    })
    attempts.set(size, pending)
    return pending
  }
}

/**
 * The gas a batch has to fit, counting the wallet replay that is its own
 * transaction. Both calls are held to the same cap, so a merged replay cannot
 * outgrow the limit the HCA call respects.
 */
export const maxBatchGas = (batch: AtomicMigrationBatch): bigint =>
  batch.walletEstimatedGas > batch.estimatedGas
    ? batch.walletEstimatedGas
    : batch.estimatedGas

const singleNameGasLimitError = (
  batch: AtomicMigrationBatch,
  maxOuterGas: bigint,
): AtomicMigrationNameGasLimitExceededError =>
  new AtomicMigrationNameGasLimitExceededError({
    ensName: batch.names[0] ?? 'unknown',
    estimatedGas: maxBatchGas(batch),
    maxOuterGas,
  })

const findLargestAtomicPrefixWithinGasLimit = async (params: {
  readonly overLimitSize: number
  readonly maxOuterGas: bigint
  readonly estimatePrefix: EstimateAtomicPrefix
}): Promise<AtomicMigrationBatch> => {
  let lowerSize = 1
  let upperSize = params.overLimitSize
  let lowerBatch = await params.estimatePrefix(lowerSize)
  if (maxBatchGas(lowerBatch) > params.maxOuterGas) {
    throw singleNameGasLimitError(lowerBatch, params.maxOuterGas)
  }

  while (upperSize - lowerSize > 1) {
    const midpoint = Math.floor((lowerSize + upperSize) / 2)
    const candidate = await params.estimatePrefix(midpoint)
    if (maxBatchGas(candidate) <= params.maxOuterGas) {
      lowerSize = midpoint
      lowerBatch = candidate
      continue
    }
    upperSize = midpoint
  }

  return lowerBatch
}

/**
 * Verifies the preview-derived leading batch with one live estimate.
 *
 * The preview already controls batch sizing, so execution does not grow past
 * that boundary. If its live estimate numerically exceeds the execution limit,
 * a downward binary search finds a safe prefix. Estimate errors are propagated
 * immediately instead of being mistaken for a splittable gas boundary.
 */
const buildFirstAtomicMigrationBatch = async (params: {
  readonly hca: Address
  readonly wallet: Address
  readonly resolver: Address
  readonly nameExecutions: readonly AtomicMigrationNameExecution[]
  readonly maxOuterGas: bigint
  readonly estimateBatchGas: EstimateAtomicMigrationBatchGas
  readonly initialBatchSize?: number
}): Promise<AtomicMigrationBatch | null> => {
  const total = params.nameExecutions.length
  if (total === 0) return null

  const requestedHint = Math.trunc(params.initialBatchSize ?? 1)
  const hint = Math.min(
    total,
    Math.max(1, Number.isFinite(requestedHint) ? requestedHint : 1),
  )
  const estimatePrefix = createAtomicPrefixEstimator(params)
  const hintedBatch = await estimatePrefix(hint)
  if (maxBatchGas(hintedBatch) <= params.maxOuterGas) return hintedBatch

  return findLargestAtomicPrefixWithinGasLimit({
    overLimitSize: hint,
    maxOuterGas: params.maxOuterGas,
    estimatePrefix,
  })
}

/**
 * Builds all-or-nothing HCA owner executions and greedily partitions them using
 * estimates of the fully wrapped `executeByOwner` call. A name is never split
 * across outer calls.
 */
export const buildAtomicMigrationBatches = async (
  params: BuildAtomicMigrationBatchesParams,
): Promise<AtomicMigrationBatchPlan> => {
  if (params.maxOuterGas <= 0n) {
    throw new Error('buildAtomicMigrationBatches: maxOuterGas must be positive')
  }

  const resolver = computeResolverAddress({
    chainId: params.chainId,
    hca: params.hca,
  })
  const nameExecutions = buildNameExecutions({
    directMigrationExpiries: params.directMigrationExpiries,
    chainId: params.chainId,
    hca: params.hca,
    wallet: params.wallet,
    classified: params.classified,
    registryContext: params.registryContext ?? params.classified,
    currentParentRegistries: params.currentParentRegistries,
    directRoutes: params.directRoutes,
    profiles: params.profiles,
    resolver,
    defaultResolver: params.defaultResolver ?? V2_CONTRACTS.DefaultResolver,
    resolverWriter: params.resolverWriter ?? 'hca',
    resolverDeployed: params.resolverDeployed,
    walletCoAdminGranted: params.walletCoAdminGranted,
    deployedManagerResolvers: params.deployedManagerResolvers ?? new Set(),
  })

  const roots = new Set(
    params.classified.flatMap((name) =>
      name.action === 'copy' && name.recreationRoot
        ? [name.recreationRoot]
        : [],
    ),
  )
  const grouped = new Map<string, AtomicMigrationNameExecution[]>()
  for (const execution of nameExecutions) {
    const name = execution.classified
    const key =
      name.action === 'copy' && name.recreationRoot
        ? name.recreationRoot
        : name.domain.name
    grouped.set(key, [...(grouped.get(key) ?? []), execution])
  }
  for (const root of roots) {
    if (
      !params.classified.some(
        (name) => name.action === 'migrate' && name.domain.name === root,
      )
    ) {
      throw new Error(`Cannot resume a partial recreation tree for "${root}"`)
    }
  }
  if (params.firstBatchOnly && roots.size === 0) {
    const batch = await buildFirstAtomicMigrationBatch({
      hca: params.hca,
      wallet: params.wallet,
      resolver,
      nameExecutions,
      maxOuterGas: params.maxOuterGas,
      estimateBatchGas: params.estimateBatchGas,
      initialBatchSize: params.initialBatchSize,
    })
    if (batch) await params.onNamesEstimated?.(batch.names)
    return { resolver, batches: batch ? [batch] : [] }
  }

  const batches: AtomicMigrationBatch[] = []
  let currentNameExecutions: readonly AtomicMigrationNameExecution[] = []
  let currentBatch: AtomicMigrationBatch | null = null
  let estimatedNames: readonly string[] = []

  for (const nameGroup of grouped.values()) {
    const nameExecution = nameGroup[0]
    if (!nameExecution) continue
    const requestedHint = Math.trunc(params.initialBatchSize ?? 1)
    const firstBatchBoundary = Number.isFinite(requestedHint)
      ? Math.max(1, requestedHint)
      : 1
    if (
      params.firstBatchOnly &&
      currentBatch &&
      currentNameExecutions.length + nameGroup.length > firstBatchBoundary
    ) {
      return { resolver, batches: [currentBatch] }
    }
    const candidateNameExecutions = [...currentNameExecutions, ...nameGroup]
    const candidate = await estimateBatch({
      index: batches.length,
      hca: params.hca,
      wallet: params.wallet,
      resolver,
      nameExecutions: candidateNameExecutions,
      estimateBatchGas: params.estimateBatchGas,
    })

    if (maxBatchGas(candidate) <= params.maxOuterGas) {
      currentNameExecutions = candidateNameExecutions
      currentBatch = candidate
      estimatedNames = [
        ...estimatedNames,
        ...nameGroup.map(({ classified }) => classified.domain.name),
      ]
      await params.onNamesEstimated?.(estimatedNames)
      continue
    }

    if (!currentBatch) {
      throw new AtomicMigrationNameGasLimitExceededError({
        ensName: nameExecution.classified.domain.name,
        estimatedGas: maxBatchGas(candidate),
        maxOuterGas: params.maxOuterGas,
      })
    }

    batches.push(currentBatch)
    if (params.firstBatchOnly) return { resolver, batches }
    const singleNameBatch = await estimateBatch({
      index: batches.length,
      hca: params.hca,
      wallet: params.wallet,
      resolver,
      nameExecutions: nameGroup,
      estimateBatchGas: params.estimateBatchGas,
    })
    if (maxBatchGas(singleNameBatch) > params.maxOuterGas) {
      throw new AtomicMigrationNameGasLimitExceededError({
        ensName: nameExecution.classified.domain.name,
        estimatedGas: maxBatchGas(singleNameBatch),
        maxOuterGas: params.maxOuterGas,
      })
    }
    currentNameExecutions = nameGroup
    currentBatch = singleNameBatch
    estimatedNames = [
      ...estimatedNames,
      ...nameGroup.map(({ classified }) => classified.domain.name),
    ]
    await params.onNamesEstimated?.(estimatedNames)
  }

  if (currentBatch) batches.push(currentBatch)
  return { resolver, batches }
}
