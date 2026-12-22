import type { PermissionRow } from '@ens-apps/indexer/bigname'
import { TaggedError } from '@ens-apps/utils/neverthrow'
import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import { permissionedResolverInitializeSnippet } from '@ensdomains/ensjs-abi/v2/permissionedResolver'
import { verifiableFactoryVerifyContractSnippet } from '@ensdomains/ensjs-abi/v2/verifiableFactory'
import { err, ok, type Result } from 'neverthrow'
import {
  type Address,
  bytesToHex,
  type Chain,
  type Client,
  encodeFunctionData,
  getAddress,
  type Hex,
  keccak256,
  stringToBytes,
  type Transport,
} from 'viem'
import { getStorageAt, readContract } from 'viem/actions'
import {
  powersToResolverRoleBitmap,
  ROOT_RESOURCE,
} from '@/lib/roles/resolverRoles'
import { isContractRevert } from '@/utils/errors/isContractRevert'

const permissionedResolverRoleBitmap = BigInt(
  '0x1111111111111111111111111111111111111111111111111111111111111111',
)

export const generateResolverSalt = (name: string) => {
  // Use CSPRNG (not `Date.now()`/`Math.random()`) so the resolver salt is
  // unpredictable. The CREATE2 address is also bound to the deployer via
  // `keccak256(abi.encode(msg.sender, salt))`, but unpredictable randomness is
  // the correct hygiene for any on-chain-influencing value.
  const randomBytes = crypto.getRandomValues(new Uint8Array(32))
  return BigInt(keccak256(stringToBytes(`${name}:${bytesToHex(randomBytes)}`)))
}

/**
 * `PermissionedResolver.initialize(Grant[] grants, bytes[] calls)`. The proxy is
 * deployed with no initial records, so `calls` is empty.
 */
export const getResolverInitCalldata = (ownerAddress: Address): Hex => {
  return encodeFunctionData({
    abi: permissionedResolverInitializeSnippet,
    functionName: 'initialize',
    args: [
      [{ account: ownerAddress, roleBitmap: permissionedResolverRoleBitmap }],
      [],
    ],
  })
}

export const decodeImplementationAddress = (
  storageValue: Hex | null | undefined,
): Address | null => {
  if (!storageValue || storageValue === '0x' || /^0x0+$/.test(storageValue)) {
    return null
  }

  const normalized = storageValue.slice(2).padStart(64, '0')
  const rawAddress = `0x${normalized.slice(24)}` as Address

  try {
    return getAddress(rawAddress)
  } catch {
    return null
  }
}

/** One account's `EACRolesChanged` on a contract's root resource. */
export interface RootRolesChangedLog {
  readonly address: Address
  readonly args: { readonly newRoleBitmap: bigint }
}

// bigname serves the resource as a canonical decimal string.
const ROOT_EAC_RESOURCE = ROOT_RESOURCE.toString()

/** A resolver row whose EAC resource bigname did not state, so root cannot be told from a scoped grant. */
export class UnknownGrantResourceError extends TaggedError(
  'UnknownGrantResourceError',
)<{
  readonly resolver: Address
}> {}

/** Resolvers on `chainId` whose root grant holds all of `requiredBitmap`, by address; rows are current state, not history. */
export const selectIndexedRootResolvers = (
  rows: readonly PermissionRow[],
  chainId: number,
  requiredBitmap: bigint,
): Result<Address[], UnknownGrantResourceError> => {
  const grants = rows.flatMap((row) => {
    if (row.grant_scope.kind !== 'resolver') return []
    const { resolver } = row.grant_scope.detail
    const roleBitmap = powersToResolverRoleBitmap(row.powers)
    // A row with none of this resolver's roles (an ENSv1 control power) decides nothing.
    return resolver.chain_id === chainId && roleBitmap !== 0n
      ? [{ resolver: resolver.address, roleBitmap, resource: row.eac_resource }]
      : []
  })

  const unknown = grants.find(({ resource }) => resource === undefined)
  if (unknown) {
    return err(new UnknownGrantResourceError({ resolver: unknown.resolver }))
  }

  const holding = grants
    .filter(
      ({ resource, roleBitmap }) =>
        resource === ROOT_EAC_RESOURCE &&
        (roleBitmap & requiredBitmap) === requiredBitmap,
    )
    .map(({ resolver }) => getAddress(resolver))

  return ok([...new Set(holding)].toSorted((a, b) => a.localeCompare(b)))
}

/** Contracts whose latest bitmap holds all of `requiredBitmap`, newest first; `logs` must be in chain order. */
export const selectContractsHoldingRoles = (
  logs: readonly RootRolesChangedLog[],
  requiredBitmap: bigint,
): Address[] => {
  // Later logs overwrite earlier ones, leaving each contract's last index.
  const lastIndex = new Map(
    logs.map((log, index) => [log.address.toLowerCase(), index]),
  )

  return logs
    .filter((log, index) => lastIndex.get(log.address.toLowerCase()) === index)
    .reverse()
    .filter(
      (log) => (log.args.newRoleBitmap & requiredBitmap) === requiredBitmap,
    )
    .map((log) => getAddress(log.address))
}

export const EIP1967_IMPLEMENTATION_SLOT: Hex =
  '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'

export interface GetVerifiedProxyImplementationParams {
  readonly client: Client
  readonly factoryAddress: Address
  readonly proxyAddress: Address
}

/**
 * The implementation a factory-deployed proxy currently delegates to, or null
 * when the factory will not vouch for `proxyAddress`. It recomputes the CREATE2
 * address from the salt in the proxy's own bytecode, so only a proxy it
 * deployed can pass, and it reverts rather than answering for anything else.
 */
export const getVerifiedProxyImplementation = async ({
  client,
  factoryAddress,
  proxyAddress,
}: GetVerifiedProxyImplementationParams): Promise<Address | null> =>
  readContract(client, {
    address: factoryAddress,
    abi: verifiableFactoryVerifyContractSnippet,
    functionName: 'verifyContract',
    args: [proxyAddress],
  }).catch((error: unknown) => {
    // A revert IS the answer: the factory refuses to vouch for this proxy.
    // A transport failure is not, and must not quietly cost a genuine proxy
    // its badge, so it propagates to the caller's error handling.
    if (isContractRevert(error)) return null
    throw error
  })

/** A chain carrying the contracts this check reads. */
export type PermissionedResolverChain = Chain & {
  readonly contracts: {
    readonly ensPermissionedResolverImpl: { readonly address: Address }
    readonly ensVerifiableFactory: { readonly address: Address }
    readonly ensUserRegistryFactory: { readonly address: Address }
  }
}

// Mainnet has two VerifiableFactories and each vouches only for its own proxies; Sepolia uses one for both.
const resolverFactories = (chain: PermissionedResolverChain): Address[] => [
  ...new Set(
    (['ensVerifiableFactory', 'ensUserRegistryFactory'] as const).map(
      (contract) => getAddress(getChainContractAddress({ chain, contract })),
    ),
  ),
]

export type FactoryAnswersOutcome =
  | { readonly kind: 'verified' }
  | { readonly kind: 'unverified' }
  | { readonly kind: 'failed'; readonly cause: unknown }

/** One factory vouching for `knownImplementation` settles it; otherwise a failed read is not a "no". */
export const classifyFactoryAnswers = (
  answers: readonly PromiseSettledResult<Address | null>[],
  knownImplementation: string,
): FactoryAnswersOutcome => {
  if (
    answers.some(
      (answer) =>
        answer.status === 'fulfilled' &&
        answer.value?.toLowerCase() === knownImplementation.toLowerCase(),
    )
  ) {
    return { kind: 'verified' }
  }
  const failed = answers.find(
    (answer): answer is PromiseRejectedResult => answer.status === 'rejected',
  )
  return failed
    ? { kind: 'failed', cause: failed.reason }
    : { kind: 'unverified' }
}

/**
 * Whether `address` is a PermissionedResolver this app will trust.
 *
 * Both conditions have to hold: the EIP-1967 slot names the implementation we
 * expect, and a factory that deploys resolvers vouches for the proxy. The slot
 * alone is metadata the contract writes about itself, so it only narrows the
 * candidates.
 *
 * The chain comes off `client` so every caller answers for the chain it is
 * actually reading, rather than one pinned at module scope.
 */
export const isVerifiedPermissionedResolver = async ({
  client,
  address,
}: {
  readonly client: Client<Transport, PermissionedResolverChain>
  readonly address: Address
}): Promise<boolean> => {
  const knownImplementation = getChainContractAddress({
    chain: client.chain,
    contract: 'ensPermissionedResolverImpl',
  }).toLowerCase()

  if (address.toLowerCase() === knownImplementation) return true

  const slotValue = await getStorageAt(client, {
    address,
    slot: EIP1967_IMPLEMENTATION_SLOT,
  })
  const implementation = decodeImplementationAddress(slotValue)
  if (implementation?.toLowerCase() !== knownImplementation) return false

  const answers = await Promise.allSettled(
    resolverFactories(client.chain).map((factoryAddress) =>
      getVerifiedProxyImplementation({
        client,
        factoryAddress,
        proxyAddress: address,
      }),
    ),
  )
  const outcome = classifyFactoryAnswers(answers, knownImplementation)
  if (outcome.kind === 'failed') throw outcome.cause
  return outcome.kind === 'verified'
}
