/**
 * Pure async function to save profile records
 *
 * The resolver call is encoded for the resolver's setter family (name-based
 * PermissionedResolver, or node-based public/legacy resolvers) — see
 * `resolverRecordCalls.ts`.
 */

import {
  type Call,
  type EOATransactionRequest,
  getSmartAccountAddress,
  type RhinestoneTransactionRequest,
  type Signer,
  type TransactionRequest,
  transactionManager,
  type WaitForTransactionResult,
  waitForTransaction,
} from '@ens-apps/transaction-manager'
import * as v from 'valibot'
import type { Address, Hex, PublicClient } from 'viem'
import {
  createSafeUrlSchema,
  isSafeHttpUrl,
} from '@/features/profile/utils/safeUrl'
import { parseAbiRecord } from '@/features/profile/utils/validateAbi'
import { validateAddressRecordValue } from '@/features/profile/utils/validateAddress'
import { validateEmail } from '@/features/profile/utils/validateUrl'
import { type RecordIssue, RecordsValidationError } from './profileRecordErrors'
import {
  encodeResolverRecordsCall,
  getResolverSetterKind,
  type ResolverRecords,
  type SupplementalResolverRecords,
} from './resolverRecordCalls'

export { type RecordIssue, RecordsValidationError } from './profileRecordErrors'

// --- Types ---

interface ServiceTextRecord {
  readonly key: string
  readonly value: string
}

interface ServiceCoinRecord {
  readonly coinType: number
  readonly value: string
}

export interface ServiceRecordSnapshot extends SupplementalResolverRecords {
  texts: ServiceTextRecord[]
  coins: ServiceCoinRecord[]
  contentHash?: string
  abi?: string
}

type TextChange = {
  key: string
  value: string | null
}

type CoinChange = {
  coin: number
  value: string | null
}

type OptionalRecordChange = {
  before?: string
  after?: string
}

type RecordChanges = {
  texts: TextChange[]
  coins: CoinChange[]
  contentHash?: OptionalRecordChange
  abi?: OptionalRecordChange
}

export interface SaveRecordsParams {
  name: string
  before: ServiceRecordSnapshot
  after: ServiceRecordSnapshot
  /** Clear the target node before applying the before-to-after diff. */
  readonly shouldClearRecords?: boolean
  signer: Signer
  accountAddress: Address
  publicClient: PublicClient
  chainId: number
  resolverAddress: Address
  retryCount?: number
  readonly assertCurrentIdentity?: () => void
  readonly assertCurrentResolver?: () => Promise<void>
}

export interface SaveRecordsResult extends WaitForTransactionResult {
  txId: string
}

interface FinalTextRecord {
  readonly key: string
  readonly value: string | null | undefined
}

interface ValidationIssueInput {
  readonly message?: string
}

interface TransactionCall {
  readonly to: Address
  readonly data: Hex
  readonly value: bigint
}

interface CreateTransactionRequestParams {
  readonly signer: Signer
  readonly from: Address
  readonly chainId: number
  /**
   * Single source of truth for the call data. EOA requests must contain
   * exactly one call (its fields become the top-level tx); Rhinestone intents
   * store the batch verbatim with no divergent top-level copy.
   */
  readonly calls: TransactionCall[]
}

interface BuildRecordsUpdateRequestParams {
  readonly name: string
  readonly before: ServiceRecordSnapshot
  readonly after: ServiceRecordSnapshot
  readonly shouldClearRecords?: boolean
  readonly signer: Signer
  readonly accountAddress: Address
  readonly publicClient: PublicClient
  readonly chainId: number
  readonly resolverAddress: Address
}

interface BuildRecordsUpdateRequestResult {
  readonly request: TransactionRequest
  readonly description: string
}

export interface BuildRecordsUpdateCallsParams {
  readonly name: string
  readonly before: ServiceRecordSnapshot
  readonly after: ServiceRecordSnapshot
  readonly shouldClearRecords?: boolean
  readonly publicClient: PublicClient
  readonly resolverAddress: Address
}

export interface BuildRecordsUpdateCallsResult {
  readonly calls: Call[]
  readonly description: string
}

interface UnsupportedSigner {
  readonly type: string
}

// --- Internal helpers ---

type RecordValues = {
  readonly texts: readonly ServiceTextRecord[]
  readonly coins: readonly ServiceCoinRecord[]
  readonly contentHash?: string
  readonly abi?: string
}

const computeRecordChanges = (
  before: RecordValues,
  after: RecordValues,
): RecordChanges => {
  const textChanges: TextChange[] = []
  const coinChanges: CoinChange[] = []

  const beforeTexts = new Map(
    before.texts.map(({ key, value }) => [key, value]),
  )
  const afterTexts = new Map(after.texts.map(({ key, value }) => [key, value]))

  const textKeys = new Set([...beforeTexts.keys(), ...afterTexts.keys()])

  for (const key of textKeys) {
    const prev = (beforeTexts.get(key) ?? '').trim()
    const next = (afterTexts.get(key) ?? '').trim()

    if (prev !== next) {
      textChanges.push({
        key,
        value: next === '' ? null : next,
      })
    }
  }

  const beforeCoins = new Map(
    before.coins.map(({ coinType, value }) => [String(coinType), value]),
  )
  const afterCoins = new Map(
    after.coins.map(({ coinType, value }) => [String(coinType), value]),
  )

  const coinKeys = new Set([...beforeCoins.keys(), ...afterCoins.keys()])

  for (const key of coinKeys) {
    const prev = (beforeCoins.get(key) ?? '').trim()
    const next = (afterCoins.get(key) ?? '').trim()

    if (prev !== next) {
      coinChanges.push({
        coin: Number.parseInt(key, 10),
        value: next === '' ? null : next,
      })
    }
  }

  const changes: RecordChanges = { texts: textChanges, coins: coinChanges }

  const beforeContentHash = (before.contentHash ?? '').trim()
  const afterContentHash = (after.contentHash ?? '').trim()
  if (beforeContentHash !== afterContentHash) {
    changes.contentHash = {
      before: beforeContentHash || undefined,
      after: afterContentHash || undefined,
    }
  }

  const beforeAbi = (before.abi ?? '').trim()
  const afterAbi = (after.abi ?? '').trim()
  if (beforeAbi !== afterAbi) {
    changes.abi = {
      before: beforeAbi || undefined,
      after: afterAbi || undefined,
    }
  }

  return changes
}

const applyChanges = <K>(
  current: readonly (readonly [K, string])[],
  changes: readonly (readonly [K, string | null])[],
): (readonly [K, string])[] =>
  [...new Map<K, string | null>([...current, ...changes])].flatMap(
    ([key, value]) => (value ? [[key, value] as const] : []),
  )

/** The text, address, content hash and ABI records a write of `after` over `before` sets, or clears with `null`. */
export const getRecordWrites = (before: RecordValues, after: RecordValues) => {
  const { texts, coins, contentHash, abi } = computeRecordChanges(before, after)
  return {
    texts,
    coins: coins.map(({ coin, value }) => ({ coinType: coin, value })),
    ...(contentHash ? { contentHash: contentHash.after ?? null } : {}),
    ...(abi ? { abi: abi.after ?? null } : {}),
  }
}

/** The records on chain after a confirmed write of `after` over `before`. */
export const getConfirmedRecords = (
  before: RecordValues,
  after: RecordValues,
): RecordValues => {
  const changes = computeRecordChanges(before, after)
  return {
    texts: applyChanges(
      before.texts.map(({ key, value }) => [key, value] as const),
      changes.texts.map(({ key, value }) => [key, value] as const),
    ).map(([key, value]) => ({ key, value })),
    coins: applyChanges(
      before.coins.map(({ coinType, value }) => [coinType, value] as const),
      changes.coins.map(({ coin, value }) => [coin, value] as const),
    ).map(([coinType, value]) => ({ coinType, value })),
    contentHash: changes.contentHash
      ? changes.contentHash.after
      : before.contentHash,
    abi: changes.abi ? changes.abi.after : before.abi,
  }
}

const bioUrlSchema = createSafeUrlSchema('Invalid Bio URL')

const linksSchema = v.array(
  v.object({
    name: v.string(),
    url: v.string(),
  }),
)

const recordIssue = (
  sectionKey: string,
  fieldKey: string,
  message: string,
): RecordIssue => ({
  sectionKey,
  fieldKey,
  message,
})

const validateLinksRecord = (value: string): RecordIssue[] => {
  let parsed: unknown

  try {
    parsed = JSON.parse(value)
  } catch {
    return [recordIssue('links', 'links', 'Invalid profile links')]
  }

  const result = v.safeParse(linksSchema, parsed)

  if (!result.success) {
    return [recordIssue('links', 'links', 'Invalid profile links')]
  }

  return result.output.flatMap((link, index) =>
    isSafeHttpUrl(link.url)
      ? []
      : [recordIssue('links', `links[${index}].url`, 'Invalid Link URL')],
  )
}

const validateFinalTextRecords = (texts: FinalTextRecord[]): RecordIssue[] => {
  const issues: RecordIssue[] = []

  for (const { key, value } of texts) {
    const trimmed = value?.trim() ?? ''
    if (trimmed === '') continue

    if (key === 'url') {
      const result = v.safeParse(bioUrlSchema, trimmed)
      if (!result.success) {
        issues.push(
          ...result.issues.map((issue: ValidationIssueInput) => ({
            sectionKey: 'bio',
            fieldKey: 'url',
            message: issue.message ?? 'Invalid Bio URL',
          })),
        )
      }
    }

    if (key === 'email') {
      const message = validateEmail(trimmed)
      if (message) {
        issues.push(recordIssue('contact', 'email', message))
      }
    }

    if (key === 'links') {
      issues.push(...validateLinksRecord(trimmed))
    }
  }

  return issues
}

const validateFinalCoinRecords = (
  coins: readonly ServiceCoinRecord[],
): RecordIssue[] =>
  coins.flatMap(({ coinType, value }) => {
    const message = validateAddressRecordValue(coinType, value)
    return message ? [recordIssue('address', String(coinType), message)] : []
  })

function createTransactionRequest(
  params: CreateTransactionRequestParams,
): TransactionRequest {
  const { signer, from, chainId, calls } = params

  if (calls.length === 0) {
    throw new Error('createTransactionRequest requires at least one call')
  }

  if (signer.type === 'eoa') {
    // EOA submits a single direct transaction (no batching support).
    // Profile updates already use a single multicall to the resolver.
    if (calls.length > 1) {
      throw new Error(
        'EOA transaction requests support a single call; received a batch.',
      )
    }
    // biome-ignore lint/style/noNonNullAssertion: length checked above
    const call = calls[0]!
    return {
      type: 'eoa',
      from,
      to: call.to,
      data: call.data,
      value: call.value,
      chainId,
    } satisfies EOATransactionRequest
  }

  if (signer.type === 'rhinestone') {
    return {
      type: 'rhinestone-intent',
      from,
      chainId,
      rhinestoneParams: {
        calls,
        // User-paid in USDC out of the HCA's own balance; this deployment
        // offers no gas sponsorship. See `signer.types.ts`.
        feeAsset: 'USDC',
      },
    } satisfies RhinestoneTransactionRequest
  }

  signer satisfies never
  throw new Error(
    `Unsupported signer type for transaction request: ${(signer as UnsupportedSigner).type}`,
  )
}

/**
 * Build the resolver write for a record diff, without submitting it.
 *
 * Returns the raw call(s) (today: one call to the resolver, encoded for its
 * setter family) plus a human description so callers can submit them through
 * the appropriate signer.
 *
 * @throws RecordsValidationError if the final records fail validation
 * @throws Error if the diff is empty
 */
export async function buildRecordsUpdateCalls(
  params: BuildRecordsUpdateCallsParams,
): Promise<BuildRecordsUpdateCallsResult> {
  const { name, before, after, shouldClearRecords, publicClient } = params
  const { resolverAddress } = params

  const changes = computeRecordChanges(before, after)

  const hasChanges =
    shouldClearRecords ||
    changes.texts.length > 0 ||
    changes.coins.length > 0 ||
    changes.contentHash !== undefined ||
    changes.abi !== undefined

  if (!hasChanges) {
    throw new Error('No profile record changes to apply')
  }

  // Validate the final records, including unchanged records omitted from the diff.
  const issues = [
    ...validateFinalTextRecords(after.texts),
    ...validateFinalCoinRecords(after.coins),
  ]
  if (issues.length > 0) {
    throw new RecordsValidationError(issues)
  }

  // Transform changes to ensjs format
  const ensParams: ResolverRecords = { clearRecords: shouldClearRecords }

  if (changes.texts.length > 0) {
    ensParams.texts = changes.texts.map(({ key, value }) => ({
      key,
      value: value ?? '',
    }))
  }
  // A cleared target seeded from an empty snapshot is a complete import.
  // Keep reviewed text bytes (including meaningful whitespace) verbatim.
  if (
    shouldClearRecords &&
    before.texts.length === 0 &&
    after.texts.length > 0
  ) {
    ensParams.texts = after.texts.map(({ key, value }) => ({ key, value }))
  }

  if (changes.coins.length > 0) {
    ensParams.coins = changes.coins.map(({ coin, value }) => ({
      coin,
      value: value ?? '',
    }))
  }

  if (changes.contentHash) {
    ensParams.contentHash = changes.contentHash.after || null
  }

  if (changes.abi) {
    const parsedAbi = parseAbiRecord(changes.abi.after)

    if (!parsedAbi.success) {
      throw new RecordsValidationError([
        {
          sectionKey: 'other',
          fieldKey: 'abi',
          message: parsedAbi.message,
        },
      ])
    }

    ensParams.abi = {
      encodeAs: 'json',
      data: parsedAbi.data as Record<string, unknown>[] | null,
    }
  }

  const data = await encodeResolverRecordsCall({
    kind: await getResolverSetterKind(publicClient, resolverAddress),
    name,
    records: ensParams,
    supplemental: shouldClearRecords ? after : undefined,
  })

  return {
    calls: [{ to: resolverAddress, data, value: 0n }],
    description: `Update profile records for ${name}`,
  }
}

async function buildRecordsUpdateRequest(
  params: BuildRecordsUpdateRequestParams,
): Promise<BuildRecordsUpdateRequestResult> {
  const { signer, accountAddress, chainId, ...callParams } = params

  const { calls, description } = await buildRecordsUpdateCalls(callParams)

  let fromAddress: Address

  if (signer.type === 'eoa') {
    fromAddress = accountAddress
  } else if (signer.type === 'rhinestone') {
    fromAddress = getSmartAccountAddress(signer)
  } else {
    signer satisfies never
    throw new Error(
      'Only EOA or Rhinestone signer is supported for profile updates',
    )
  }

  const request = createTransactionRequest({
    signer,
    from: fromAddress,
    chainId,
    calls,
  })

  return { request, description }
}

// --- Public API ---

/**
 * Save profile records to the blockchain
 *
 * Encodes the resolver call for the resolver's setter family, so it works on
 * the V2 PermissionedResolver and on node-based public or legacy resolvers.
 *
 * @throws RecordsValidationError if record validation fails (invalid URLs, etc.)
 * @throws Error if no changes to apply, transaction not found, or transaction fails
 *
 * @example
 * ```ts
 * const mutation = useMutation({
 *   mutationFn: saveRecords,
 *   onSuccess: () => refetchRecords(),
 * })
 *
 * mutation.mutate({
 *   name: 'myname.eth',
 *   before: transformToServiceFormat(originalValues),
 *   after: transformToServiceFormat(currentValues),
 *   signer: account.signer,
 *   accountAddress: account.accountAddress,
 *   publicClient,
 *   chainId: publicClient.chain.id,
 *   resolverAddress,
 * })
 * ```
 */
export async function saveRecords(
  params: SaveRecordsParams,
): Promise<SaveRecordsResult> {
  const {
    publicClient,
    chainId,
    retryCount,
    assertCurrentIdentity,
    assertCurrentResolver,
    ...requestParams
  } = params

  // Build the transaction request (validates and computes diff)
  const { request, description } = await buildRecordsUpdateRequest({
    ...requestParams,
    publicClient,
    chainId,
  })
  await assertCurrentResolver?.()
  assertCurrentIdentity?.()

  console.log('🚀 [SAVE_RECORDS] Starting transaction:', {
    name: params.name,
    signerType: params.signer.type,
    description,
  })

  // Start the transaction through the transaction manager
  const txId = transactionManager.startTransaction(
    {
      type: 'custom',
      request,
    },
    params.signer,
    {
      description,
      publicClient,
      chainId,
      retryCount,
    },
  )

  console.log('📝 [SAVE_RECORDS] Transaction started:', { txId })

  // Wait for the transaction to complete
  const result = await waitForTransaction(txId)

  console.log('✅ [SAVE_RECORDS] Transaction completed:', {
    txId,
    hash: result.hash,
  })

  return {
    ...result,
    txId,
  }
}
