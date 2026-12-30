import { fromThrowable } from 'neverthrow'
import {
  type Address,
  type Client,
  decodeAbiParameters,
  type Hex,
  namehash,
  parseAbiItem,
} from 'viem'
import { getLogs } from 'viem/actions'

const TEXT_CHANGED = parseAbiItem(
  'event TextChanged(bytes32 indexed node, string indexed indexedKey, string key, string value)',
)
const OLD_TEXT_CHANGED = parseAbiItem(
  'event TextChanged(bytes32 indexed node, string indexed indexedKey, string key)',
)
const ADDRESS_CHANGED = parseAbiItem(
  'event AddressChanged(bytes32 indexed node, uint256 coinType, bytes newAddress)',
)

const decodeUnindexedKey = fromThrowable(
  (data: Hex) =>
    decodeAbiParameters([{ type: 'string' }, { type: 'string' }], data)[1],
)

// Both three-argument layouts share a signature; two topics means both strings are in data.
const oldTextKey = ({
  topics,
  data,
  args,
}: {
  readonly topics: readonly Hex[]
  readonly data: Hex
  readonly args: { readonly key?: string }
}) => {
  if (topics?.length !== 2) return args.key ?? []
  return decodeUnindexedKey(data).unwrapOr([])
}

export async function legacyResolverKeys(
  client: Client,
  name: string,
  address: Address,
) {
  const args = { node: namehash(name) }
  // Legacy writes predate the V2 registry. Filter by resolver, event and node from genesis.
  const filter = {
    fromBlock: 0n,
    toBlock: 'latest',
    address,
    args,
    strict: true,
  } as const
  const [texts, oldTexts, coins] = await Promise.all([
    getLogs(client, { ...filter, event: TEXT_CHANGED }),
    getLogs(client, { ...filter, event: OLD_TEXT_CHANGED, strict: false }),
    getLogs(client, { ...filter, event: ADDRESS_CHANGED }),
  ])
  return {
    texts: [
      ...texts.map(({ args }) => args.key),
      ...oldTexts.flatMap(oldTextKey),
    ],
    coinTypes: coins.map(({ args }) => args.coinType),
  }
}
