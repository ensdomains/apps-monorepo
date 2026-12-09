import {
  type Call,
  type EOASigner,
  type TransactionRequest,
  transactionManager,
} from '@ens-apps/transaction-manager'
import { type Address, isAddressEqual, type PublicClient } from 'viem'
import {
  buildDeployOwnedPermResCall,
  findExistingPermRes,
  simulateOwnedPermResAddress,
} from '@/features/migration/service/ensureOwnedPermRes'
import { checkMigrationResolverReadiness } from '@/features/migration/service/migrationInvariants'
import {
  buildSetResolverCall,
  readNameResolver,
  resolveNameRegistry,
} from './changeResolver'
import {
  type ServiceRecordSnapshot,
  saveRecords,
} from './profileRecordTransactions'
import { type ResolverImport, verifyResolverRecords } from './resolverImport'
import {
  assertResolverRecordReview,
  getResolverReplacementRecords,
  type ResolverRecordReview,
} from './resolverReplacementRecords'
import { canSetNameResolver } from './setResolverAccess'
import {
  type AwaitingWalletSignatureListener,
  waitForWalletTransaction,
} from './walletSignaturePrompt'

export class ResolverChangeNotAuthorizedError extends Error {
  constructor() {
    super('Resolver change not authorized')
    this.name = 'ResolverChangeNotAuthorizedError'
  }
}

export class OwnedResolverNotReadyError extends Error {
  constructor(options?: { readonly cause?: unknown }) {
    super('Owned resolver is not ready', options)
    this.name = 'OwnedResolverNotReadyError'
  }
}

const assertOwnedResolverReady = async ({
  resolver,
  ownerAddress,
  publicClient,
}: {
  readonly resolver: Address
  readonly ownerAddress: Address
  readonly publicClient: PublicClient
}) => {
  const readiness = await checkMigrationResolverReadiness({
    resolver,
    hca: ownerAddress,
    wallet: ownerAddress,
    publicClient,
  }).catch((cause) => {
    throw new OwnedResolverNotReadyError({ cause })
  })

  if (readiness.status !== 'verified' || !readiness.walletHasWildcardRoles) {
    throw new OwnedResolverNotReadyError()
  }
}

const hasRecords = ({
  texts,
  coins,
  contentHash,
  abi,
  interfaces,
  data,
}: ServiceRecordSnapshot): boolean =>
  texts.length > 0 ||
  coins.length > 0 ||
  Boolean(contentHash?.trim()) ||
  Boolean(abi?.trim()) ||
  Boolean(interfaces?.length) ||
  Boolean(data?.length)

/**
 * `name` arrives either as a bare label (`alice`) or as a full name
 * (`alice.eth`, `sub.alice.eth`, `jobintime.xyz`). Only a bare label is missing
 * a TLD, so only it gets the `.eth` suffix.
 *
 * Appending `.eth` to every name that merely did not end in it turned an
 * imported DNS name into `jobintime.xyz.eth`, and the registry lookup then
 * failed naming a name the user never typed.
 */
const qualifyName = (name: string): string =>
  name.includes('.') ? name : `${name}.eth`

export interface SetupControlledResolverParams {
  /** ENS name, with or without the `.eth` suffix */
  readonly name: string
  /** Owner EOA signer. Every resolver-setup step is sent by this wallet. */
  readonly signer: EOASigner
  readonly ownerAddress: Address
  readonly publicClient: PublicClient
  readonly chainId: number
  /**
   * Record diff to write to the controlled resolver. The target node is cleared
   * atomically with the diff so a retry cannot expose records from an earlier
   * failed attempt. A fresh resolver with empty snapshots skips the redundant
   * clear, while an existing resolver is always cleared before reuse.
   */
  readonly before: ServiceRecordSnapshot
  readonly after: ServiceRecordSnapshot
  /** Transaction-manager description. Defaults to a generic setup label. */
  readonly description?: string
  /** Pointer reviewed by the user; a change requires a new import/review. */
  readonly sourceResolver?: Address
  readonly assertCurrentIdentity?: () => void
  readonly resolverImport?: ResolverImport
  readonly recordReview?: ResolverRecordReview
  readonly onAwaitingWalletSignatureChange?: AwaitingWalletSignatureListener
}

/**
 * Give the connected owner a resolver they control on a transferred `name`,
 * seed the requested records, then point the name at it. Every step is sent by
 * the owner EOA because the V2 registry authorizes `setResolver` against the
 * actual caller. The target node is cleared and seeded before the registry
 * pointer changes so a rejected record transaction cannot leave the live name
 * on an empty resolver, and a retry cannot publish stale attempted values.
 *
 * Only a name an ENS V2 registry holds can be set up this way: `setResolver`
 * is sent to whichever V2 registry holds the name's leaf label (the `.eth`
 * registry for a 2LD, the parent's registry for a subname). Locating that
 * registry happens first, so a name no V2 registry holds — an imported DNS name,
 * say — fails with `NameRegistryNotFoundError` before anything is submitted.
 *
 * Resolves with the resolver address once the final transaction is confirmed.
 */
export async function setupControlledResolver({
  name,
  signer,
  ownerAddress,
  publicClient,
  chainId,
  before,
  after,
  description = `Set up resolver for ${name}`,
  sourceResolver,
  assertCurrentIdentity,
  resolverImport,
  recordReview,
  onAwaitingWalletSignatureChange,
}: SetupControlledResolverParams): Promise<Address> {
  if (resolverImport?.blockedKeys.length || resolverImport?.records.pubkey)
    throw new Error(
      'Some source records cannot be preserved. Retry the import before replacing the resolver.',
    )
  const reviewedRecords = getResolverReplacementRecords(before, after)
  if (recordReview) assertResolverRecordReview(reviewedRecords, recordReview)
  const location = await resolveNameRegistry(qualifyName(name), publicClient)
  const source =
    sourceResolver ?? (await readNameResolver(location, publicClient))
  const assertFresh = async () => {
    if (recordReview)
      assertResolverRecordReview(
        getResolverReplacementRecords(before, after),
        recordReview,
      )
    assertCurrentIdentity?.()
    const [walletChain, wallets, currentLocation] = await Promise.all([
      signer.walletClient.getChainId(),
      signer.walletClient.getAddresses(),
      resolveNameRegistry(qualifyName(name), publicClient),
    ])
    if (
      walletChain !== chainId ||
      !wallets.some((wallet) => isAddressEqual(wallet, ownerAddress))
    )
      throw new Error(
        'Your wallet or network changed. Reopen the editor before saving.',
      )
    if (
      !isAddressEqual(
        location.registryAddress,
        currentLocation.registryAddress,
      ) ||
      !isAddressEqual(
        source,
        await readNameResolver(currentLocation, publicClient),
      )
    )
      throw new Error(
        'The source resolver changed. Reopen the editor to review the current records.',
      )
  }
  await assertFresh()

  const existing = await findExistingPermRes({
    eoa: ownerAddress,
    publicClient,
  })
  const resolver =
    existing ??
    (await simulateOwnedPermResAddress({
      eoa: ownerAddress,
      publicClient,
    }))
  if (isAddressEqual(resolver, source))
    throw new Error(
      'The replacement resolver is already active. Refresh the profile before editing.',
    )

  const setResolverCall = buildSetResolverCall({
    ...location,
    newResolver: resolver,
  })
  const canRepoint = await canSetNameResolver({
    location,
    resolver,
    ownerAddress,
    publicClient,
  })

  if (!canRepoint) {
    throw new ResolverChangeNotAuthorizedError()
  }

  const sendOwnerTransaction = async (call: Call): Promise<void> => {
    await assertFresh()
    const request: TransactionRequest = {
      type: 'eoa',
      from: ownerAddress,
      chainId,
      ...call,
    }

    const transactionId = transactionManager.startTransaction(
      { type: 'custom', request },
      signer,
      {
        description,
        publicClient,
        chainId,
        operation: 'setup-controlled-resolver',
        name,
      },
    )
    await waitForWalletTransaction(
      transactionId,
      onAwaitingWalletSignatureChange,
    )
  }

  if (!existing) {
    await sendOwnerTransaction(buildDeployOwnedPermResCall(ownerAddress))
  }

  await assertOwnedResolverReady({ resolver, ownerAddress, publicClient })

  if (existing || hasRecords(before) || hasRecords(reviewedRecords)) {
    await assertFresh()
    await saveRecords({
      name,
      // Seed only explicit changes; inherited source records are never copied.
      before: { texts: [], coins: [] },
      after: reviewedRecords,
      shouldClearRecords: true,
      signer,
      accountAddress: ownerAddress,
      publicClient,
      chainId,
      resolverAddress: resolver,
      assertCurrentIdentity,
      assertCurrentResolver: assertFresh,
      onAwaitingWalletSignatureChange,
    })
  }

  await assertOwnedResolverReady({ resolver, ownerAddress, publicClient })
  await verifyResolverRecords(name, resolver, reviewedRecords, publicClient)
  await assertFresh()

  const canStillRepoint = await canSetNameResolver({
    location,
    resolver,
    ownerAddress,
    publicClient,
  })
  if (!canStillRepoint) {
    throw new ResolverChangeNotAuthorizedError()
  }

  await sendOwnerTransaction(setResolverCall)

  return resolver
}
