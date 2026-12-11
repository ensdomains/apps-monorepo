import { readDedicatedResolverPlan } from '@ens-apps/transaction-manager'
import { TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import { useQuery } from '@tanstack/react-query'
import { errAsync } from 'neverthrow'
import type { Address, PublicClient } from 'viem'

class WalletResolverPlanError extends TaggedError('WalletResolverPlanError')<{
  cause: unknown
}> {}

type WalletResolverPlanParams = {
  readonly publicClient: PublicClient | undefined
  readonly chainId: number
  /** Deploys the resolver and holds its roles, as in the machine's own check. */
  readonly wallet: Address | undefined
}

const getWalletResolverPlanQueryKey = createQueryKey<
  'wallet-resolver-plan',
  { readonly chainId: number; readonly wallet: Address | undefined }
>('wallet-resolver-plan')

/** The resolver the wallet's next registration uses, read as the machine reads it. */
export const getWalletResolverPlanQueryOptions = ({
  publicClient,
  chainId,
  wallet,
}: WalletResolverPlanParams) =>
  resultQueryOptions({
    queryKey: getWalletResolverPlanQueryKey({ chainId, wallet }),
    queryFn: () =>
      publicClient && wallet
        ? readDedicatedResolverPlan({
            publicClient,
            deployer: wallet,
            owner: wallet,
          }).mapErr((cause) => new WalletResolverPlanError({ cause }))
        : errAsync(
            new WalletResolverPlanError({ cause: 'No wallet or chain client' }),
          ),
    enabled: Boolean(publicClient && wallet),
    // A deploy or a role change since the last read changes the answer.
    staleTime: 0,
  })

export const useWalletResolverPlan = (params: WalletResolverPlanParams) =>
  useQuery(getWalletResolverPlanQueryOptions(params))
