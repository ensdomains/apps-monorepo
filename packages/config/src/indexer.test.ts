import { describe, expect, it } from 'vitest'
import { indexerOrigins, resolveIndexer } from './indexer'

const BIGNAME = 'http://127.0.0.1:4010'

describe('resolveIndexer', () => {
  it('keeps the network default and its bigname endpoint when nothing is picked', () => {
    expect(resolveIndexer({ network: 'sepolia', bignameApi: BIGNAME })).toEqual(
      { backend: 'bigname', bignameApi: BIGNAME },
    )
  })

  it('keeps the Sepolia ENSv1 default when only ENSv2 is overridden', () => {
    expect(
      resolveIndexer({
        network: 'sepolia',
        backend: 'zigens',
        bignameApi: BIGNAME,
        overrides: {
          zigensGraphql: 'http://127.0.0.1:4350',
          zigensV1Graphql: '',
        },
      }),
    ).toEqual({
      backend: 'zigens',
      zigensGraphql: 'http://127.0.0.1:4350',
      zigensV1Graphql: 'https://v1-sepolia-graphql.ens.dev',
    })
  })

  it.each([
    {
      case: 'an unknown backend',
      backend: 'thegraph',
      error: /Unknown indexer "thegraph"/,
    },
    {
      case: 'Goldsky, which has no Sepolia deployment',
      backend: 'goldsky',
      error: /no goldskyApi for the goldsky indexer/,
    },
  ])('rejects $case', ({ backend, error }) => {
    expect(() =>
      resolveIndexer({ network: 'sepolia', backend, bignameApi: BIGNAME }),
    ).toThrow(error)
  })

  it.each([
    [
      'mainnet',
      'https://mainnet-graphql.ens.dev',
      'https://graphql-mainnet-v1.ens.dev',
    ],
    [
      'sepolia',
      'https://sepolia-graphql.ens.dev',
      'https://v1-sepolia-graphql.ens.dev',
    ],
  ] as const)(
    'allows both %s zigens deployments in the app CSP',
    (network, v2, v1) => {
      const selection = resolveIndexer({
        network,
        backend: 'zigens',
        bignameApi: BIGNAME,
      })
      expect(indexerOrigins(selection, BIGNAME)).toEqual([BIGNAME, v2, v1])
    },
  )

  it('serves Goldsky on mainnet', () => {
    expect(
      resolveIndexer({
        network: 'mainnet',
        backend: 'goldsky',
        bignameApi: BIGNAME,
      }),
    ).toEqual({ backend: 'goldsky', goldskyApi: 'https://ens-api.goldsky.com' })
  })
})

describe('indexerOrigins', () => {
  it('allows the zigens and zigens v1 origins, and bigname for the ENSv1 migration reads', () => {
    expect(
      indexerOrigins(
        {
          backend: 'zigens',
          zigensGraphql: 'https://sepolia-graphql.ens.dev/',
          zigensV1Graphql: 'https://v1.zigens.example/',
        },
        'https://sepolia.api.bigname.sh',
      ),
    ).toEqual([
      'https://sepolia.api.bigname.sh',
      'https://sepolia-graphql.ens.dev',
      'https://v1.zigens.example',
    ])
  })

  it('lists bigname once when it is also the indexer', () => {
    expect(
      indexerOrigins({ backend: 'bigname', bignameApi: BIGNAME }, BIGNAME),
    ).toEqual([BIGNAME])
  })
})
