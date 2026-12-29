import { seedFork } from '../../../../e2e/infra/runtime/seed.ts'

const [port, block, ...wallet] = process.argv.slice(2)
const controller = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => controller.abort())
}

try {
  const { accounts, usdcBalance } = await seedFork(
    { anvilPort: Number(port), forkBlock: Number(block), chainId: 11155111 },
    wallet,
    controller.signal,
  )
  for (const address of accounts) console.log(`Code cleared, balance 10000 ETH: ${address}`)
  console.log(`Minted 10000 USDC and 10000 DAI to ${accounts[0]}`)
  console.log(`USDC balance of ${accounts[0]}: ${usdcBalance}`)
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Failed to prepare the Sepolia fork.')
  process.exitCode = 1
}
