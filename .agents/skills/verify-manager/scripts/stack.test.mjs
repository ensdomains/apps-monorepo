import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { it } from 'node:test'
import { checkStack, localEndpoints, restrictBrowser } from './stack.mjs'
import { authorizeOrFail, canApprove, walletRequestAllowed } from './wallet-guards.mjs'

const options = { instance: 'manager', slot: '3', 'base-url': 'http://127.0.0.1:26565' }
const manifest = { id: 'manager', status: 'ready', chainId: 11155111, anvilPort: 26566, apiPort: 26567 }

const app = options['base-url']
const raw = { method: 'eth_sendRawTransaction' }
for (const [payload, allowed] of [
  [raw, false],
  [{ method: 'wallet_sendCalls', params: [raw] }, false],
  [{ method: 'eth_sendTransaction', params: [{ nested: raw }] }, false],
  [{ method: 'eth_sendTransaction', params: [{ value: '0x0' }] }, true],
  [{ method: 'eth_requestAccounts' }, true],
]) {
  it(`checks the injected wallet request ${JSON.stringify(payload)}`, () => {
    assert.equal(walletRequestAllowed(true, app, app, 'request', payload), allowed)
  })
}

for (const [connected, origin, count, allowed] of [
  [true, app, 0, false],
  [true, app, 1, true],
  [true, app, 2, false],
  [false, app, 1, false],
  [true, 'http://127.0.0.1:26570', 1, false],
]) {
  it(`checks connection ${connected}, origin ${origin} and pending count ${count} at approval`, () => {
    assert.equal(canApprove(connected, origin, app, count), allowed)
  })
}

it('fails an approval with the reason when the transaction fails', { timeout: 5000 }, async (context) => {
  const print = context.mock.method(console, 'error', () => {})
  const wallet = { authorize: () => new Promise(() => {
    setTimeout(() => console.error('Error submitting transaction', { shortMessage: 'Execution reverted' }), 10)
  }) }
  await assert.rejects(authorizeOrFail(wallet, 'send'), /transaction failed: Execution reverted/)
  await authorizeOrFail({ authorize: async () => {} }, 'send')
  assert.equal(print.mock.callCount(), 1)
  assert.equal(console.error, print)
})

const scratch = (context) => {
  const root = mkdtempSync(join(tmpdir(), 'manager-test-'))
  context.after(() => rmSync(root, { recursive: true }))
  return root
}

it('reports a failed chain check without echoing malformed JSON', async (context) => {
  const chain = scratch(context)
  writeFileSync(join(chain, 'chain.json'), 'invalid manifest contents')
  await assert.rejects(checkStack({ ...options, chain }), { message: /^Private chain unavailable\./ })
})

function stopFixture(context, { owner = {}, meta = {}, pid } = {}) {
  const root = scratch(context)
  const id = 'm3-20260101T000000Z-0000'
  const worktree = resolve(import.meta.dirname, '../../../..')
  const slot = join(root, 'slots/3')
  const instance = join(root, 'instances', id)
  mkdirSync(slot, { recursive: true })
  mkdirSync(instance, { recursive: true })
  const record = { pid: 99999998, instance: id, worktree, ...owner }
  writeFileSync(join(slot, 'owner'), `pid=${record.pid}\ninstance=${record.instance}\nworktree=${record.worktree}\n`)
  writeFileSync(join(instance, 'meta.json'), JSON.stringify({
    id, worktree, slot: 3, port: 26565, pgid: 'pending', stack: true, ...meta,
  }))
  if (pid) writeFileSync(join(instance, 'pid'), String(pid))
  const result = spawnSync(process.execPath,[join(worktree,'.agents/verify/cli.ts'),'stop',id], {
    env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`, VERIFY_MANAGER_STATE_ROOT: root },
    encoding: 'utf8',
    timeout: 4000,
  })
  return { result, slot: existsSync(join(slot, 'owner')), instance: existsSync(instance) }
}

for (const changes of [
  { owner: { instance: 'other' } },
  { owner: { worktree: '/another-worktree' } },
  { meta: { slot: 13 } },
  { meta: { port: 26570 } },
  { meta: { pgid: 99999999 } },
  { pid: 99999999 },
]) {
  it(`refuses to stop a stack with conflicting ownership ${JSON.stringify(changes)}`, (context) => {
    const { result, slot, instance } = stopFixture(context, changes)
    assert.equal(result.status, 2)
    assert.match(result.stderr, /stack ownership/)
    assert.deepEqual({ slot, instance }, { slot: true, instance: true })
  })
}

it('retains a pending fork slot when its manifest disappears', (context) => {
  const { result, slot, instance } = stopFixture(context)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Missing chain manifest/)
  assert.deepEqual({ slot, instance }, { slot: true, instance: true })
})

it('releases an owned reservation without a child or a manifest', (context) => {
  const { result, slot, instance } = stopFixture(context, {
    meta: { pgid: 'reserving' },
  })
  assert.equal(result.status, 0)
  assert.deepEqual({ slot, instance }, { slot: false, instance: false })
})

it('keeps ordinary drives walletless and refuses to sign without a stack', async () => {
  assert.equal(await checkStack(options), null)
  await assert.rejects(checkStack({ ...options, wallet: true }), /--fork/)
})

for (const changes of [
  { id: 'other' },
  { status: 'starting' },
  { status: 'stopped' },
  { chainId: 1 },
  { anvilPort: 26571 },
  { apiPort: 26572 },
]) {
  it(`rejects an unavailable or foreign fork with ${JSON.stringify(changes)}`, () => {
    assert.throws(() => localEndpoints(options, { ...manifest, ...changes }), /share the same slot/)
  })
}

for (const changes of [{ slot: '10' }, { slot: '3.0' }, { 'base-url': 'http://127.0.0.1:26570' }]) {
  it(`rejects inconsistent Manager metadata with ${JSON.stringify(changes)}`, () => {
    assert.throws(() => localEndpoints({ ...options, ...changes }, manifest), /share the same slot/)
  })
}

it('lets the browser read its own services and blocks another slot', async () => {
  const requireFromE2e = createRequire(new URL('../../../../e2e/package.json', import.meta.url))
  const { chromium } = requireFromE2e('@playwright/test')
  const browser = await chromium.launch({ headless: true })
  try {
    const endpoints = localEndpoints(options, manifest)
    const context = await browser.newContext({ serviceWorkers: 'block' })
    await context.route('**/*', (route) => route.fulfill({ body: 'local test' }))
    await restrictBrowser(context, endpoints)
    const page = await context.newPage()
    for (const url of Object.values(endpoints)) {
      await page.goto(url)
      assert.equal(await page.locator('body').innerText(), 'local test')
    }
    await assert.rejects(page.goto('http://127.0.0.1:26571'), /BLOCKED_BY_CLIENT/)
  } finally {
    await browser.close()
  }
})
