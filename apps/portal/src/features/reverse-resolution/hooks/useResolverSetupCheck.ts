import { useMutation } from '@tanstack/react-query'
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
  readonly refetchPermissions: () => Promise<void>
}) =>
  useMutation({
    mutationKey: ['recheck-primary-name', name, account],
    mutationFn: async (refetchPermission: () => Promise<void>) => {
      await Promise.all([
        refetchAddress({ throwOnError: true }),
        refetchPermissions(),
        refetchPermission(),
      ])
    },
  })
