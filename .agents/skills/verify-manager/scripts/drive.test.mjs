import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, it } from 'node:test'

// The real runner and a real Chromium, against a page served by this test.
const worktree = resolve(import.meta.dirname, '../../../..')
const root = mkdtempSync(join(tmpdir(), 'manager-drive-'))
const server = createServer((_request, response) => response.end('<h1>Test page</h1>'))
let baseURL

before(async () => {
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
  baseURL = `http://127.0.0.1:${server.address().port}`
})
after(() => {
  server.close()
  rmSync(root, { recursive: true })
})

const drive = async (name, body, timeout = '60') => {
  const script = join(root, `${name}.mjs`)
  const out = join(root, name)
  writeFileSync(script, `export default async ({ page, step, expect }) => {${body}}`)
  const args = [join(import.meta.dirname, 'drive.mjs'), script, '--base-url', baseURL, '--worktree', worktree,
    '--evidence', root, '--out', out, '--gif', 'off', '--timeout', timeout]
  const exitCode = await new Promise((done) => execFile(process.execPath, args, (error) => done(error?.code ?? 0)))
  assert.ok(existsSync(join(out, 'video.webm')))
  return { exitCode, report: JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')), out }
}

for (const [name, exitCode, verdict, error, body, timeout] of [
  ['passed-step', 0, 'pass', /^null$/, `await step('open', () => page.goto('/'))`],
  ['failed-step', 1, 'fail', /broken/, `await step('open', async () => { await page.goto('/'); throw new Error('broken') })`],
  ['failed-soft-step', 1, 'fail', /^null$/, `await step('open', async () => { await page.goto('/'); throw new Error('broken') }, { soft: true })`],
  ['no-step', 1, 'fail', /no step/, `await page.goto('/')`],
  ['late-response', 1, 'fail', /broken/, `await step('open', async () => {
    page.waitForResponse(/absent/)
    await page.goto('/')
    throw new Error('broken')
  })`],
  ['expect-without-await', 1, 'fail', /did not await/, `await step('open', async () => {
    await page.goto('/')
    expect(page.getByText('absent')).toBeVisible()
  })`],
  ['late-response-at-timeout', 1, 'timeout', /--timeout/, `await step('open', async () => {
    page.waitForResponse(/absent/, { timeout: 0 })
    await page.goto('/')
    await page.getByText('absent').waitFor({ timeout: 0 })
  })`, '8'],
]) {
  it(`reports ${name} as ${verdict} with exit ${exitCode}`, async () => {
    const result = await drive(name, body, timeout)
    assert.equal(result.exitCode, exitCode)
    assert.equal(result.report.verdict, verdict)
    assert.match(String(result.report.error), error)
  })
}

it('cuts query strings and key-like path segments from the network log', async () => {
  const key = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
  const { out } = await drive('redaction', `await step('open', () => page.goto('/v2/${key}?key=${key}'))`)
  const log = readFileSync(join(out, 'network.jsonl'), 'utf8')
  assert.match(log, /\/v2\//)
  assert.doesNotMatch(log, new RegExp(key))
})
