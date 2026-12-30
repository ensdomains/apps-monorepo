import { ResultFn, TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import {
  registryOwnerSnippet,
  registryResolverSnippet,
} from '@ensdomains/ensjs/contracts'
import { getDnsDefaultResolver } from '@ensdomains/ensjs/dns'
import { fromPromise, ok } from 'neverthrow'
import { type Address, isAddressEqual, namehash } from 'viem'
import { readContract } from 'viem/actions'
import { NAME_HISTORY_PAGE_SIZE } from '@/features/profile/hooks/useNameHistory'
import { bigname } from '@/lib/bigname'
import { ensChain } from '@/lib/wagmi'
import { safeGetClient } from '@/lib/wagmi/helpers'
import { isOwnResolver } from '../helpers/dnsClaim'
import { getResolverSetter } from '../helpers/oldResolver'

class GetOldV1ResolverError extends TaggedError('GetOldV1ResolverError')<{
  cause: unknown
}> {}

const v1Registry = {
  address: getChainContractAddress({
    chain: ensChain,
    contract: 'ensLegacyRegistry',
  }),
}

export const getV1Resolver = ResultFn(async function* (name: string) {
  const client = yield* safeGetClient()
  return fromPromise(
    readContract(client, {
      ...v1Registry,
      abi: registryResolverSnippet,
      functionName: 'resolver',
      args: [namehash(name)],
    }),
    (cause) => new GetOldV1ResolverError({ cause }),
  )
})

type GetOldV1ResolverParameters = {
  readonly name: string
  readonly owner: Address
  readonly registrarAddress: Address
}

/**
 * After an import by someone else, the name can still use the resolver of its
 * previous owner. Null when `owner` set it, so a
 * resolver they chose never comes up, and when the history does not say who did.
 */
const getOldV1Resolver = ResultFn(async function* ({
  name,
  owner,
  registrarAddress,
}: GetOldV1ResolverParameters) {
  const client = yield* safeGetClient()
  const [v1Owner, defaultResolver] = yield* fromPromise(
    Promise.all([
      readContract(client, {
        ...v1Registry,
        abi: registryOwnerSnippet,
        functionName: 'owner',
        args: [namehash(name)],
      }),
      getDnsDefaultResolver(client, { registrarAddress }),
    ]),
    (cause) => new GetOldV1ResolverError({ cause }),
  )
  const resolver = yield* getV1Resolver(name)
  if (
    !isAddressEqual(v1Owner, owner) ||
    !isOwnResolver({ resolver, defaultResolver, chainId: ensChain.id })
  )
    return ok<Address | null>(null)

  const history = yield* bigname.nameHistory(name, {
    namespace: 'ens',
    include: ['data', 'raw'],
    type: ['resolver', 'authority'],
    order: 'desc',
    page_size: NAME_HISTORY_PAGE_SIZE,
  })
  const setter = getResolverSetter(history.data, resolver)
  return ok<Address | null>(
    setter && !isAddressEqual(setter, owner) ? resolver : null,
  )
})

const getOldV1ResolverQueryKey = createQueryKey<
  'dns-old-v1-resolver',
  GetOldV1ResolverParameters
>('dns-old-v1-resolver')

export const getOldV1ResolverQueryOptions = (
  params: GetOldV1ResolverParameters,
) =>
  resultQueryOptions({
    queryKey: getOldV1ResolverQueryKey(params),
    queryFn: ({ queryKey: [, p] }) => getOldV1Resolver(p),
  })
