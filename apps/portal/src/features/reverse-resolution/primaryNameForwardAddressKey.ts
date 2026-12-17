import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'

export const primaryNameForwardAddressKey = createQueryKey<
  'get-primary-name-forward-address',
  { readonly name: string }
>('get-primary-name-forward-address')
