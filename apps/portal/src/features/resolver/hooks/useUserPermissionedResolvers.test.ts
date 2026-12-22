import {
  BignameError,
  type PermissionRow,
  type Power,
} from '@ens-apps/indexer/bigname'
import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import { eacRolesChangedEventSnippet } from '@ensdomains/ensjs-abi/v2/enhancedAccessControl'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { errAsync, ok, okAsync } from 'neverthrow'
import {
  type Address,
  createClient,
  custom,
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  type Hex,
  numberToHex,
  pad,
  parseAbiParameters,
  RpcRequestError,
} from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ROLES_FROM_BLOCK } from '@/lib/roles/rolesFromBlock'
import { ensChain } from '@/lib/wagmi'

const IMPLEMENTATION = getChainContractAddress({
  chain: ensChain,
  contract: 'ensPermissionedResolverImpl',
})

const WALLET: Address = '0x173e184a4cabe64778f7662d756d042ea6767fd6'
// Deployed through the wallet's smart account, as the Manager does.
const RESOLVER: Address = '0x5892c563b693980f1f597496acd5ff5a2b1c4276'
// Emits a role event naming the wallet but is no factory proxy.
const IMPOSTOR: Address = '0x3333333333333333333333333333333333333333'
// A registry also emits root role events; its slot holds no implementation.
const REGISTRY: Address = '0x4444444444444444444444444444444444444444'
// What both the Explorer's and the Manager's deploys grant the wallet.
const ALL_ROLES = BigInt(`0x${'1'.repeat(64)}`)

const asWord = (address: Address): Hex =>
  encodeAbiParameters(parseAbiParameters('address'), [address])

const roleLog = (
  address: Address,
  index: number,
  newRoleBitmap = ALL_ROLES,
) => ({
  address,
  topics: encodeEventTopics({
    abi: eacRolesChangedEventSnippet,
    eventName: 'EACRolesChanged',
    args: { resource: 0n, account: WALLET },
  }),
  data: encodeAbiParameters(parseAbiParameters('uint256, uint256'), [
    0n,
    newRoleBitmap,
  ]),
  blockNumber: numberToHex(ROLES_FROM_BLOCK + BigInt(index)),
  blockHash: pad('0x01'),
  transactionHash: pad('0x02'),
  transactionIndex: '0x0',
  logIndex: numberToHex(index),
  removed: false,
})

let getLogsFilters: unknown[] = []
let logsResponse: () => unknown[] = () => []

const factoryRefusal = () => {
  throw new RpcRequestError({
    body: {},
    // VerificationFailed(address)
    error: {
      code: 3,
      message: 'execution reverted',
      data: `0x4c87e2b6${'0'.repeat(64)}`,
    },
    url: 'http://localhost',
  })
}

const node: Record<string, (params: readonly unknown[]) => unknown> = {
  eth_getLogs: ([filter]) => {
    getLogsFilters.push(filter)
    return logsResponse()
  },
  // Every candidate but the registry names the official implementation.
  eth_getStorageAt: ([address]) =>
    address === REGISTRY ? pad('0x00') : asWord(IMPLEMENTATION),
  // The factory vouches for the resolver only.
  eth_call: ([request]) =>
    (request as { data: Hex }).data.includes(RESOLVER.slice(2))
      ? asWord(IMPLEMENTATION)
      : factoryRefusal(),
}

const ADMIN_POWERS: readonly Power[] = [
  'admin_set_addr',
  'admin_set_text',
  'admin_set_contenthash',
  'admin_set_abi',
  'admin_set_interface',
  'admin_set_name',
  'admin_set_data',
  'admin_link',
  'admin_can_name',
  'admin_upgrade',
]

const grantRow = (
  resolver: Address,
  overrides: Partial<PermissionRow> = {},
): PermissionRow => ({
  address: WALLET,
  grant_scope: {
    kind: 'resolver',
    detail: { resolver: { chain_id: ensChain.id, address: resolver } },
  },
  powers: ADMIN_POWERS,
  eac_resource: '0',
  ...overrides,
})

const indexerDown = () =>
  errAsync(new BignameError({ code: 'internal_error', message: 'down' }))

let permissionsResponse: (query: { cursor?: string }) => unknown = indexerDown

const indexed = (
  rows: readonly PermissionRow[],
  nextCursor: string | null = null,
) =>
  okAsync({
    data: rows,
    page: {
      cursor: null,
      next_cursor: nextCursor,
      page_size: rows.length,
      total_count: null,
      has_more: nextCursor !== null,
    },
    meta: { as_of: {} },
  })

vi.mock('@/lib/bigname', () => ({
  bigname: {
    permissions: (query: { cursor?: string }) => permissionsResponse(query),
  },
}))

vi.mock('@/lib/wagmi/helpers', () => ({
  safeGetClient: () =>
    ok(
      createClient({
        chain: ensChain,
        transport: custom({
          request: async ({ method, params }) => {
            const answer = node[method]
            if (!answer) throw new Error(`unexpected ${method}`)
            return answer(params as readonly unknown[])
          },
        }),
      }),
    ),
}))

const {
  getUserPermissionedResolvers,
  getUserPermissionedResolversQueryOptions,
} = await import('./useUserPermissionedResolvers')
const { invalidateResolverOverview } = await import('./useResolverOverview')

describe('getUserPermissionedResolvers', () => {
  beforeEach(() => {
    getLogsFilters = []
    logsResponse = () => []
    permissionsResponse = indexerDown
  })

  it('lists the verified resolvers bigname reports, without scanning the node', async () => {
    permissionsResponse = () =>
      indexed([grantRow(RESOLVER), grantRow(IMPOSTOR), grantRow(REGISTRY)])

    const result = await getUserPermissionedResolvers({ account: WALLET })

    expect(result._unsafeUnwrap()).toEqual([getAddress(RESOLVER)])
    expect(getLogsFilters).toEqual([])
  })

  it.each([
    ['fails', indexerDown],
    [
      'returns more rows than the indexed read takes',
      () => indexed(Array(1001).fill(grantRow(IMPOSTOR))),
    ],
    [
      'cannot tell which resource a grant is on',
      () => indexed([grantRow(RESOLVER, { eac_resource: undefined })]),
    ],
  ])('falls back to the node when bigname %s', async (_, response) => {
    permissionsResponse = response
    logsResponse = () => [roleLog(RESOLVER, 0)]

    const result = await getUserPermissionedResolvers({ account: WALLET })

    expect(result._unsafeUnwrap()).toEqual([getAddress(RESOLVER)])
    expect(getLogsFilters).toHaveLength(1)
  })

  it('lists the verified resolvers granting the wallet its roles', async () => {
    logsResponse = () => [
      roleLog(RESOLVER, 0),
      roleLog(IMPOSTOR, 1),
      roleLog(REGISTRY, 2),
    ]

    const result = await getUserPermissionedResolvers({ account: WALLET })

    expect(result._unsafeUnwrap()).toEqual([getAddress(RESOLVER)])
    expect(getLogsFilters).toEqual([
      {
        topics: encodeEventTopics({
          abi: eacRolesChangedEventSnippet,
          eventName: 'EACRolesChanged',
          args: { resource: 0n, account: WALLET },
        }),
        fromBlock: numberToHex(ROLES_FROM_BLOCK),
        toBlock: undefined,
      },
    ])
  })

  // An empty list reads as "no resolvers", so a failed scan must not become one.
  it('fails rather than listing nothing when bigname and the log read both fail', async () => {
    logsResponse = () => {
      throw new Error('ranges over 10000 blocks are not supported')
    }

    const result = await getUserPermissionedResolvers({ account: WALLET })

    expect(result.isErr()).toBe(true)
  })
})

describe('the Change resolver picker after a role write', () => {
  // The portal caches reads for an hour, so only invalidation refetches.
  const watchPicker = async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: 60 * 60 * 1000, retry: false } },
    })
    const observer = new QueryObserver(
      queryClient,
      getUserPermissionedResolversQueryOptions({ account: WALLET }),
    )
    const unsubscribe = observer.subscribe(() => {})
    await queryClient.refetchQueries()
    return { queryClient, observer, unsubscribe }
  }

  it.each([
    [
      'drops a resolver once its last root admin role is revoked',
      [roleLog(RESOLVER, 0)],
      [roleLog(RESOLVER, 0), roleLog(RESOLVER, 1, 0n)],
      [getAddress(RESOLVER)],
      [],
    ],
    [
      'adds a resolver once a grant makes it eligible',
      [roleLog(RESOLVER, 0, 0n)],
      [roleLog(RESOLVER, 0, 0n), roleLog(RESOLVER, 1)],
      [],
      [getAddress(RESOLVER)],
    ],
  ])('%s', async (_, before, after, listedBefore, listedAfter) => {
    logsResponse = () => before
    const { queryClient, observer, unsubscribe } = await watchPicker()
    expect(observer.getCurrentResult().data).toEqual(listedBefore)

    logsResponse = () => after
    // What the grant and revoke success paths call.
    await invalidateResolverOverview(queryClient, RESOLVER)

    expect(observer.getCurrentResult().data).toEqual(listedAfter)
    unsubscribe()
  })
})
