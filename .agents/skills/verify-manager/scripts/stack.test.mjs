import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { checkStack, localEndpoints, restrictBrowser } from './stack.mjs'
import { canApprove, walletRequestAllowed } from './wallet-guards.mjs'

const options = { instance: 'manager', slot: '3', 'base-url': 'http://127.0.0.1:26565' }
const manifest = { id: 'manager', status: 'ready', chainId: 11155111, anvilPort: 26566, apiPort: 26567 }

const app = options['base-url']
const raw = { method: 'eth_sendRawTransaction' }
it.each([
  [raw, false],
  [{ method: 'wallet_sendCalls', params: [raw] }, false],
  [{ method: 'eth_sendTransaction', params: [{ nested: raw }] }, false],
  [{ method: 'eth_sendTransaction', params: [{ value: '0x0' }] }, true],
  [{ method: 'eth_requestAccounts' }, true],
])('checks the injected wallet request %j', (payload, allowed) => {
  expect(walletRequestAllowed(true, app, app, 'request', payload)).toBe(allowed)
})

it.each([
  [true, app, 0, false],
  [true, app, 1, true],
  [true, app, 2, false],
  [false, app, 1, false],
  [true, 'http://127.0.0.1:26570', 1, false],
])('checks connection %s, origin %s and pending count %i at approval', (connected, origin, count, allowed) => {
  expect(canApprove(connected, origin, app, count)).toBe(allowed)
})

const scratch = () => {
  const root = mkdtempSync(join(tmpdir(), 'manager-test-'))
  onTestFinished(() => rmSync(root, { recursive: true }))
  return root
}

it('reports a failed chain check without echoing malformed JSON', () => {
  const chain = scratch()
  writeFileSync(join(chain, 'chain.json'), 'invalid manifest contents')
  expect(() => checkStack({ ...options, chain })).toThrow(/^Private chain unavailable\./)
})

function stopFixture({ owner = {}, meta = {}, pid } = {}) {
  const root = scratch()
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
  const result = spawnSync(join(import.meta.dirname, 'verify-manager'), ['stop', '--instance', id], {
    env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`, VERIFY_MANAGER_STATE_ROOT: root },
    encoding: 'utf8',
    timeout: 4000,
  })
  return { result, slot: existsSync(join(slot, 'owner')), instance: existsSync(instance) }
}

it.each([
  { owner: { instance: 'other' } },
  { owner: { worktree: '/another-worktree' } },
  { meta: { slot: 13 } },
  { meta: { port: 26570 } },
  { meta: { pgid: 99999999 } },
  { pid: 99999999 },
])('refuses to stop a stack with conflicting ownership %j', (changes) => {
  const { result, slot, instance } = stopFixture(changes)
  expect(result.status).toBe(2)
  expect(result.stderr).toContain('stack ownership')
  expect({ slot, instance }).toEqual({ slot: true, instance: true })
})

it('releases an owned pending launch without a child or a manifest', () => {
  const { result, slot, instance } = stopFixture()
  expect(result.status).toBe(0)
  expect({ slot, instance }).toEqual({ slot: false, instance: false })
})

it('keeps ordinary drives walletless and refuses to sign without a stack', () => {
  expect(checkStack(options)).toBeNull()
  expect(() => checkStack({ ...options, wallet: true })).toThrow(/--stack/)
})

it.each([
  { id: 'other' },
  { status: 'starting' },
  { status: 'stopped' },
  { chainId: 1 },
  { anvilPort: 26571 },
  { apiPort: 26572 },
])('rejects an unavailable or foreign fork with %j', (changes) => {
  expect(() => localEndpoints(options, { ...manifest, ...changes })).toThrow()
})

it.each([{ slot: '10' }, { slot: '3.0' }, { 'base-url': 'http://127.0.0.1:26570' }])(
  'rejects inconsistent Manager metadata with %j',
  (changes) => {
    expect(() => localEndpoints({ ...options, ...changes }, manifest)).toThrow()
  },
)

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
      expect(await page.locator('body').innerText()).toBe('local test')
    }
    await expect(page.goto('http://127.0.0.1:26571')).rejects.toThrow(/BLOCKED_BY_CLIENT/)
  } finally {
    await browser.close()
  }
})
