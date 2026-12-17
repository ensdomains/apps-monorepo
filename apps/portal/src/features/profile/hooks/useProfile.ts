import type { BignameError } from '@ens-apps/indexer/bigname'
import {
  isStale,
  parseRecordKey,
  type RecordInventory,
  retryStale,
} from '@ens-apps/indexer/bigname'
import { ResultFn, TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import { coinNameToTypeMap } from '@ensdomains/address-encoder'
import { getRecordKeys as getResolverRecordKeys } from '@ensdomains/ensjs/public/v2'
import { err, errAsync, fromPromise, ok, okAsync } from 'neverthrow'
import { match } from 'ts-pattern'
import { type Address, isAddressEqual, zeroAddress } from 'viem'
import { envConfig } from '@/config'
import { bigname } from '@/lib/bigname'
import { v2LogRanges } from '@/lib/v2Logs'
import { safeGetClient } from '@/lib/wagmi/helpers'
import { getLegacyRegistryResolver } from '@/utils/ens/getLegacyRegistryResolver'
import { partialDataStaleTime } from '@/utils/queryClient'
import { getRecords } from './useRecords'

class GetProfileError extends TaggedError('GetProfileError')<{
  cause: BignameError
}> {}

class ProfileAborted extends TaggedError('ProfileAborted')<{
  readonly cause: unknown
}> {}

class GetLegacyResolverError extends TaggedError('GetLegacyResolverError')<{
  readonly cause: unknown
}> {}

type GetProfileParameters = {
  readonly name: string
}

const DEFAULT_COINS = [
  // EVM
  coinNameToTypeMap.eth,
  // ENSIP-19 default address, so a fresh write shows before bigname lists it
  coinNameToTypeMap.default,
  coinNameToTypeMap.arb1,
  coinNameToTypeMap.op,
  coinNameToTypeMap.base,
  // Non-EVM
  coinNameToTypeMap.btc,
  coinNameToTypeMap.doge,
  coinNameToTypeMap.sol,
  coinNameToTypeMap.strk,
]

const DEFAULT_TEXTS = [
  'name',
  'description',
  'com.twitter',
  'org.telegram',
  'header',
  'avatar',
]

const NO_KEYS: Pick<RecordInventory, 'known_keys' | 'unsupported_keys'> = {
  known_keys: [],
  unsupported_keys: [],
}

/** The text keys and coin types in bigname's `text:`/`addr:` record keys. */
export const parseRecordKeys = (keys: readonly string[]) => {
  const parsed = keys.flatMap((key) => parseRecordKey(key) ?? [])
  return {
    texts: parsed.flatMap((key) =>
      match(key)
        .with({ kind: 'avatar' }, () => ['avatar'])
        .with({ kind: 'text' }, ({ key }) => [key])
        .otherwise(() => []),
    ),
    coins: parsed.flatMap((key) => (key.kind === 'addr' ? [key.coinType] : [])),
  }
}

const unique = <T>(values: readonly T[]): T[] => Array.from(new Set(values))

// bigname lists the keys a resolver has set, across both eras; the values are
// read on-chain. A key it cannot serve is still read, and a name it has not
// indexed reads only the defaults.
const getRecordKeys = (name: string, signal?: AbortSignal) =>
  retryStale(
    (requestSignal) => {
      const query = { namespace: 'ens', include: ['inventory'] } as const
      return signal
        ? bigname.nameRecords(name, query, { signal: requestSignal })
        : bigname.nameRecords(name, query)
    },
    isStale,
    { signal },
  )
    .map(({ data }) => ({
      isStale: false,
      ...parseRecordKeys([
        ...(data.inventory ?? NO_KEYS).known_keys,
        ...(data.inventory ?? NO_KEYS).unsupported_keys,
      ]),
      indexedResolver: (data.resolver?.address ?? null) as Address | null,
    }))
    .orElse((error) =>
      error.code === 'not_found' || (isStale(error) && !signal?.aborted)
        ? okAsync({
            ...parseRecordKeys([]),
            indexedResolver: undefined,
            isStale: error.code === 'stale',
          })
        : errAsync(new GetProfileError({ cause: error })),
    )

/**
 * Whether the resolver that answered is one bigname does not attribute to the
 * name, so its keys must come from the resolver itself. An ENSv1 subname left
 * behind by an upgraded parent resolves through the parent's resolver.
 */
export const isUnindexedResolver = ({
  indexedResolver,
  answeringResolver,
}: {
  /** `undefined` when bigname has not indexed the name at all. */
  readonly indexedResolver: Address | null | undefined
  readonly answeringResolver: Address | undefined
}): boolean =>
  indexedResolver !== undefined &&
  !!answeringResolver &&
  answeringResolver !== zeroAddress &&
  (indexedResolver === null ||
    !isAddressEqual(indexedResolver, answeringResolver))

const NO_RECORD_KEYS = parseRecordKeys([])
const INCOMPLETE_KEYS = { ...NO_RECORD_KEYS, isPartial: true }

type BlockRange = { readonly fromBlock: bigint; readonly toBlock: bigint }

// Retry a rejected window newest-first, down to the initial RPC window size.
const splitRange = ({ fromBlock, toBlock }: BlockRange) => {
  if (toBlock - fromBlock < 2_000n) return []
  const mid = (fromBlock + toBlock) / 2n
  return [
    { fromBlock, toBlock: mid },
    { fromBlock: mid + 1n, toBlock },
  ]
}

const readStaleKeys = async (
  client: Parameters<typeof getResolverRecordKeys>[0],
  name: string,
  resolverAddress: Address,
  signal?: AbortSignal,
) => {
  const keys: string[] = []
  let isPartial = false
  for await (const range of v2LogRanges(client, signal)) {
    const pending = [range]
    while (pending.length) {
      signal?.throwIfAborted()
      const window = pending.pop()
      if (!window) break
      const result = await fromPromise(
        getResolverRecordKeys(client, { name, resolverAddress, ...window }),
        (cause) => cause,
      )
      if (result.isErr()) {
        const halves = splitRange(window)
        if (halves.length === 0) {
          isPartial = true
          break
        }
        pending.push(...halves)
        continue
      }
      keys.push(...result.value.texts.map((key) => `text:${key}`))
      keys.push(...result.value.coinTypes.map((coin) => `addr:${coin}`))
    }
    if (isPartial) break
  }
  return { ...parseRecordKeys(unique(keys)), isPartial }
}

const getStaleRecordKeys = (
  name: string,
  resolver: Address,
  signal?: AbortSignal,
) =>
  safeGetClient()
    .asyncAndThen((client) =>
      fromPromise(
        readStaleKeys(client, name, resolver, signal),
        (cause) => cause,
      ),
    )
    .orElse(() => okAsync(INCOMPLETE_KEYS))

/** The keys read from the resolver's own logs, for when bigname can't answer. */
const getRecordKeysOnChain = (name: string, resolver: Address) =>
  safeGetClient()
    .asyncAndThen((client) =>
      fromPromise(
        getResolverRecordKeys(client, { resolverAddress: resolver, name }),
        (cause) => cause,
      ),
    )
    .map(({ texts, coinTypes }) =>
      parseRecordKeys([
        ...texts.map((key) => `text:${key}`),
        ...coinTypes.map((coinType) => `addr:${coinType}`),
      ]),
    )
    .orElse(() => okAsync(INCOMPLETE_KEYS))

/** Keys a wildcard resolver (e.g. an upgraded parent's) holds for the name; bigname serves them per resolver. */
const getWildcardRecordKeys = ({
  name,
  indexedResolver,
  answeringResolver,
  isNameStale,
  signal,
}: {
  readonly name: string
  readonly indexedResolver: Address | null | undefined
  readonly answeringResolver: Address | undefined
  readonly isNameStale: boolean
  readonly signal?: AbortSignal
}) =>
  answeringResolver &&
  (isNameStale || isUnindexedResolver({ indexedResolver, answeringResolver }))
    ? retryStale(
        (requestSignal) =>
          bigname.resolverRecords(
            envConfig.chain.id,
            answeringResolver.toLowerCase(),
            {
              name,
              values: false,
              include: ['inventory'],
            },
            { signal: requestSignal },
          ),
        isStale,
        { signal },
      )
        .map(({ data }) =>
          parseRecordKeys([
            ...(data.inventory ?? NO_KEYS).known_keys,
            ...(data.inventory ?? NO_KEYS).unsupported_keys,
          ]),
        )
        .orElse((error) => {
          if (signal?.aborted) return okAsync(NO_RECORD_KEYS)
          return isNameStale || isStale(error)
            ? getStaleRecordKeys(name, answeringResolver, signal)
            : getRecordKeysOnChain(name, answeringResolver)
        })
    : okAsync(NO_RECORD_KEYS)

/** The request with the extra keys added, or `undefined` when they add none. */
const withExtraKeys = <
  T extends {
    readonly texts: readonly string[]
    readonly coins: readonly number[]
  },
>(
  request: T,
  extra: {
    readonly texts: readonly string[]
    readonly coins: readonly number[]
  },
): T | undefined => {
  const texts = unique([...request.texts, ...extra.texts])
  const coins = unique([...request.coins, ...extra.coins])
  return texts.length === request.texts.length &&
    coins.length === request.coins.length
    ? undefined
    : { ...request, texts, coins }
}

export const getProfile = ResultFn(async function* (
  { name }: GetProfileParameters,
  signal?: AbortSignal,
) {
  const keys = yield* getRecordKeys(name, signal)
  if (signal?.aborted) return err(new ProfileAborted({ cause: signal.reason }))

  const request = {
    name,
    coins: unique([...keys.coins, ...DEFAULT_COINS]),
    texts: unique([...keys.texts, ...DEFAULT_TEXTS]),
    contentHash: true,
    abi: true,
    ignoreInvalidCoinTypes: true,
  } as const

  const records = yield* getRecords(request)
  if (signal?.aborted) return err(new ProfileAborted({ cause: signal.reason }))
  if (records.resolverAddress && records.resolverAddress !== zeroAddress) {
    const extra = yield* getWildcardRecordKeys({
      name,
      signal,
      isNameStale: keys.isStale,
      indexedResolver: keys.indexedResolver,
      answeringResolver: records.resolverAddress,
    })
    if (signal?.aborted)
      return err(new ProfileAborted({ cause: signal.reason }))
    const partial =
      'isPartial' in extra && extra.isPartial ? { isPartial: true } : {}
    const wildcardRequest = withExtraKeys(request, extra)
    if (!wildcardRequest) return ok({ records, ...partial })
    // Through resolution: an ENSv2 resolver answers only `resolve()`.
    return await getRecords(wildcardRequest)
      .map((wildcardRecords) => ({ records: wildcardRecords, ...partial }))
      .orElse(() => okAsync({ records, isPartial: true }))
  }

  // No resolver answered, which a lapsed ENSv1 name hits for the 28 days
  // between its v2 reservation expiring and its v1 grace ending. Its records
  // are still on the resolver the legacy registry names.
  const client = yield* safeGetClient()
  const legacyResolver = yield* fromPromise(
    getLegacyRegistryResolver(client, name),
    (cause) => new GetLegacyResolverError({ cause }),
  )
  if (!legacyResolver) return ok({ records })
  if (signal?.aborted) return err(new ProfileAborted({ cause: signal.reason }))

  const legacyRecords = yield* getRecords({
    ...request,
    resolver: { address: legacyResolver },
  })

  return ok({ records: legacyRecords })
})

export const profileQueryKey = createQueryKey<'profile', GetProfileParameters>(
  'profile',
)

export const getProfileQueryOptions = ({ name }: GetProfileParameters) =>
  resultQueryOptions({
    queryKey: profileQueryKey({ name }),
    staleTime: partialDataStaleTime,
    queryFn: ({ queryKey: [, params], signal }) => getProfile(params, signal),
  })
