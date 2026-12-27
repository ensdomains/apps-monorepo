import { ResultAsync } from 'neverthrow'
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

export const domainReaders = ({ zigens, zigensV1 }: ReadContext) => {
  // Full domain selections cost up to 28 units per row against a 10,000-unit budget.
  const readDomains = <Domain>(
    request: GraphqlRequest,
    document: string,
    names: readonly string[],
    signal?: AbortSignal,
  ) =>
    ResultAsync.combine(
      toBatches(names, 300).map((batch) =>
        request<{ domains: readonly Domain[] }>(
          document,
          { names: batch, first: batch.length },
          signal,
        ).map(({ domains }) => domains),
      ),
    ).map((batches) => batches.flat())

  const readV2Domains = (names: readonly string[], signal?: AbortSignal) =>
    readDomains<V2Domain>(zigens, V2.DOMAINS_BY_NAMES, names, signal).map(
      (domains) => domains.filter((domain) => domain.protocol === 'v2'),
    )

  const readV1Domains = (names: readonly string[], signal?: AbortSignal) =>
    readDomains<V1Domain>(zigensV1, V1.DOMAINS_BY_NAMES, names, signal)

  /** ENSv2 rows of these names, reservations of ENSv1 names included, by name. */
  const readReservations = (names: readonly string[], signal?: AbortSignal) =>
    readV2Domains(names, signal).map(
      (domains) =>
        new Map(domains.map((domain) => [domain.name ?? '', domain])),
    )

  return { readV1Domains, readV2Domains, readReservations }
}

export type DomainReaders = ReturnType<typeof domainReaders>
