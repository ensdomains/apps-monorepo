import {
  type BignameError,
  MAX_PAGE_SIZE,
  type PermissionRow,
  readAllEnvelopes,
} from '@ens-apps/indexer/bigname'
import { TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import { proxyDeployedEventSnippet } from '@ensdomains/ensjs-abi/v2/verifiableFactory'
import { ResultAsync } from 'neverthrow'
import { type Address, getAddress } from 'viem'
import { getLogs } from 'viem/actions'
import { envConfig } from '@/config'
import {
  filterPermissionedResolverAddresses,
  type ProxyDeployedLog,
} from '@/features/resolver/utils/permissionedResolver'
import { bigname } from '@/lib/bigname'
import { ensChain } from '@/lib/wagmi'
import { safeGetClient } from '@/lib/wagmi/helpers'

class WalletResolversError extends TaggedError('WalletResolversError')<{
  readonly cause: unknown
}> {}

/** The distinct resolvers a wallet holds a resolver-scoped role on, in first-seen order. */
export const resolversFromPermissions = (
  rows: readonly PermissionRow[],
  chainId: number,
): Address[] => [
  ...new Set(
    rows.flatMap((row) =>
      row.grant_scope.kind === 'resolver' &&
      row.grant_scope.detail.resolver.chain_id === chainId
        ? [getAddress(row.grant_scope.detail.resolver.address)]
        : [],
    ),
  ),
]

const readFromBigname = (wallet: Address, signal: AbortSignal | undefined) =>
  readAllEnvelopes(
    (cursor, pageSignal) =>
      bigname.permissions(
        {
          address: wallet,
          page_size: MAX_PAGE_SIZE,
          ...(cursor && { cursor }),
        },
        { signal: pageSignal },
      ),
    { signal },
  ).map((pages) =>
    resolversFromPermissions(
      pages.flatMap((page) => page.data),
      envConfig.chain.id,
    ),
  )

/** The factory's deploy logs, for when bigname cannot answer. */
const readFromLogs = (wallet: Address) =>
  safeGetClient()
    .asyncAndThen((client) =>
      ResultAsync.fromPromise(
        getLogs(client, {
          address: getChainContractAddress({
            chain: ensChain,
            contract: 'ensVerifiableFactory',
          }),
          event: proxyDeployedEventSnippet[0],
          args: { sender: wallet },
          fromBlock: 0n,
          toBlock: 'latest',
        }),
        (cause) => cause,
      ),
    )
    .map((logs) =>
      filterPermissionedResolverAddresses(
        logs as readonly ProxyDeployedLog[],
        getChainContractAddress({
          chain: ensChain,
          contract: 'ensPermissionedResolverImpl',
        }),
      ),
    )

/** The resolvers a wallet can offer as a choice: bigname first, the factory logs when it fails. */
export const getWalletResolvers = (
  { wallet }: { readonly wallet: Address },
  signal?: AbortSignal,
) =>
  readFromBigname(wallet, signal)
    .orElse((_: BignameError) => readFromLogs(wallet))
    .mapErr((cause) => new WalletResolversError({ cause }))

export const walletResolversQueryKey = createQueryKey<
  'wallet-resolvers',
  { readonly wallet: Address }
>('wallet-resolvers')

export const getWalletResolversQueryOptions = (params: {
  readonly wallet: Address
}) =>
  resultQueryOptions({
    queryKey: walletResolversQueryKey(params),
    queryFn: ({ queryKey: [, params], signal }) =>
      getWalletResolvers(params, signal),
  })
