import { ResultAsync } from 'neverthrow'
import { createBignameIndexer } from '../bigname/indexer'
import type { IndexerClient } from '../reads/client.types'
import { createGraphqlTransport, type GraphqlRequest } from '../shared/graphql'
import { addressReads } from './addressReads'
import { domainReaders, type ReadContext } from './domains'
import { historyReads } from './historyReads'
import { nameReads } from './nameReads'
import * as V2 from './queries'
import { registryReads } from './registryReads'

type Metadata = {
  _meta: { block: { number: number }; hasIndexingErrors: boolean }
}

export type ZigensIndexerOptions = Readonly<{
  /** Same-network source for cross-chain resolution. */
  bignameApi?: string | null
  /** Blocks with grants or revokes indexed by grantee, including former holders. */
  readRoleBlocks?: ReadContext['readRoleBlocks']
  /** zigens GraphQL, read for ENSv2. */
  zigensGraphql: string
  /** zigens GraphQL, read for ENSv1. */
  zigensV1Graphql: string
  chainId: number
  /** The chain's NameWrapper, which tells a wrapped ENSv1 name from a stale wrapper token. */
  nameWrapper: string
  fetch?: typeof fetch
  timeoutMs?: number
  /** The clock registration status is decided against. */
  now?: () => Date
}>

/** `IndexerClient` over both zigens deployments; a merged read fails if either source fails. */
export const createZigensIndexer = ({
  bignameApi,
  readRoleBlocks,
  zigensGraphql,
  zigensV1Graphql,
  chainId,
  nameWrapper,
  fetch,
  timeoutMs,
  now = () => new Date(),
}: ZigensIndexerOptions): IndexerClient => {
  const bigname = bignameApi
    ? createBignameIndexer({ baseUrl: bignameApi, chainId, fetch, timeoutMs })
    : undefined
  const zigens: GraphqlRequest = createGraphqlTransport({
    url: zigensGraphql,
    fetch,
    timeoutMs,
  })
  const zigensV1: GraphqlRequest = createGraphqlTransport({
    url: zigensV1Graphql,
    fetch,
    timeoutMs,
  })
  const context = {
    zigens,
    zigensV1,
    nameWrapper,
    chainId,
    now,
    bigname,
    readRoleBlocks,
  }
  const domains = domainReaders(context)
  const addresses = addressReads(context, domains)
  return {
    ...nameReads(context, domains),
    ...addresses,
    ...historyReads(context, domains, addresses.getNamesForAddress),
    ...registryReads(context),
    getSyncStatus: (_, options) =>
      ResultAsync.combine([
        zigens<Metadata>(V2.META, {}, options?.signal),
        zigensV1<Metadata>(V2.META, {}, options?.signal),
      ]).map(([v2, v1]) => ({
        // Synced means both sources are past the block.
        indexedBlock:
          v2._meta.hasIndexingErrors || v1._meta.hasIndexingErrors
            ? null
            : Math.min(v2._meta.block.number, v1._meta.block.number),
      })),
  }
}
