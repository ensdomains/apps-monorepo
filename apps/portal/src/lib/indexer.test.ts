import { afterEach, expect, it, vi } from 'vitest'

vi.mock('./roleBlocks', () => ({ readRoleBlocks: vi.fn() }))

const api = 'https://indexer.example'
const address = '0x1111111111111111111111111111111111111111'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  vi.doUnmock('@/config')
})

it.each(['bigname', 'goldsky', 'zigens'])(
  'revalidates %s reads after writes',
  async (backend) => {
    vi.doMock('@/config', () => ({
      chain: { id: 1, contracts: { ensNameWrapper: { address } } },
      envConfig: { endpoints: { bignameApi: api } },
      indexerSelection: {
        backend,
        bignameApi: api,
        goldskyApi: api,
        zigensGraphql: api,
        zigensV1Graphql: api,
      },
    }))
    const request = vi.fn<typeof fetch>(
      async () => new Response('{}', { status: 503 }),
    )
    vi.stubGlobal('fetch', request)
    const { indexer } = await import('./indexer')
    await indexer.getNameDetail({ name: 'alice.eth' })
    expect(request).toHaveBeenCalled()
    for (const [, init] of request.mock.calls) {
      expect(init).toMatchObject({
        cache: 'no-cache',
        signal: expect.anything(),
      })
    }
  },
)

it('uses all-EVM resolution on a Zigens build', async () => {
  vi.doMock('@/config', () => ({
    chain: { id: 1, contracts: { ensNameWrapper: { address } } },
    envConfig: { endpoints: { bignameApi: api } },
    indexerSelection: {
      backend: 'zigens',
      zigensGraphql: 'https://v2.example',
      zigensV1Graphql: 'https://v1.example',
    },
  }))
  const request = vi.fn<typeof fetch>(async (url) => {
    const resumed = String(url).includes('cursor=older')
    return Response.json({
      data: [
        {
          name: resumed ? 'second.eth' : 'first.eth',
          authority: 'ens_v2',
          relations: ['resolves_to'],
          resolutions: [{ coin_type: 2147492101 }],
        },
      ],
      page: { next_cursor: resumed ? null : 'older', has_more: !resumed },
      meta: { as_of: {} },
    })
  })
  vi.stubGlobal('fetch', request)
  const { indexer } = await import('./indexer')
  const query = { address, resolvesTo: true, coinType: 'evm' } as const
  const first = (await indexer.getNamesForAddress(query))._unsafeUnwrap()
  expect(first).toMatchObject({
    items: [{ name: 'first.eth', resolvedCoinTypes: [2147492101] }],
    nextCursor: 'older',
  })
  expect(
    await indexer.getNamesForAddress({
      ...query,
      cursor: first.nextCursor ?? undefined,
    }),
  ).toMatchObject({
    value: { items: [{ name: 'second.eth' }], nextCursor: null },
  })
  const urls = request.mock.calls.map(([url]) => String(url))
  expect(urls[0]).toContain('coin_type=evm')
})
