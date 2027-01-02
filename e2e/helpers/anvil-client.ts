/**
 * Shared viem clients for the local Anvil Sepolia fork.
 *
 * Provides publicClient (read), testClient (anvil manipulation),
 * and walletClient (write) all pointing at the same RPC endpoint.
 */

import { ensL1Contracts, supportedL1Chains } from '@ensdomains/ensjs/chain'
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
} from 'viem'
import { sepolia } from 'viem/chains'

const ANVIL_RPC_URL = process.env.ANVIL_RPC_URL ?? 'http://127.0.0.1:8545'

/**
 * Override Sepolia to use the local Anvil RPC.
 * Chain ID stays 11155111 so contract addresses match the fork.
 *
 * `contracts` merges viem's own built-ins (e.g. `multicall3`) with ensjs's
 * full V1+V2 contract set. Without the ensjs half, viem's native `sepolia`
 * only knows `ensRegistry`/`ensUniversalResolver` — any V2 action that reads
 * a contract viem itself doesn't know about (e.g. `getOwner`'s V2 path needs
 * `ensUniversalHelper`) throws `ChainDoesNotSupportContract` even though the
 * contract is deployed and reachable on this fork.
 */
export function createAnvilClients(
  url: string,
  // Cold fork reads during gas estimation can exceed the default HTTP timeout.
  transport = http(url, { timeout: 60_000 }),
) {
  const localSepolia = {
    ...sepolia,
    contracts: {
      ...sepolia.contracts,
      ...ensL1Contracts[supportedL1Chains.sepolia],
    },
    rpcUrls: {
      default: { http: [url] },
    },
  } as const

  const publicClient = createPublicClient({
    chain: localSepolia,
    transport,
  })

  const testClient = createTestClient({
    chain: localSepolia,
    transport,
    mode: 'anvil',
  })

  const walletClient = createWalletClient({
    chain: localSepolia,
    transport,
  })

  return { publicClient, testClient, walletClient }
}

export const { publicClient, testClient, walletClient } =
  createAnvilClients(ANVIL_RPC_URL)
