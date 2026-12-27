import {
  createBignameIndexer,
  createGoldskyIndexer,
  createZigensIndexer,
  type IndexerClient,
} from '@ens-apps/indexer'
import { match } from 'ts-pattern'
import { getChainContractAddress } from 'viem'
import { chain, envConfig, indexerSelection } from '@/config'

/** The indexer this build reads, picked in `@/config` (`VITE_INDEXER`). */
export const indexer: IndexerClient = match(indexerSelection)
  .with({ backend: 'bigname' }, ({ bignameApi }) =>
    createBignameIndexer({ baseUrl: bignameApi, chainId: chain.id }),
  )
  .with({ backend: 'goldsky' }, ({ goldskyApi }) =>
    createGoldskyIndexer({ baseUrl: goldskyApi, chainId: chain.id }),
  )
  .with({ backend: 'zigens' }, ({ zigensGraphql, zigensV1Graphql }) =>
    createZigensIndexer({
      bignameApi: envConfig.endpoints.bignameApi,
      zigensGraphql,
      zigensV1Graphql,
      chainId: chain.id,
      nameWrapper: getChainContractAddress({
        chain,
        contract: 'ensNameWrapper',
      }),
    }),
  )
  .exhaustive()
