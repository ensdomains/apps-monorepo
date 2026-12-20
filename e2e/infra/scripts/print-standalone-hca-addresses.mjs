#!/usr/bin/env node
/**
 * Print the addresses the manager registers against, from the ensjs Sepolia
 * chain config: the same source as `@ens-apps/smart-account`'s manifest
 * (`DESTINATION_CONTRACTS[11155111]`), so the two cannot drift.
 *
 * Output (shell-eval friendly):
 *   SH_USDC=0x...
 *   SH_ETH_REGISTRAR=0x...
 *   SH_ETH_REGISTRY=0x...
 *
 * Usage:
 *   eval "$(node e2e/infra/scripts/print-standalone-hca-addresses.mjs)"
 */
import { ensL1Contracts, supportedL1Chains } from '@ensdomains/ensjs/chain'

const sepolia = ensL1Contracts[supportedL1Chains.sepolia]

const usdc = sepolia?.usdc?.address
const ethRegistrar = sepolia?.ensEthRegistrar?.address
const ethRegistry = sepolia?.ensRegistry?.address

if (!usdc || !ethRegistrar || !ethRegistry) {
  console.error(
    'Failed to resolve USDC/ETHRegistrar/ETHRegistry from @ensdomains/ensjs/chain (sepolia)',
  )
  process.exit(1)
}

process.stdout.write(
  `SH_USDC=${usdc}\nSH_ETH_REGISTRAR=${ethRegistrar}\nSH_ETH_REGISTRY=${ethRegistry}\n`,
)
