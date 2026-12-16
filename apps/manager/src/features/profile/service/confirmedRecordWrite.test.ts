import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { holdConfirmedRecordWrite } from './confirmedRecordWrite'
import {
  type ProfileRecordsResult,
  profileRecordsQuery,
} from './profileRecords'

const RESOLVER = '0x2222222222222222222222222222222222222222'
const EARLIER = '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359'
const WRITTEN = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'

describe('holdConfirmedRecordWrite', () => {
  it('shows and holds the address written now over one an earlier save still held', async () => {
    const queryClient = new QueryClient()
    const { queryKey } = profileRecordsQuery('alice.eth')
    const cached: ProfileRecordsResult = {
      texts: [{ key: 'description', value: 'bio' }],
      coins: [{ coinType: 60, value: EARLIER }],
      resolverAddress: RESOLVER,
      pending: {
        texts: [],
        coins: [{ coinType: 60, value: EARLIER }],
        until: Date.now() + 60_000,
        resolverAddress: RESOLVER,
      },
    }
    queryClient.setQueryData(queryKey, cached)

    await holdConfirmedRecordWrite({
      queryClient,
      name: 'alice.eth',
      before: { texts: [], coins: [{ coinType: 60, value: EARLIER }] },
      after: { texts: [], coins: [{ coinType: 60, value: WRITTEN }] },
      resolverAddress: RESOLVER,
    })

    const after = queryClient.getQueryData(queryKey)
    expect(after?.texts).toEqual(cached.texts)
    expect(after?.coins).toEqual([{ coinType: 60, value: WRITTEN }])
    expect(after?.pending?.coins).toEqual([{ coinType: 60, value: WRITTEN }])
  })

  const records = (
    texts: Readonly<Record<string, string>>,
    coins: Readonly<Record<number, string>> = {},
    contentHash?: string,
  ) => ({
    texts: Object.entries(texts).map(([key, value]) => ({ key, value })),
    coins: Object.entries(coins).map(([coinType, value]) => ({
      coinType: Number(coinType),
      value,
    })),
    contentHash,
  })

  it.each([
    {
      state: 'whitespace clears a text',
      before: records({ description: 'Old bio', url: 'https://a.com' }),
      after: records({ description: '   ', url: 'https://a.com' }),
      texts: { url: 'https://a.com' },
    },
    {
      state: 'a changed text is written trimmed',
      before: records({ description: 'Old bio' }),
      after: records({ description: '  New bio ', 'com.instagram': ' ig ' }),
      texts: { description: 'New bio', 'com.instagram': 'ig' },
    },
    {
      state: 'a text equal after trimming keeps the chain value',
      before: records({ description: 'Bio ' }),
      after: records({ description: 'Bio' }),
      texts: { description: 'Bio ' },
    },
  ])('with no cached read, $state', async ({ before, after, texts }) => {
    const queryClient = new QueryClient()
    const { queryKey } = profileRecordsQuery('alice.eth')
    await holdConfirmedRecordWrite({
      queryClient,
      name: 'alice.eth',
      before,
      after,
      resolverAddress: RESOLVER,
      snapshot: { ...before, resolverAddress: RESOLVER },
    })
    expect(queryClient.getQueryData(queryKey)?.texts).toEqual(
      Object.entries(texts).map(([key, value]) => ({ key, value })),
    )
  })

  it('with no cached read, drops a cleared coin and content hash', async () => {
    const queryClient = new QueryClient()
    const { queryKey } = profileRecordsQuery('alice.eth')
    const before = records({}, { 60: '0x1', 0: 'bc1q' }, 'ipfs://a')
    await holdConfirmedRecordWrite({
      queryClient,
      name: 'alice.eth',
      before,
      after: records({}, { 60: '0x1', 0: ' ' }, ' '),
      resolverAddress: RESOLVER,
      snapshot: { ...before, resolverAddress: RESOLVER },
    })
    const result = queryClient.getQueryData(queryKey)
    expect(result?.coins.map(({ coinType }) => coinType)).toEqual([60])
    expect(result).not.toHaveProperty('contentHash', 'ipfs://a')
  })
})
