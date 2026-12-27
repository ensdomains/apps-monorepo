import { fromPromise } from 'neverthrow'
import type { Client } from 'viem'
import { getBlockNumber } from 'viem/actions'
import { ROLES_FROM_BLOCK } from './roles/rolesFromBlock'

const INITIAL_LOG_WINDOW_BLOCKS = 2_000n
const MAX_LOG_WINDOW_BLOCKS = 40_000n

type BlockRange = { readonly fromBlock: bigint; readonly toBlock: bigint }

const smallerWindow = (size: bigint) => {
  const half = size / 2n
  return half < INITIAL_LOG_WINDOW_BLOCKS ? INITIAL_LOG_WINDOW_BLOCKS : half
}

// Start with recent writes and stay below the public RPC's 50,000-block limit.
export async function* readV2LogWindows<T>(
  client: Client,
  signal: AbortSignal | undefined,
  read: (range: BlockRange) => Promise<T>,
  firstBlock = ROLES_FROM_BLOCK,
) {
  signal?.throwIfAborted()
  let end = await getBlockNumber(client)
  let size = INITIAL_LOG_WINDOW_BLOCKS
  let limit = MAX_LOG_WINDOW_BLOCKS
  while (end >= firstBlock) {
    signal?.throwIfAborted()
    const start = end - size + 1n
    const fromBlock = start < firstBlock ? firstBlock : start
    const result = await fromPromise(
      read({ fromBlock, toBlock: end }),
      (cause) => cause,
    )
    if (result.isErr()) {
      const length = end - fromBlock + 1n
      if (length <= INITIAL_LOG_WINDOW_BLOCKS) {
        yield result
        return
      }
      // Retry the same end block and remember the smaller limit for older windows.
      limit = smallerWindow(length)
      size = limit
      continue
    }
    yield result
    end = fromBlock - 1n
    size = limit
  }
}
