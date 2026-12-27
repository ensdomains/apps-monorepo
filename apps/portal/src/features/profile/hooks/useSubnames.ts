import type { EnsChain } from '@ens-apps/config'
import type {
  BignameError,
  Subname as BignameSubname,
} from '@ens-apps/indexer/bigname'
import {
  isStale,
  retryStale,
  toDate,
  toProtocol,
} from '@ens-apps/indexer/bigname'
import type { ProtocolVersion as IndexedProtocol } from '@ens-apps/indexer/reads'
import {
  type InferErrTypes,
  ResultFn,
  TaggedError,
} from '@ens-apps/utils/neverthrow'
import {
  resultInfiniteQueryOptions,
  resultQueryOptions,
} from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import {
  type GetOwnerErrorType as ensjsv1_GetOwnerErrorType,
  getOwner as ensjsv1_getOwner,
} from '@ensdomains/ensjs/public/v1'
import { getNameRegistries } from '@ensdomains/ensjs/public/v2'
import { encodeLabelhash } from '@ensdomains/ensjs/utils'
import {
  permissionedRegistryGetStateSnippet,
  permissionedRegistryGetStatusSnippet,
} from '@ensdomains/ensjs-abi/v2/permissionedRegistry'
import { labelRegisteredEventSnippet } from '@ensdomains/ensjs-abi/v2/userRegistry'
import {
  err,
  errAsync,
  fromPromise,
  ok,
  okAsync,
  type ResultAsync,
} from 'neverthrow'
import { match, P } from 'ts-pattern'
import {
  type Address,
  type Client,
  checksumAddress,
  type Hex,
  keccak256,
  labelhash,
  stringToBytes,
  type Transport,
  zeroAddress,
} from 'viem'
import { getLogs, readContract } from 'viem/actions'
import { getAction } from 'viem/utils'
import { readV2LogWindows } from '@/lib/v2Logs'
import { safeGetClient } from '@/lib/wagmi/helpers'
import {
  missingDataStaleTime,
  partialPagesStaleTime,
} from '@/utils/queryClient'
import { toValidDate } from '@/utils/temporal'
import {
  isEncodedLabelhash,
  isNormalizedLabel,
} from '@/utils/token/isNormalized'
import type { ProtocolVersion } from '@/utils/types'
import { profileIndexer } from '../profileIndexer'
import {
  canOmitSubnameCount,
  canRecoverSubnames,
} from '../registrationDecisions'

class GetSubnamesError extends TaggedError('GetSubnamesError')<{
  cause: BignameError
}> {}

class GetV2SubnameStatusError extends TaggedError('GetV2SubnameStatusError')<{
  cause: unknown
}> {}

export class GetIsV1SubnameTakenError extends TaggedError(
  'GetIsV1SubnameTakenError',
)<{
  cause: ensjsv1_GetOwnerErrorType
}> {}

/** How bigname says an ENSv1 subname is held. */
export type V1SubnameWrapping =
  | { readonly isWrapped: false }
  | {
      readonly isWrapped: true
      readonly parentCannotControl: boolean
      /** CANNOT_UNWRAP burned, so the NameWrapper won't let its owner zero it. */
      readonly isLocked: boolean
    }

type Subname = {
  readonly name: string
  readonly labelName: string | null
  readonly labelhash: Hex
  readonly owner: Address
  /** The era bigname serves the subname from; null when it doesn't say. */
  readonly protocol: IndexedProtocol | null
  /** ENSv1 only: null when bigname can't say how the subname is held. */
  readonly v1Wrapping: V1SubnameWrapping | null
  /** ENSv1 only: its record is only in the 2017 registry, which the V1 registry reads through. */
  readonly isInOldRegistry: boolean
  /** ENSv1 only: its own subnames; undefined when bigname did not count them. */
  readonly subnameCount: number | undefined
  /** ENSv2 only: its own expiry, null when it has none (`max(uint64)` reads as none). */
  readonly expiryDate?: Date | null
}

type GetSubnamesParameters = {
  // Passed to bigname as the route validated it (`isValidEnsName`), not
  // through `normalize`: a parent may carry an encoded labelhash, which
  // `normalize` rejects.
  readonly name: string
  readonly protocolVersion: ProtocolVersion
}

/** One page of a name's subnames, with the name's total beside it. */
export type SubnamesPage = {
  /** Only the containing V2 registry was scanned; legacy children may exist. */
  readonly isPartial?: true
  readonly subnames: readonly Subname[]
  /**
   * Every subname the name has, not just the ones on this page; undefined
   * when bigname does not count the list.
   */
  readonly totalCount: number | undefined
  readonly nextCursor: string | null
}

const SUBNAMES_PAGE_SIZE = 100

// The label, when bigname knows it; a child it cannot label is served as
// `[labelhash].parent` and keeps that placeholder.
const toLabelName = (row: BignameSubname, rowLabelhash: Hex) => {
  const label = row.name.split('.')[0]
  return label &&
    !isEncodedLabelhash(label) &&
    labelhash(label) === rowLabelhash
    ? label
    : null
}

const toV1Wrapping = ({ ens_v1 }: BignameSubname): V1SubnameWrapping | null =>
  match(ens_v1?.wrapper_state)
    .with('unwrapped', () => ({ isWrapped: false }) as const)
    .with('wrapped', () => ({
      isWrapped: true,
      parentCannotControl:
        ens_v1?.wrapper_fuses?.parent_cannot_control ?? false,
      isLocked: false,
    }))
    .with(P.union('emancipated', 'locked'), (state) => ({
      isWrapped: true,
      parentCannotControl: true,
      isLocked: state === 'locked',
    }))
    .otherwise(() => null)

// A row bigname serves with no holder or no labelhash cannot be listed,
// linked or deleted. The name is rebuilt from the parent so a parent label
// healed later still reaches its children.
const toSubname =
  (parentName: string) =>
  (row: BignameSubname): readonly Subname[] => {
    if (!row.owner || !row.labelhash) return []
    const labelName = toLabelName(row, row.labelhash)
    const protocol = toProtocol(row.authority)
    return [
      {
        name: `${labelName ?? encodeLabelhash(row.labelhash)}.${parentName}`,
        labelName,
        labelhash: row.labelhash,
        owner: checksumAddress(row.owner),
        protocol,
        v1Wrapping: toV1Wrapping(row),
        isInOldRegistry: row.authority === 'ens_v0',
        subnameCount: row.subname_count,
        ...(protocol === 'v2' && {
          expiryDate: toValidDate(toDate(row.expires_at)),
        }),
      },
    ]
  }

type ChainSubname = {
  readonly hash: Hex
  readonly label: string
  readonly state: {
    readonly status: number
    readonly latestOwner: Address
    readonly expiry: bigint
  }
}

export const toChainSubnames = (
  parent: string,
  rows: readonly ChainSubname[],
): SubnamesPage => {
  const subnames = rows
    .flatMap(({ hash, label, state }): Subname[] => {
      if (
        V2_LABEL_STATUSES[state.status] !== 'registered' ||
        state.latestOwner === zeroAddress
      )
        return []
      const labelName =
        label.length > 0 &&
        !label.includes('.') &&
        labelhash(label) === hash &&
        isNormalizedLabel(label)
          ? label
          : null
      return [
        {
          name: `${labelName ?? encodeLabelhash(hash)}.${parent}`,
          labelName,
          labelhash: hash,
          owner: checksumAddress(state.latestOwner),
          protocol: 'v2',
          v1Wrapping: null,
          isInOldRegistry: false,
          subnameCount: undefined,
          expiryDate: toValidDate(toDate(String(state.expiry))),
        },
      ]
    })
    .sort((a, b) => a.name.localeCompare(b.name))
  return { subnames, totalCount: undefined, nextCursor: null, isPartial: true }
}

// Logs identify candidates only: transfers, releases and expiry change their current state.
const readChainSubnames = async (
  client: Client<Transport, EnsChain>,
  name: string,
  signal?: AbortSignal,
): Promise<SubnamesPage | null> => {
  const [address] = await getNameRegistries(client, { name })
  if (!address) return null
  if (address === zeroAddress) return toChainSubnames(name, [])
  const labels = new Map<Hex, string>()
  const windows = readV2LogWindows(client, signal, (range) =>
    getLogs(client, {
      address,
      event: labelRegisteredEventSnippet[0],
      strict: true,
      ...range,
    }),
  )
  for await (const logs of windows) {
    if (logs.isErr()) return null
    for (const { args } of logs.value) {
      labels.set(args.labelHash, args.label)
      // Never pass a truncated scan off as a total or fan out over an entire large registry.
      if (labels.size > SUBNAMES_PAGE_SIZE) return null
    }
  }
  signal?.throwIfAborted()
  const read = getAction(client, readContract, 'readContract')
  const rows = await Promise.all(
    Array.from(labels, async ([hash, label]) => {
      const state = await read({
        address,
        abi: permissionedRegistryGetStateSnippet,
        functionName: 'getState',
        args: [BigInt(hash)],
      })
      return { hash, label, state }
    }),
  )
  return toChainSubnames(name, rows)
}

const readSubnames = (
  name: string,
  query: {
    readonly mode: 'count' | 'list'
    readonly protocolVersion: ProtocolVersion
    readonly cursor?: string
    readonly withCounts?: boolean
    readonly includeExpired?: boolean
  },
  signal?: AbortSignal,
) =>
  retryStale(
    (requestSignal) =>
      profileIndexer.subnames(
        name,
        {
          namespace: 'ens',
          include_expired: query.includeExpired ? 'true' : 'false',
          sort: 'name',
          page_size: query.mode === 'count' ? 1 : SUBNAMES_PAGE_SIZE,
          ...(query.cursor && { cursor: query.cursor }),
          ...(query.withCounts && { include: ['counts'] }),
        },
        { signal: requestSignal },
      ),
    isStale,
    { signal },
  )
    .map(
      ({ data, page }): SubnamesPage => ({
        subnames: data.flatMap(toSubname(name)),
        totalCount: page?.total_count ?? undefined,
        nextCursor: page?.next_cursor ?? null,
      }),
    )
    .orElse((error) => {
      if (canRecoverSubnames({ ...query, error, isAborted: signal?.aborted })) {
        const failure = new GetSubnamesError({ cause: error })
        return safeGetClient()
          .asyncAndThen((client) =>
            fromPromise(readChainSubnames(client, name, signal), () => failure),
          )
          .mapErr(() => failure)
          .andThen((page) => (page ? okAsync(page) : errAsync(failure)))
      }
      // A name bigname has not indexed has no subnames.
      return error.code === 'not_found'
        ? okAsync<SubnamesPage, GetSubnamesError>({
            subnames: [],
            totalCount: 0,
            nextCursor: null,
          })
        : errAsync(new GetSubnamesError({ cause: error }))
    })

/**
 * Every subnames query for a name sits under this key — the V1 list, the V2
 * pages, the count and the label lookup each add one field to it — so
 * invalidating it after a create, delete or transfer refreshes all of them.
 */
export const getSubnamesQueryKey = createQueryKey<
  'get-subnames',
  GetSubnamesParameters & {
    readonly only?: 'pages' | 'count' | 'label'
    readonly label?: string
    readonly registryAddress?: Address
  }
>('get-subnames')

/**
 * A name's subnames, in either era, one page at a time. A name can hold thousands, so the
 * list is never loaded whole: the page asks for the next one on demand.
 */
export const getSubnamePagesQueryOptions = ({
  name,
  protocolVersion,
}: GetSubnamesParameters) =>
  resultInfiniteQueryOptions({
    queryKey: getSubnamesQueryKey({ name, protocolVersion, only: 'pages' }),
    staleTime: partialPagesStaleTime,
    queryFn: ({ pageParam, signal }) =>
      readSubnames(
        name,
        {
          mode: 'list',
          protocolVersion,
          cursor: pageParam,
          // V1 deletes are refused for a subname with subnames of its own.
          withCounts: protocolVersion === 'ENSv1',
        },
        signal,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: SubnamesPage) => last.nextCursor ?? undefined,
  })

// bigname totals the children it would list, in either era.
export const getSubnamesCount = (
  {
    name,
    includeExpired,
    protocolVersion,
  }: GetSubnamesParameters & {
    /** Counts expired children too, as a row's `subname_count` does. */
    readonly includeExpired?: boolean
  },
  signal?: AbortSignal,
) =>
  // A query cannot resolve to undefined, so an uncounted list reads as null.
  readSubnames(name, { mode: 'count', includeExpired, protocolVersion }, signal)
    .map(({ totalCount }) => totalCount ?? null)
    // Keep failed inclusive checks explicit for the V1 delete preflight.
    .orElse((error) =>
      canOmitSubnameCount({
        includeExpired,
        isAborted: signal?.aborted,
        error: error.cause,
      })
        ? okAsync(null)
        : errAsync(error),
    )

export const getSubnamesCountQueryOptions = (params: GetSubnamesParameters) =>
  resultQueryOptions({
    queryKey: getSubnamesQueryKey({ ...params, only: 'count' }),
    staleTime: missingDataStaleTime,
    queryFn: ({ signal }) => getSubnamesCount(params, signal),
  })

/** What `register` would do with a label: create it, promote a reservation, or refuse. */
export type SubnameLabelStatus = 'available' | 'reserved' | 'registered'

type SubnameLabelParameters = {
  /** The parent name. */
  readonly name: string
  readonly label: string
}

type SubnameLabelStatusParameters = SubnameLabelParameters &
  (
    | { readonly protocolVersion: 'ENSv1' }
    | { readonly protocolVersion: 'ENSv2'; readonly registryAddress: Address }
  )

// V1 asks the registry rather than the indexer: `setSubnodeRecord` overwrites,
// so a subname the parent just created must read as taken straight away.
export const getIsV1SubnameTaken = ResultFn(async function* ({
  name,
  label,
}: SubnameLabelParameters) {
  const client = yield* safeGetClient()
  const owner = yield* fromPromise(
    ensjsv1_getOwner(client, { name: `${label}.${name}` }),
    (e) =>
      new GetIsV1SubnameTakenError({ cause: e as ensjsv1_GetOwnerErrorType }),
  )

  return ok(Boolean(owner))
})

/** `IPermissionedRegistry.Status`, in declaration order. */
const V2_LABEL_STATUSES: readonly SubnameLabelStatus[] = [
  'available',
  'reserved',
  'registered',
]

// The subregistry, not bigname: bigname reports an expired label as taken and
// has no reserved state, and `register` decides by the registry's own status.
const getV2SubnameStatus = ResultFn(async function* ({
  registryAddress,
  label,
}: {
  readonly registryAddress: Address
  readonly label: string
}) {
  const client = yield* safeGetClient()
  const readContractAction = getAction(client, readContract, 'readContract')
  const status = yield* fromPromise(
    readContractAction({
      address: registryAddress,
      abi: permissionedRegistryGetStatusSnippet,
      functionName: 'getStatus',
      // `LibLabel.id`: the label's bytes, never `labelhash`'s encoded passthrough.
      args: [BigInt(keccak256(stringToBytes(label)))],
    }),
    (cause) => new GetV2SubnameStatusError({ cause }),
  )
  const labelStatus = V2_LABEL_STATUSES[status]
  if (!labelStatus)
    return err(
      new GetV2SubnameStatusError({
        cause: new Error(`Unknown registry status ${status}`),
      }),
    )
  return ok(labelStatus)
})

type SubnameLabelStatusError = InferErrTypes<
  ReturnType<typeof getIsV1SubnameTaken | typeof getV2SubnameStatus>
>

/**
 * Where a name's subname with this label stands. Asked about the one label,
 * so the answer doesn't depend on how much of the list has been loaded.
 */
export const getSubnameLabelStatusQueryOptions = (
  params: SubnameLabelStatusParameters,
) =>
  resultQueryOptions({
    queryKey: getSubnamesQueryKey({ ...params, only: 'label' }),
    queryFn: (): ResultAsync<SubnameLabelStatus, SubnameLabelStatusError> =>
      params.protocolVersion === 'ENSv1'
        ? getIsV1SubnameTaken(params).map((isTaken) =>
            isTaken ? 'registered' : 'available',
          )
        : getV2SubnameStatus(params),
  })
