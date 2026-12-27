import {
  createClient,
  custom,
  encodeAbiParameters,
  keccak256,
  namehash,
  toEventSelector,
  toHex,
} from 'viem'
import { expect, it } from 'vitest'
import { legacyResolverKeys } from './legacyResolverKeys'

it('decodes both three-argument TextChanged layouts in the same window', async () => {
  const address = '0x231b0Ee14048e9dCcD1d247744d114a4EB5E8E63'
  const name = 'alice.eth'
  const topics = [
    toEventSelector('TextChanged(bytes32,string,string)'),
    namehash(name),
  ]
  const client = createClient({
    transport: custom({
      request: async ({
        method,
        params,
      }: {
        method: string
        params: readonly { topics: readonly string[] }[]
      }) => {
        if (method === 'eth_blockNumber') return '0x10'
        if (params[0].topics[0] !== topics[0]) return []
        return [
          {
            address,
            topics: [...topics, keccak256(toHex('later'))],
            data: encodeAbiParameters([{ type: 'string' }], ['later']),
          },
          {
            address,
            topics,
            data: encodeAbiParameters(
              [{ type: 'string' }, { type: 'string' }],
              ['early', 'early'],
            ),
          },
          { address, topics, data: '0x01' },
        ]
      },
    }),
  })
  const keys = []
  for await (const result of legacyResolverKeys(client, name, address)) {
    if (result.isOk()) keys.push(...result.value.texts)
  }
  expect(keys.sort()).toEqual(['early', 'later'])
})
