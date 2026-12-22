import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { authorizeOrFail, canApprove, walletRequestAllowed } from './wallet-guards.mjs'

const controller = join(import.meta.dirname, '../../verify-chain/scripts/verify-chain')

export const localEndpoints = (options, chain) => {
  const port = 26550 + 5 * Number(options.slot)
  const url = (offset) => `http://127.0.0.1:${port + offset}`
  if (
    /^[0-9]$/.test(options.slot) === false ||
    options['base-url'] !== url(0) ||
    chain.id !== options.instance ||
    chain.status !== 'ready' ||
    chain.chainId !== 11155111 ||
    chain.anvilPort !== port + 1 ||
    chain.apiPort !== port + 2
  ) throw new Error('Manager and the ready local chain must share the same slot and instance')
  return { app: url(0), rpc: url(1), indexer: url(2) }
}

export const checkStack = (options) => {
  if (options.chain === undefined) {
    if (options.wallet) throw new Error('--wallet requires launch --stack')
    return null
  }
  const check = spawnSync(controller, ['status', options.chain], { stdio: 'ignore', timeout: 45_000 })
  if (check.status !== 0) throw new Error('Private chain unavailable. Check this instance with doctor.')
  try {
    const manifest = JSON.parse(readFileSync(join(options.chain, 'chain.json'), 'utf8'))
    return localEndpoints(options, manifest)
  } catch {
    throw new Error('Private chain manifest unavailable or inconsistent. Check this instance with doctor.')
  }
}

export async function restrictBrowser(context, endpoints) {
  const allowed = new Set(Object.values(endpoints))
  await context.route((url) => allowed.has(url.origin) === false, (route) => route.abort('blockedbyclient'))
  const hmr = endpoints.app.replace('http:', 'ws:')
  await context.routeWebSocket((url) => url.origin !== hmr, (socket) => socket.close())
}

// Load the Manager fixture with Node's TypeScript loader, without loading e2e/.env.
async function fixtures() {
  const root = new URL('../../../../e2e/', import.meta.url)
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(root.href) && specifier.startsWith('.') && specifier.endsWith('.js')) {
        if (specifier.endsWith('/load-e2e-env.js')) return { url: 'data:text/javascript,export{}', shortCircuit: true }
        return next(specifier.replace(/\.js$/, '.ts'), context)
      }
      return next(specifier, context)
    },
  })
  try {
    const { createAccounts } = await import(new URL('fixtures/playwright.manager.fixture.ts', root))
    const auth = await import(new URL('helpers/manager-auth.ts', root))
    return { users: createAccounts(), auth }
  } finally {
    hooks.deregister()
  }
}

// Expose only EIP-1193 requests from the Manager's main frame, never backend controls.
function walletPage(page, app) {
  return {
    evaluate: page.evaluate.bind(page),
    addInitScript: page.addInitScript.bind(page),
    exposeFunction: (name, request) => page.exposeBinding(name, ({ frame }, method, payload) => {
      if (walletRequestAllowed(frame === page.mainFrame(), new URL(frame.url()).origin, app, method, payload) === false) {
        throw new Error('Wallet requests must come from this Manager page')
      }
      return request(method, payload)
    }),
  }
}

export async function injectWallet({ page, expect, options, endpoints, requireFromE2e, log }) {
  const { injectHeadlessWeb3Provider, Web3RequestKind } = requireFromE2e('@ensdomains/headless-web3-provider')
  const { sepolia } = requireFromE2e('viem/chains')
  const { users, auth } = await fixtures()
  const privateKeys = users.getAllPrivateKeys().slice(0, 2)
  const accounts = [users.getAddress('user'), users.getAddress('user2')]
  const wallet = await injectHeadlessWeb3Provider({
    page: walletPage(page, endpoints.app),
    privateKeys,
    chains: [{ ...sepolia, rpcUrls: { default: { http: [endpoints.rpc] } } }],
    permitted: [],
  })
  const kind = Web3RequestKind.SendTransaction
  const pendingTransaction = () => wallet.getPendingRequestCount(kind) > 0
  return {
    accounts,
    pendingTransaction,
    async connectWallet() {
      if (await page.getByText('Headless Web3 Provider').isVisible()) {
        await auth.authorizeHeadlessConnection(page, wallet)
      } else {
        await auth.connectWithHeadlessWallet(page, wallet)
      }
      await auth.dismissBackendAuthModal(page, { timeout: 2500 })
      log('Connected Manager test wallet')
    },
    async switchAccount(index) {
      if (index !== 0 && index !== 1) throw new Error('Choose test account 0 or 1')
      if (page.url() === 'about:blank' || wallet.isConnected()) throw new Error('Switch after navigation and before connecting')
      await wallet.changeAccounts([privateKeys[index], privateKeys[1 - index]])
      log(`Selected test account ${index}`)
    },
    async approve() {
      await expect.poll(pendingTransaction, { timeout: 60_000 }).toBe(true)
      await expect(() => checkStack(options)).toPass({ timeout: 15_000 })
      if (canApprove(wallet.isConnected(), new URL(page.url()).origin, endpoints.app, wallet.getPendingRequestCount(kind)) === false) {
        throw new Error('Approval requires the connected Manager page and exactly one pending transaction')
      }
      await authorizeOrFail(wallet, kind)
      log('Approved a transaction on the private chain')
    },
  }
}
