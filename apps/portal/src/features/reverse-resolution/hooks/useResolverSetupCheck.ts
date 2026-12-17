import {
  type QueryClient,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query'
import type { Address } from 'viem'

export const useResolverSetupCheck = ({
  name,
  account,
  refetchAddress,
  refetchPermissions,
}: {
  readonly name: string
  readonly account: Address | undefined
  readonly refetchAddress: (options: {
    readonly throwOnError: boolean
  }) => Promise<unknown>
  readonly refetchPermissions: (client: QueryClient) => Promise<void>
}) => {
  const client = useQueryClient()
  // Resolver replacement is optional: its availability must not gate a primary-name write.
  const replacement = useMutation({
    mutationKey: ['recheck-resolver-change', name, account],
    mutationFn: (refetch: (client: QueryClient) => Promise<void>) =>
      refetch(client),
  })
  const check = useMutation({
    mutationKey: ['recheck-primary-name', name, account],
    mutationFn: async () => {
      await Promise.all([
        refetchAddress({ throwOnError: true }),
        refetchPermissions(client),
      ])
    },
  })
  return {
    status: check.status,
    isSuccess: check.isSuccess,
    isPending: check.isPending || replacement.isPending,
    isError: check.isError,
    hasResolverPermissionError: replacement.isError,
    mutate: (refetch: (client: QueryClient) => Promise<void>) => {
      replacement.mutate(refetch)
      check.mutate()
    },
  }
}
