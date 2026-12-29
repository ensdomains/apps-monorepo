import {
  type ProtocolVersion as IndexedProtocol,
  type Subname as IndexedSubname,
  type IndexerReadError,
  retryStaleRead,
} from '@ens-apps/indexer/reads'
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
import { encodeLabelhash } from '@ensdomains/ensjs/utils'
import { permissionedRegistryGetStatusSnippet } from '@ensdomains/ensjs-abi/v2/permissionedRegistry'
import { err, fromPromise, ok, type ResultAsync } from 'neverthrow'
import { match, P } from 'ts-pattern'
import {
  type Address,
  checksumAddress,
  type Hex,
  keccak256,
  labelhash,
  stringToBytes,
} from 'viem'
import { readContract } from 'viem/actions'
import { getAction } from 'viem/utils'
import { indexer } from '@/lib/indexer'
import { safeGetClient } from '@/lib/wagmi/helpers'
import { toValidDate } from '@/utils/temporal'
import { isEncodedLabelhash } from '@/utils/token/isNormalized'
import type { ProtocolVersion } from '@/utils/types'

class GetSubnamesError extends TaggedError('GetSubnamesError')<{
  cause: IndexerReadError
}> {}

class GetV2SubnameStatusError extends TaggedError('GetV2SubnameStatusError')<{
  cause: unknown
}> {}

export class GetIsV1SubnameTakenError extends TaggedError(
  'GetIsV1SubnameTakenError',
)<{
  cause: ensjsv1_GetOwnerErrorType
}> {}

/** How the indexer says an ENSv1 subname is held. */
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
  /** The era the indexer serves the subname from; null when it doesn't say. */
  readonly protocol: IndexedProtocol | null
  /** ENSv1 only: null when the indexer can't say how the subname is held. */
  readonly v1Wrapping: V1SubnameWrapping | null
  /** ENSv1 only: its record is only in the 2017 registry, which the V1 registry reads through. */
  readonly isInOldRegistry: boolean
  /** ENSv1 only: its own subnames; undefined when the indexer did not count them. */
  readonly subnameCount: number | undefined
  /** ENSv2 only: its own expiry, null when it has none (`max(uint64)` reads as none). */
  readonly expiryDate?: Date | null
}

type GetSubnamesParameters = {
  // Passed to the indexer as the route validated it (`isValidEnsName`), not
  // through `normalize`: a parent may carry an encoded labelhash, which
  // `normalize` rejects.
  readonly name: string
  readonly protocolVersion: ProtocolVersion
}

/** One page of a name's subnames, with the name's total beside it. */
export type SubnamesPage = {
  readonly subnames: readonly Subname[]
  /**
   * Every subname the name has, not just the ones on this page; undefined
   * when the indexer does not count the list.
   */
  readonly totalCount: number | undefined
  readonly nextCursor: string | null
}

const SUBNAMES_PAGE_SIZE = 100

// The label, when the indexer knows it; a child it cannot label is served as
// `[labelhash].parent` and keeps that placeholder.
const toLabelName = (row: IndexedSubname, rowLabelhash: Hex) => {
  const label = row.name.split('.')[0]
  return label &&
    !isEncodedLabelhash(label) &&
    labelhash(label) === rowLabelhash
    ? label
    : null
}

const toV1Wrapping = ({ wrapper }: IndexedSubname): V1SubnameWrapping | null =>
  match(wrapper?.state)
    .with('unwrapped', () => ({ isWrapped: false }) as const)
    .with('wrapped', () => ({
      isWrapped: true,
      parentCannotControl: wrapper?.hasParentCannotControlFuse ?? false,
      isLocked: false,
    }))
    .with(P.union('emancipated', 'locked'), (state) => ({
      isWrapped: true,
      parentCannotControl: true,
      isLocked: state === 'locked',
    }))
    .otherwise(() => null)

// A row the indexer serves with no holder or no labelhash cannot be listed,
// linked or deleted. The name is rebuilt from the parent so a parent label
// healed later still reaches its children.
const toSubname =
  (parentName: string) =>
  (row: IndexedSubname): readonly Subname[] => {
    if (!row.owner || !row.labelhash) return []
    const labelName = toLabelName(row, row.labelhash)
    return [
      {
        name: `${labelName ?? encodeLabelhash(row.labelhash)}.${parentName}`,
        labelName,
        labelhash: row.labelhash,
        owner: checksumAddress(row.owner),
        protocol: row.protocol,
        v1Wrapping: toV1Wrapping(row),
        isInOldRegistry: row.isInOldRegistry,
        subnameCount: row.subnameCount,
        ...(row.protocol === 'v2' && {
          expiryDate: toValidDate(row.expiresAt),
        }),
      },
    ]
  }

const readSubnames = (
  name: string,
  query: {
    readonly pageSize: number
    readonly cursor?: string
    readonly withCounts?: boolean
    readonly includeTotal?: boolean
    readonly includeExpired?: boolean
  },
  signal?: AbortSignal,
) =>
  // A name the indexer has not indexed reads as an empty page.
  retryStaleRead(
    (requestSignal) =>
      indexer.getSubnames(
        {
          name,
          includeExpired: query.includeExpired ?? false,
          pageSize: query.pageSize,
          ...(query.cursor && { cursor: query.cursor }),
          ...(query.withCounts && { includeCounts: true }),
          ...(query.includeTotal && { includeTotal: true }),
        },
        { signal: requestSignal },
      ),
    { signal },
  )
    .map(
      ({ items, nextCursor, totalCount }): SubnamesPage => ({
        subnames: items.flatMap(toSubname(name)),
        totalCount: totalCount ?? undefined,
        nextCursor,
      }),
    )
    .mapErr((cause) => new GetSubnamesError({ cause }))

// Skip reservation-only pages, leaving long runs to the Load more button.
const readListedSubnames = ResultFn(async function* (
  { name, protocolVersion }: GetSubnamesParameters,
  cursor: string | undefined,
  signal: AbortSignal,
) {
  const read = (after?: string) =>
    readSubnames(
      name,
      {
        pageSize: SUBNAMES_PAGE_SIZE,
        cursor: after,
        // V1 deletes are refused for a subname with subnames of its own.
        withCounts: protocolVersion === 'ENSv1',
      },
      signal,
    )
  let page = yield* read(cursor)
  const totalCount = page.totalCount
  for (
    let i = 1;
    i < 3 && page.subnames.length === 0 && page.nextCursor !== null;
    i++
  ) {
    const next = await read(page.nextCursor)
    if (next.isErr()) {
      // Keep the cursor for Load more if only the lookahead timed out.
      if (next.error.cause.kind === 'unavailable' && signal.aborted === false)
        break
      return err(next.error)
    }
    page = next.value
  }
  return ok({ ...page, totalCount: totalCount ?? page.totalCount })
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
    queryFn: ({ pageParam, signal }) =>
      readListedSubnames({ name, protocolVersion }, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: SubnamesPage) => last.nextCursor ?? undefined,
  })

// The indexer totals the children it would list, in either era.
export const getSubnamesCount = (
  {
    name,
    includeExpired,
  }: GetSubnamesParameters & {
    /** Counts expired children too, as a row's `subnameCount` does. */
    readonly includeExpired?: boolean
  },
  signal?: AbortSignal,
) =>
  // A query cannot resolve to undefined, so an uncounted list reads as null.
  readSubnames(
    name,
    { pageSize: 1, includeExpired, includeTotal: true },
    signal,
  ).map(({ totalCount }) => totalCount ?? null)

export const getSubnamesCountQueryOptions = (params: GetSubnamesParameters) =>
  resultQueryOptions({
    queryKey: getSubnamesQueryKey({ ...params, only: 'count' }),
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

// The subregistry, not the indexer: the indexer reports an expired label as taken and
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
