import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Import the provider only for a wallet drive. Playwright fixtures own E2E setup.
export async function injectForkWallet(page, rpcUrl, count, report) {
  const { forkWallet } = await import('../../e2e/verification/wallet.ts')
  const {
    inject,
    Web3RequestKind,
    chain,
    privateKeys,
    addresses: accounts,
  } = forkWallet(rpcUrl, count)
  const wallet = await inject({
    page,
    privateKeys,
    chains: [chain],
    permitted: [],
  })
  report.wallet = { accounts, chainId: chain.id, approvals: 0 }
  return {
    wallet,
    accounts,
    Web3RequestKind,
    async selectAccount(index) {
      if (!Number.isInteger(index) || index < 0 || index >= accounts.length)
        throw new Error(`Choose test account 0 through ${accounts.length - 1}`)
      await wallet.changeAccounts([
        privateKeys[index],
        ...privateKeys.filter((_, i) => i !== index),
      ])
    },
  }
}

export async function explorerHelpers({ page, expect, options, dir, report }) {
  if (!options.chain && options.wallet)
    throw Error('--wallet requires a private fork')
  // The CLI checked fork health before launching the browser. Recheck it before each transaction.
  const explorer = options.chain ? await import('./explorer.ts') : null
  const stack = explorer
    ? await explorer.explorerStack(options.instance, 'manifest')
    : null
  report.stack = stack
  report.wallet = null
  const walletKit = options.wallet
    ? await injectForkWallet(page, stack.rpcUrl, 4, report)
    : null
  const wallet = walletKit?.wallet ?? null
  const walletFile = join(dir, 'wallet.jsonl')
  if (wallet) writeFileSync(walletFile, '')
  const kinds = walletKit?.Web3RequestKind ?? null
  // approve(kind, timeoutMs): authorize the next wallet request of that kind, as a user confirming it.
  const approve = async (kind = kinds?.SendTransaction, timeoutMs = 60_000) => {
    if (!wallet) throw new Error('approve() needs --wallet on a stack run')
    if (kind === kinds.SendTransaction) {
      if (new URL(page.url()).origin !== options['base-url'])
        throw Error('Unexpected wallet origin')
      await expect
        .poll(() => wallet.getPendingRequestCount(kind), { timeout: timeoutMs })
        .toBe(1)
      const current = await explorer.explorerStack(options.instance)
      if (current.rpcUrl !== stack.rpcUrl) throw Error('Fork changed')
    }
    let timer
    const outcome = await Promise.race([
      wallet.authorize(kind).then(() => 'approved'),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve('timeout'), timeoutMs)
      }),
    ])
    clearTimeout(timer)
    const entry = { time: new Date().toISOString(), kind, outcome }
    appendFileSync(walletFile, `${JSON.stringify(entry)}\n`)
    if (outcome !== 'approved')
      throw new Error(
        `no ${kind} request reached the wallet and was sent within ${timeoutMs / 1000} s`,
      )
    report.wallet.approvals++
  }
  // switchAccount(index): makes account `index` the wallet's first account; call it after the first page load, before connectWallet().
  const switchAccount = async (index) => {
    if (!wallet)
      throw new Error('switchAccount() needs --wallet on a stack run')
    if (page.url() === 'about:blank')
      throw new Error(
        'switchAccount() needs a loaded page: call it after the first page.goto(), before connectWallet()',
      )
    await walletKit.selectAccount(index)
  }
  const connectWallet = async () => {
    if (!wallet)
      throw new Error('connectWallet() needs --wallet on a stack run')
    const { connectWithHeadlessWallet } = await import(
      '../../e2e/helpers/portal-auth.ts'
    )
    // Keep connection approvals in the same evidence log as transaction approvals.
    await connectWithHeadlessWallet(page, {
      getPendingRequestCount: (kind) => wallet.getPendingRequestCount(kind),
      authorize: (kind) => approve(kind, 15_000),
    })
  }

  return {
    stack,
    wallet,
    accounts: walletKit?.accounts ?? [],
    approve,
    connectWallet,
    switchAccount,
    Web3RequestKind: kinds,
  }
}
