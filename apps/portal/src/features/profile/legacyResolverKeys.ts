import { fromThrowable } from 'neverthrow'
import {
  type Address,
  type Client,
  decodeAbiParameters,
  type Hex,
  namehash,
  parseAbiItem,
} from 'viem'
import { getBlockNumber, getCode, getLogs } from 'viem/actions'
import { readV2LogWindows } from '@/lib/v2Logs'

const TEXT_CHANGED = parseAbiItem(
  'event TextChanged(bytes32 indexed node, string indexed indexedKey, string key, string value)',
)
const OLD_TEXT_CHANGED = parseAbiItem(
  'event TextChanged(bytes32 indexed node, string indexed indexedKey, string key)',
)
const ADDRESS_CHANGED = parseAbiItem(
  'event AddressChanged(bytes32 indexed node, uint256 coinType, bytes newAddress)',
)
const DEPLOYMENT_PRECISION_BLOCKS = 40_000n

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

// Bound the scan by the resolver's code history, not the unrelated V2 registry deployment.
const resolverFloor = async (
  client: Client,
  address: Address,
  signal?: AbortSignal,
) => {
  let high = await getBlockNumber(client)
  let low = 0n
  while (high - low > DEPLOYMENT_PRECISION_BLOCKS) {
    signal?.throwIfAborted()
    const blockNumber = (low + high) / 2n
    const code = await getCode(client, { address, blockNumber }).catch(
      () => null,
    )
    if (code === null) break
    if (code === undefined || code === '0x') low = blockNumber
    else high = blockNumber
  }
  return low
}

export async function* legacyResolverKeys(
  client: Client,
  name: string,
  address: Address,
  signal?: AbortSignal,
) {
  const firstBlock = await resolverFloor(client, address, signal)
  const args = { node: namehash(name) }
  yield* readV2LogWindows(
    client,
    signal,
    async (range) => {
      const filter = { ...range, address, args, strict: true } as const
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
    },
    firstBlock,
  )
}
