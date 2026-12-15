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
})
