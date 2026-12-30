import { ResultFn, TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import { getDnsDefaultResolver, importDnsName } from '@ensdomains/ensjs/dns'
import { fromPromise, ok } from 'neverthrow'
import {
  type Address,
  encodeFunctionData,
  type Hex,
  isAddressEqual,
} from 'viem'
import { call, simulateContract } from 'viem/actions'
import { ensChain } from '@/lib/wagmi'
import { safeGetClient } from '@/lib/wagmi/helpers'
import { resolveEnsOwner } from '@/utils/ens/resolveEnsOwner'
import {
  buildDnsClaim,
  isOwnResolver,
  needsManagerSync,
} from '../helpers/dnsClaim'
import { getDnsImportDataResult } from './getDnsImportData'
import { getDnsOwnerResult } from './getDnsOwner'
import { getV1Resolver } from './getOldV1Resolver'

/** The registrar refused the claim, or the check did not reach it. */
export class DnsClaimCheckError extends TaggedError('DnsClaimCheckError')<{
  cause: unknown
}> {}

export type DnsClaimCall = { readonly to: Address; readonly data: Hex }

export type DnsClaim = {
  readonly call: DnsClaimCall
  /** The v1 `proveAndClaim` to send first, when v1 has a different manager. */
  readonly managerSync: DnsClaimCall | null
  /**
   * The v1 resolver, when `managerSync` would leave one that is not ENS's own.
   * `replace` takes the place of `managerSync`; only the DNS owner can send it,
   * and it needs the PublicResolver approval.
   */
  readonly oldResolver: {
    readonly address: Address
    readonly replace: DnsClaimCall
  } | null
}

type GetDnsClaimParameters = {
  readonly registrarAddress: Address
  readonly name: string
  readonly from: Address
  /** Only the DNS owner can set one. Null uses the registrar's default resolver. */
  readonly customResolver: Address | null
}

/**
 * Gets a fresh proof, builds the `claim` call of the v2 DNS registrar and
 * simulates it, so a refusal shows before the wallet opens. Also gives the v1
 * call that must go first when v1 has a different manager.
 */
export const getDnsClaim = ResultFn(async function* ({
  registrarAddress,
  name,
  from,
  customResolver,
}: GetDnsClaimParameters) {
  const client = yield* safeGetClient()
  const dnsImportData = yield* getDnsImportDataResult({ name })
  const resolverAddress =
    customResolver ??
    (yield* fromPromise(
      getDnsDefaultResolver(client, { registrarAddress }),
      (cause) => new DnsClaimCheckError({ cause }),
    ))

  const claim = buildDnsClaim({
    chain: ensChain,
    registrarAddress,
    name,
    dnsImportData,
    from,
    resolverAddress,
  })
  yield* fromPromise(
    simulateContract(client, claim),
    (cause) => new DnsClaimCheckError({ cause }),
  )

  const dnsOwner = yield* getDnsOwnerResult({ name, strict: true })
  const v1Owner = yield* fromPromise(
    resolveEnsOwner(client, name),
    (cause) => new DnsClaimCheckError({ cause }),
  )
  const managerSync =
    dnsOwner &&
    needsManagerSync({
      v1Owner: v1Owner?.owner ?? null,
      dnsOwner,
      customResolver,
    })
      ? importDnsName.makeFunctionData(ensChain, { name, dnsImportData })
      : null
  if (managerSync) {
    yield* fromPromise(
      call(client, { account: from, ...managerSync }),
      (cause) => new DnsClaimCheckError({ cause }),
    )
  }

  const v1Resolver =
    managerSync && dnsOwner && isAddressEqual(from, dnsOwner)
      ? yield* getV1Resolver(name)
      : null
  const oldResolver =
    v1Resolver &&
    isOwnResolver({
      resolver: v1Resolver,
      defaultResolver: resolverAddress,
      chainId: ensChain.id,
    })
      ? {
          address: v1Resolver,
          replace: importDnsName.makeFunctionData(ensChain, {
            name,
            dnsImportData,
            address: from,
          }),
        }
      : null

  return ok<DnsClaim>({
    call: { to: claim.address, data: encodeFunctionData(claim) },
    managerSync,
    oldResolver,
  })
})

const getDnsClaimQueryKey = createQueryKey<'dns-claim', GetDnsClaimParameters>(
  'dns-claim',
)

export const getDnsClaimQueryOptions = (params: GetDnsClaimParameters) =>
  resultQueryOptions({
    queryKey: getDnsClaimQueryKey(params),
    queryFn: ({ queryKey: [, p] }) => getDnsClaim(p),
    // As for the v1 proof: a fresh snapshot each time, and no retry.
    retry: false,
    staleTime: 0,
    gcTime: 0,
  })
