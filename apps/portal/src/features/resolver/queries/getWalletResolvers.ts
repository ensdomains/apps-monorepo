import {
  MAX_PAGE_SIZE,
  type PermissionRow,
  readAllEnvelopes,
} from '@ens-apps/indexer/bigname'
import { TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import { type Address, getAddress } from 'viem'
import { envConfig } from '@/config'
import { bigname } from '@/lib/bigname'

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

/** Role grants only: a factory log names the deployer, and a scan from block 0 is not that list. */
export const getWalletResolvers = (
  { wallet }: { readonly wallet: Address },
  signal?: AbortSignal,
) =>
  readFromBigname(wallet, signal).mapErr(
    (cause) => new WalletResolversError({ cause }),
  )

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
