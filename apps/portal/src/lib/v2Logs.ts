import type { Client } from 'viem'
import { getBlockNumber } from 'viem/actions'
import { ROLES_FROM_BLOCK } from './roles/rolesFromBlock'

// Start with recent writes and stay below the public RPC's 50,000-block limit.
export async function* v2LogRanges(client: Client, signal?: AbortSignal) {
  signal?.throwIfAborted()
  let end = await getBlockNumber(client)
  let size = 2_000n
  while (end >= ROLES_FROM_BLOCK) {
    signal?.throwIfAborted()
    const start = end - size + 1n
    const fromBlock = start < ROLES_FROM_BLOCK ? ROLES_FROM_BLOCK : start
    yield { fromBlock, toBlock: end }
    end = fromBlock - 1n
    size = 40_000n
  }
}
