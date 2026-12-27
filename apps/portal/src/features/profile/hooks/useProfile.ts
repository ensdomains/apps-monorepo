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
import type { GetRecordsReturnType } from '@ensdomains/ensjs/public'
import { getRecordKeys as getResolverRecordKeys } from '@ensdomains/ensjs/public/v2'
import { err, errAsync, fromPromise, ok, okAsync } from 'neverthrow'
import { match } from 'ts-pattern'
import { type Address, isAddressEqual, zeroAddress } from 'viem'
import { envConfig } from '@/config'
import { isOfficialPublicResolver } from '@/lib/constants/universalResolver'
import { readV2LogWindows } from '@/lib/v2Logs'
import { safeGetClient } from '@/lib/wagmi/helpers'
import { getLegacyRegistryResolver } from '@/utils/ens/getLegacyRegistryResolver'
import { partialDataStaleTime } from '@/utils/queryClient'
import { legacyResolverKeys } from '../legacyResolverKeys'
import { profileIndexer as bigname } from '../profileIndexer'
import { canRecoverFromIndexer } from '../registrationDecisions'
import { resolverKeyFallback, shouldRetryLegacy } from '../resolverKeyDecisions'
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
// indexed starts with defaults and checks the answering resolver.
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
      isInventoryUnavailable: false,
      ...parseRecordKeys([
        ...(data.inventory ?? NO_KEYS).known_keys,
        ...(data.inventory ?? NO_KEYS).unsupported_keys,
      ]),
      indexedResolver: (data.resolver?.address ?? null) as Address | null,
    }))
    .orElse((error) =>
      error.code === 'not_found' ||
      canRecoverFromIndexer({ error, isAborted: signal?.aborted })
        ? okAsync({
            ...parseRecordKeys([]),
            indexedResolver: null,
            isInventoryUnavailable: error.code !== 'not_found',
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

async function* resolverKeyWindows(
  client: Parameters<typeof getResolverRecordKeys>[0],
  name: string,
  resolverAddress: Address,
  mode: 'legacy' | 'windowed',
  signal?: AbortSignal,
) {
  if (mode === 'legacy') {
    yield* legacyResolverKeys(client, name, resolverAddress, signal)
    return
  }
  const windows = readV2LogWindows(client, signal, (range) =>
    getResolverRecordKeys(client, { name, resolverAddress, ...range }),
  )
  for await (const result of windows) {
    if (
      result.isErr() &&
      shouldRetryLegacy(result.error, signal?.aborted ?? false)
    ) {
      yield* legacyResolverKeys(client, name, resolverAddress, signal)
      return
    }
    yield result
  }
}

const readResolverKeys = async (
  client: Parameters<typeof getResolverRecordKeys>[0],
  name: string,
  resolverAddress: Address,
  mode: 'legacy' | 'windowed',
  signal?: AbortSignal,
) => {
  const keys: string[] = []
  let isPartial = false
  const windows = resolverKeyWindows(
    client,
    name,
    resolverAddress,
    mode,
    signal,
  )
  for await (const result of windows) {
    if (result.isErr()) {
      isPartial = true
      break
    }
    keys.push(...result.value.texts.map((key) => `text:${key}`))
    keys.push(...result.value.coinTypes.map((coin) => `addr:${coin}`))
  }
  return { ...parseRecordKeys(unique(keys)), isPartial }
}

const getWindowedRecordKeys = (
  name: string,
  resolver: Address,
  mode: 'legacy' | 'windowed',
  signal?: AbortSignal,
) =>
  safeGetClient()
    .asyncAndThen((client) =>
      fromPromise(
        readResolverKeys(client, name, resolver, mode, signal),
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

const needsResolverInventory = (
  {
    isInventoryUnavailable,
    indexedResolver,
  }: {
    readonly isInventoryUnavailable: boolean
    readonly indexedResolver: Address | null | undefined
  },
  answeringResolver: Address,
) =>
  isInventoryUnavailable ||
  isUnindexedResolver({ indexedResolver, answeringResolver })

/** Keys a wildcard resolver (e.g. an upgraded parent's) holds for the name; bigname serves them per resolver. */
const getWildcardRecordKeys = ({
  name,
  indexedResolver,
  answeringResolver,
  isInventoryUnavailable,
  signal,
}: {
  readonly name: string
  readonly indexedResolver: Address | null | undefined
  readonly answeringResolver: Address | undefined
  readonly isInventoryUnavailable: boolean
  readonly signal?: AbortSignal
}) =>
  answeringResolver &&
  needsResolverInventory(
    { isInventoryUnavailable, indexedResolver },
    answeringResolver,
  )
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
          const mode = resolverKeyFallback({
            isAborted: signal?.aborted ?? false,
            isInventoryUnavailable,
            code: error.code,
            isPublicResolver: isOfficialPublicResolver(answeringResolver),
          })
          return match(mode)
            .with('stop', () => okAsync(NO_RECORD_KEYS))
            .with('direct', () => getRecordKeysOnChain(name, answeringResolver))
            .otherwise((strategy) =>
              getWindowedRecordKeys(name, answeringResolver, strategy, signal),
            )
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
  onDefaults?: (records: GetRecordsReturnType) => void,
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
    if (needsResolverInventory(keys, records.resolverAddress))
      onDefaults?.(records)
    const extra = yield* getWildcardRecordKeys({
      name,
      signal,
      isInventoryUnavailable: keys.isInventoryUnavailable,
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
  if (legacyResolver === null)
    return ok({
      records,
      ...(keys.isInventoryUnavailable && { isPartial: true }),
    })
  if (signal?.aborted) return err(new ProfileAborted({ cause: signal.reason }))

  const direct = {
    ...request,
    texts: DEFAULT_TEXTS,
    coins: DEFAULT_COINS,
    resolver: { address: legacyResolver },
  }
  const legacyRecords = yield* getRecords(direct)
  if (signal?.aborted) return err(new ProfileAborted({ cause: signal.reason }))
  onDefaults?.(legacyRecords)
  const extra = yield* getWildcardRecordKeys({
    name,
    signal,
    isInventoryUnavailable: keys.isInventoryUnavailable,
    indexedResolver: keys.indexedResolver,
    answeringResolver: legacyResolver,
  })
  if (signal?.aborted) return err(new ProfileAborted({ cause: signal.reason }))
  const expanded = withExtraKeys(direct, {
    texts: [...keys.texts, ...extra.texts],
    coins: [...keys.coins, ...extra.coins],
  })
  const partial =
    'isPartial' in extra && extra.isPartial ? { isPartial: true } : {}
  if (expanded)
    return await getRecords(expanded)
      .map((records) => ({ records, ...partial }))
      .orElse(() => okAsync({ records: legacyRecords, isPartial: true }))
  return ok({ records: legacyRecords, ...partial })
})

export const profileQueryKey = createQueryKey<'profile', GetProfileParameters>(
  'profile',
)

export const getProfileQueryOptions = ({ name }: GetProfileParameters) =>
  resultQueryOptions({
    queryKey: profileQueryKey({ name }),
    staleTime: partialDataStaleTime,
    queryFn: ({ client, queryKey, signal }) =>
      getProfile(queryKey[1], signal, (records) => {
        if (client.getQueryData(queryKey) === undefined)
          client.setQueryData(queryKey, { records, isPartial: true })
      }),
  })
