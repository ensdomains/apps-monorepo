import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { explorerStack } from '../../../verify/explorer.ts'

export async function explorerHelpers({ page, expect, options, dir, report }) {
  if (!options.chain && options.wallet)
    throw Error('--wallet requires a private fork')
  // The CLI checked fork health before launching the browser. Recheck it before each transaction.
  const stack = options.chain
    ? await explorerStack(options.instance, 'manifest')
    : null
  const walletKit = options.wallet
    ? (await import('../../../../e2e/verification/wallet.ts')).forkWallet(
        stack.rpcUrl,
        4,
      )
    : null
  report.stack = stack
  report.wallet = walletKit
    ? { accounts: walletKit.addresses, chainId: stack.chainId, approvals: 0 }
    : null
  const appendJsonl = (file, entry) =>
    appendFileSync(file, `${JSON.stringify(entry)}\n`)
  // The wallet goes in before the first navigation; the script connects it through the app.
  const wallet = walletKit
    ? await walletKit.inject({
        page,
        privateKeys: walletKit.privateKeys,
        chains: [walletKit.chain],
      })
    : null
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
      const current = await explorerStack(options.instance)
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
    appendJsonl(walletFile, {
      time: new Date().toISOString(),
      kind,
      outcome,
    })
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
    const keys = walletKit.privateKeys
    await wallet.changeAccounts([
      keys[index],
      ...keys.filter((_, i) => i !== index),
    ])
  }
  // connectWallet(): the app's connect button, the wallet named "Headless Web3 Provider", then
  // the two requests the wallet is asked to confirm (as helpers/portal-auth.ts does).
  const connectWallet = async () => {
    if (!wallet)
      throw new Error('connectWallet() needs --wallet on a stack run')
    const connect = page.getByRole('button', { name: /^Connect( wallet)?$/ })
    await connect.click()
    await page.getByText('Headless Web3 Provider').click()
    await approve(kinds.RequestPermissions, 15_000)
    await approve(kinds.RequestAccounts, 15_000)
    await expect(connect).not.toBeVisible({ timeout: 15_000 })
  }

  return {
    stack,
    wallet,
    accounts: walletKit?.addresses ?? [],
    approve,
    connectWallet,
    switchAccount,
    Web3RequestKind: kinds,
  }
}
