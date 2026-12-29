import { ResultAsync } from 'neverthrow'
import { namehash } from 'viem'
import type { IndexerClient } from '../reads/client.types'
import type { Address } from '../reads/common.types'
import type { IndexerReadError } from '../reads/errors'
import type { GraphqlRequest } from '../shared/graphql'
import { toBatches } from './filters'
import * as V2 from './queries'
import * as V1 from './v1/queries'
import type { V1Domain } from './v1/types'
import type { V2Domain } from './zigens.types'

export type ReadContext = Readonly<{
  readRoleBlocks?: (
    address: Address,
  ) => ResultAsync<readonly bigint[], IndexerReadError>
  zigens: GraphqlRequest
  zigensV1: GraphqlRequest
  nameWrapper: string
  now: () => Date
  chainId: number
  bigname: IndexerClient | undefined
}>

export const encodedNode = (name: string) =>
  /(?:^|\.)\[[0-9a-f]{64}\](?:\.|$)/i.test(name) ? namehash(name) : undefined

export const domainReaders = ({ zigens, zigensV1 }: ReadContext) => {
  // Full domain selections cost up to 28 units per row against a 10,000-unit budget.
  const readDomains = <Domain>(
    request: GraphqlRequest,
    documents:
      | Pick<typeof V2, 'DOMAINS_BY_NAMES' | 'DOMAIN_BY_ID'>
      | Pick<typeof V1, 'DOMAINS_BY_NAMES' | 'DOMAIN_BY_ID'>,
    names: readonly string[],
    signal?: AbortSignal,
  ) => {
    const plain: string[] = []
    const nodes = new Map<string, string>()
    for (const name of names) {
      const id = encodedNode(name)
      if (id) nodes.set(id, name)
      else plain.push(name)
    }
    return ResultAsync.combine([
      ...toBatches(plain, 300).map((batch) =>
        request<{ domains: readonly Domain[] }>(
          documents.DOMAINS_BY_NAMES,
          { names: batch, first: batch.length },
          signal,
        ).map(({ domains }) => domains),
      ),
      // The singular lookup heals encoded labels but hides unreachable domains.
      ...Array.from(nodes, ([id, name]) =>
        request<{ domain: Domain | null; domains: readonly Domain[] }>(
          documents.DOMAIN_BY_ID,
          { id, names: [name] },
          signal,
        ).map(({ domain, domains }) => (domain ? [domain] : (domains ?? []))),
      ),
    ]).map((batches) => batches.flat())
  }

  const readV2Domains = (names: readonly string[], signal?: AbortSignal) =>
    readDomains<V2Domain>(zigens, V2, names, signal).map((domains) =>
      domains.filter((domain) => domain.protocol === 'v2'),
    )

  const readV1Domains = (names: readonly string[], signal?: AbortSignal) =>
    readDomains<V1Domain>(zigensV1, V1, names, signal)

  /** ENSv2 rows of these names, reservations of ENSv1 names included, by name. */
  const readReservations = (names: readonly string[], signal?: AbortSignal) =>
    readV2Domains(names, signal).map(
      (domains) =>
        new Map(domains.map((domain) => [domain.name ?? '', domain])),
    )

  return { readV1Domains, readV2Domains, readReservations }
}

export type DomainReaders = ReturnType<typeof domainReaders>
