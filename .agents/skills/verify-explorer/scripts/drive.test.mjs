import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'
import { isThirdParty } from '../../../verify/network.ts'

it('blocks Explorer support and analytics requests without blocking Sepolia traffic', () => {
  for (const host of [
    'widget.intercom.io',
    'js.intercomcdn.com',
    'edge.ens.domains',
    'pulse.walletconnect.org',
    'posthog.com',
  ]) {
    assert.equal(isThirdParty(new URL(`https://${host}/`)), true)
  }
  for (const host of [
    'localhost',
    'rpc.sepolia.org',
    'notposthog.com',
    'intercom.io.example.org',
  ]) {
    assert.equal(isThirdParty(new URL(`https://${host}/`)), false)
  }
})

function fixture(context, noApp) {
  const home = mkdtempSync(join(tmpdir(), 'explorer-drive-'))
  const id = '20260101T000000Z-stack-26605-10000'
  const runDirectory = join(home, 'runs', id)
  mkdirSync(runDirectory, { recursive: true })
  context.after(() => rmSync(home, { recursive: true }))
  writeFileSync(
    join(runDirectory, 'run.json'),
    JSON.stringify({
      id,
      checkout: join(import.meta.dirname, '../../../..'),
      port: 26605,
      claims: [26605, 26606, 26607],
      launcherPid: 10000,
      mode: 'stack',
      status: 'running',
      url: 'http://localhost:26605',
      noApp,
    }),
  )

  const run = (...args) =>
    spawnSync(process.execPath, args, {
      env: { VERIFY_EXPLORER_HOME: home, PATH: home, HOME: home },
      cwd: import.meta.dirname,
      encoding: 'utf8',
    })
  return { home, id, runDirectory, run }
}

it('explains how to drive a stack launched without the app server', (context) => {
  const { id, run } = fixture(context, true)
  const result = run('../../../verify/cli.ts', 'drive', id, 'snapshot.mjs')
  assert.equal(result.status, 2)
  assert.match(result.stderr, /without --no-app/)
})

function forkFixture(context) {
  const { home, id, runDirectory, run } = fixture(context, false)
  for (const port of [26605, 26606, 26607]) {
    const slot = join(home, 'slots', String(port))
    mkdirSync(slot, { recursive: true })
    writeFileSync(join(slot, 'claim'), runDirectory)
  }
  const manifest = join(runDirectory, 'chain.json')
  const fork = {
    id,
    project: `verify-explorer-${id.toLowerCase()}`,
    anvilPort: 26606,
    apiPort: 26607,
    chainId: 11155111,
    status: 'ready',
    engineId: 'fixture',
  }
  writeFileSync(manifest, JSON.stringify(fork))
  return { home, id, runDirectory, run, manifest, fork }
}

it('opens a viewport without repeating Docker health checks and rejects a changed fork', (context) => {
  const { home, id, runDirectory, run, manifest, fork } = forkFixture(context)
  const setup = () =>
    run(
      '--input-type=module',
      '-e',
      `
    import { explorerHelpers } from '../../../verify/wallet.mjs'
    const options = { instance: process.argv[1], chain: process.argv[2] }
    const { stack } = await explorerHelpers({options, dir: options.chain, report: {}})
    console.log(stack.rpcUrl)
  `,
      id,
      runDirectory,
    )
  const result = setup()
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), 'http://127.0.0.1:26606')
  const status = run('../../../verify/cli.ts', 'status', id)
  assert.equal(status.status, 1)
  assert.match(status.stderr, /Cannot inspect the Docker context/)
  writeFileSync(manifest, JSON.stringify({ ...fork, anvilPort: 26608 }))
  assert.match(setup().stderr, /manifest does not match/)
  writeFileSync(manifest, JSON.stringify({ ...fork, status: 'stopped' }))
  assert.match(setup().stderr, /chain is not ready/)
  writeFileSync(manifest, JSON.stringify(fork))
  writeFileSync(join(home, 'slots/26606/claim'), 'another session')
  assert.match(setup().stderr, /owned, running stack/)
})

it('records connection approvals and refuses transactions from another origin', (context) => {
  const { id, runDirectory, run } = forkFixture(context)
  const result = run(
    '--input-type=module',
    '-e',
    `
    import assert from 'node:assert/strict'
    import { readFileSync } from 'node:fs'
    import { join } from 'node:path'
    import { explorerHelpers } from '../../../verify/wallet.mjs'
    const [instance, dir] = process.argv.slice(1)
    const options = { instance, chain: dir, wallet: true, 'base-url': 'http://localhost:26605' }
    const page = {
      async exposeFunction() {}, async addInitScript() {}, async evaluate() {},
      url: () => 'https://other.invalid',
    }
    const report = {}
    const { wallet, approve, Web3RequestKind } = await explorerHelpers({options, dir, report, page})
    const kind = Web3RequestKind.RequestAccounts
    const request = wallet.request({ method: kind })
    await approve(kind)
    await request
    await assert.rejects(approve(), /Unexpected wallet origin/)
    assert.equal(report.wallet.approvals, 1)
    const entry = JSON.parse(readFileSync(join(dir, 'wallet.jsonl'), 'utf8'))
    assert.equal(entry.kind, kind)
    assert.equal(entry.outcome, 'approved')
    `,
    id,
    runDirectory,
  )
  assert.equal(result.status, 0, result.stderr)
})

it('logs the missing connection request once without counting it as approved', (context) => {
  const { id, runDirectory, run } = forkFixture(context)
  const result = run(
    '--input-type=module',
    '-e',
    `
    import assert from 'node:assert/strict'
    import { mkdirSync, readFileSync } from 'node:fs'
    import { join } from 'node:path'
    import { explorerHelpers } from '../../../verify/wallet.mjs'
    const [instance, chain] = process.argv.slice(1)
    const options = { instance, chain, wallet: true }
    const button = { async waitFor() {}, async click() {} }
    const page = {
      async exposeFunction() {}, async addInitScript() {}, async evaluate() {},
      getByRole: () => button, getByText: () => button,
    }
    await Promise.all(['wallet_requestPermissions', 'eth_requestAccounts'].map(async missing => {
      const dir = join(chain, missing)
      mkdirSync(dir)
      const report = {}
      const { wallet, connectWallet } = await explorerHelpers({options, dir, report, page})
      const permission = missing === 'eth_requestAccounts'
        ? wallet.request({method: 'wallet_requestPermissions', params: [{eth_accounts: {}}]})
        : undefined
      await assert.rejects(connectWallet(), /Timeout|timed out/i)
      await permission
      const rows = readFileSync(join(dir, 'wallet.jsonl'), 'utf8').trim().split('\\n').map(JSON.parse)
      assert.deepEqual(rows.map(({kind, outcome}) => [kind, outcome]), [
        ...(permission ? [['wallet_requestPermissions', 'approved']] : []),
        [missing, 'timeout'],
      ])
      assert.equal(report.wallet.approvals, permission ? 1 : 0)
    }))
    `,
    id,
    runDirectory,
  )
  assert.equal(result.status, 0, result.stderr)
})

it('keeps the provider and E2E setup out of walletless viewport setup', async () => {
  const { registerHooks } = await import('node:module')
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (
        /headless-web3-provider|\/e2e\/(verification|helpers|fixtures|projects)\//.test(
          specifier,
        )
      )
        throw Error(`Unexpected E2E import: ${specifier}`)
      return next(specifier, context)
    },
  })
  try {
    const { explorerHelpers } = await import('../../../verify/wallet.mjs')
    const helpers = await explorerHelpers({ options: {}, report: {}, dir: '.' })
    assert.equal(helpers.wallet, null)
    assert.deepEqual(helpers.accounts, [])
    await assert.rejects(helpers.connectWallet(), /needs --wallet/)
    await assert.rejects(
      explorerHelpers({ options: { wallet: true } }),
      /requires a private fork/,
    )
  } finally {
    hooks.deregister()
  }
})

for (const count of [2, 4]) {
  it(`selects a fork account before connecting with ${count} test accounts`, async () => {
    const { injectForkWallet } = await import('../../../verify/wallet.mjs')
    const page = {
      async exposeFunction() {},
      async addInitScript() {},
      async evaluate() {},
    }
    const report = {}
    const { wallet, accounts, selectAccount, Web3RequestKind } =
      await injectForkWallet(page, 'http://127.0.0.1:1', count, report)
    assert.equal(accounts.length, count)
    assert.deepEqual(report.wallet, {
      accounts,
      chainId: 11155111,
      approvals: 0,
    })
    await assert.rejects(selectAccount(count), /Choose test account/)
    await selectAccount(count - 1)
    const kind = Web3RequestKind.RequestAccounts
    const request = wallet.request({ method: kind })
    await wallet.authorize(kind)
    assert.deepEqual(await request, [accounts.at(-1), ...accounts.slice(0, -1)])
  })
}
