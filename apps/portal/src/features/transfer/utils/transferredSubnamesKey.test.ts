import { QueryClient } from '@tanstack/react-query'
import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import { getSubnamePagesQueryOptions } from '@/features/profile/hooks/useSubnames'
import type { TransferSubject } from '../types'
import { getTransferredSubnamesKey } from './transferredSubnamesKey'

const SHARED_REGISTRY: Address = '0xb56eeea0afcebfea3e740ce71830381382a4f032'

const LISTS = {
  'anchovy.eth': getSubnamePagesQueryOptions({
    name: 'anchovy.eth',
    protocolVersion: 'ENSv2',
  }).queryKey,
  'salmon.eth': getSubnamePagesQueryOptions({
    name: 'salmon.eth',
    protocolVersion: 'ENSv2',
    sharedRegistryAddress: SHARED_REGISTRY,
  }).queryKey,
  'foo.eth': getSubnamePagesQueryOptions({
    name: 'foo.eth',
    protocolVersion: 'ENSv1',
  }).queryKey,
}

const refreshedAfterTransfer = async (
  name: string,
  kind: TransferSubject['kind'],
) => {
  const queryClient = new QueryClient()
  for (const key of Object.values(LISTS))
    queryClient.setQueryData(key, { pages: [], pageParams: [] })

  const key = getTransferredSubnamesKey(name, kind)
  if (key) await queryClient.invalidateQueries({ queryKey: key })

  return Object.entries(LISTS)
    .filter(([, list]) => queryClient.getQueryState(list)?.isInvalidated)
    .map(([parent]) => parent)
}

describe('getTransferredSubnamesKey', () => {
  it.each<[string, string, TransferSubject['kind'], readonly string[]]>([
    [
      'every list a shared ENSv2 registry shows the name in',
      'delicious.anchovy.eth',
      'v2',
      ['anchovy.eth', 'salmon.eth', 'foo.eth'],
    ],
    [
      'only its parent’s list for ENSv1',
      'sub.foo.eth',
      'v1-registry',
      ['foo.eth'],
    ],
    ['no list for a 2LD, whose parent is eth', 'anchovy.eth', 'v2', []],
  ])('refreshes %s', async (_, name, kind, expected) => {
    expect(await refreshedAfterTransfer(name, kind)).toEqual(expected)
  })
})
