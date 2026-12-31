import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, it } from 'node:test'

// The real runner and a real Chromium, against a page served by this test.
const worktree = resolve(import.meta.dirname, '../../../..')
const root = mkdtempSync(join(tmpdir(), 'manager-drive-'))
const server = createServer((request, response) => setTimeout(() => response.end('<h1>Test page</h1>'), request.url === '/slow' ? 9000 : 0))
let baseURL

before(async () => {
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
  baseURL = `http://127.0.0.1:${server.address().port}`
})
after(() => {
  server.close()
  server.closeAllConnections()
  rmSync(root, { recursive: true })
})

const drive = async (name, body, timeout = '60', { PATH = process.env.PATH, hasVideo = true, app = 'manager', path } = {}) => {
  const script = join(root, `${name}.mjs`)
  const out = join(root, name)
  writeFileSync(script, `export default async ({ page, step, expect, note, path }) => {${body}}`)
  const args = [join(worktree, '.agents/verify/drive.mjs'), script,
    JSON.stringify({ app, 'base-url': baseURL, worktree, evidence: root, out, timeout, path })]
  const exitCode = await new Promise((done) => execFile(process.execPath, args, { env: { ...process.env, PATH } }, (error) => done(error?.code ?? 0)))
  assert.equal(existsSync(join(out, 'video.webm')), hasVideo)
  return { exitCode, report: JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')), out }
}

it('uses the original query for navigation but omits it from reports and step files', async () => {
  const { exitCode, report, out } = await drive('query', `await step('open ' + path, async () => {
    await page.goto(path)
    expect(new URL(page.url()).searchParams.get('token')).toBe('privatevalue')
  })`, '60', { app: 'explorer', path: '/lookup?token=privatevalue' })
  assert.equal(exitCode, 0)
  assert.match(report.path, /^\/lookup/)
  assert.doesNotMatch(JSON.stringify(report), /privatevalue/)
  assert.doesNotMatch(readFileSync(join(out, 'report.md'), 'utf8'), /privatevalue/)
  assert.ok(existsSync(join(out, report.steps[0].screenshot)))
})

it('omits relative query values from notes and failure messages', async () => {
  const { exitCode, report } = await drive('query-failure', `await step('open', async () => {
    note(path)
    throw new Error(path)
  })`, '60', { app: 'explorer', path: '/lookup?token=privatevalue' })
  assert.equal(exitCode, 1)
  assert.match(report.notes[0].text, /lookup/)
  assert.match(report.error, /lookup/)
  assert.doesNotMatch(JSON.stringify(report), /privatevalue/)
})

it('omits query values from Manager labels and automatic output directories', () => {
  const script = join(root, 'label.mjs')
  writeFileSync(script, `export default async ({ step }) => step('open', async () => {})`)
  const result = spawnSync(process.execPath, [join(worktree, '.agents/verify/drive.mjs'), script,
    JSON.stringify({ app: 'manager', 'base-url': baseURL, worktree, evidence: root, label: 'lookup?token=privatevalue' })], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const out = result.stdout.match(/evidence=(.+)/)[1]
  assert.match(out, /desktop-lookup/)
  assert.doesNotMatch(out, /privatevalue/)
  assert.doesNotMatch(readFileSync(join(out, 'report.json'), 'utf8'), /privatevalue/)
})

it('keeps Explorer notes and failure evidence in the shared runner', async () => {
  const { exitCode, report, out } = await drive('explorer', `await step('open', async () => {
    await page.goto('/')
    note('before failure')
    throw new Error('broken')
  })`, '60', { app: 'explorer' })
  assert.equal(exitCode, 1)
  assert.equal(report.verdict, 'fail')
  assert.equal(report.steps[0].screenshot, 'steps/01-open-failure.png')
  assert.ok(existsSync(join(out, report.steps[0].screenshot)))
  assert.match(readFileSync(join(out, report.steps[0].aria), 'utf8'), /Test page/)
  assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /step 1: before failure/)
})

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
  ['poll-without-await', 1, 'fail', /toBe was still running/, `await step('open', async () => {
    await page.goto('/')
    expect.poll(() => 1).toBe(0)
  })`],
  ['poll-of-the-page-without-await', 1, 'fail', /toBe was still running/, `await step('open', async () => {
    await page.goto('/')
    expect.configure({ timeout: 30_000 }).poll(() => page.getByText('Test page').count()).not.toBe(1)
  })`],
  ['toPass-after-the-last-step', 1, 'fail', /toPass was still running/, `await step('open', () => page.goto('/'))
    expect(() => { expect(1).toBe(0) }).toPass()`],
  ['expect-on-a-promise', 1, 'fail', /got a promise/, `await step('open', async () => {
    await page.goto('/')
    expect(page.getByText('absent').isVisible()).toBeTruthy()
  })`],
  ['own-check-without-await', 1, 'fail', /timer of the script/, `await step('open', () => page.goto('/'))
    const check = async () => { while (true) await new Promise((done) => setTimeout(done, 50)) }
    check()`],
  ['interval-without-end', 1, 'fail', /timer of the script/, `await step('open', () => page.goto('/'))
    setInterval(() => {}, 20)
    await page.waitForTimeout(100)`],
  ['request-with-a-time-limit', 0, 'pass', /^null$/, `await step('open', async () => {
    await page.goto('/')
    const reply = await fetch(page.url(), { signal: AbortSignal.timeout(30_000) })
    expect(await reply.text()).toContain('Test page')
  })`],
  ['request-without-await', 1, 'fail', /fetch was still running/, `await step('open', () => page.goto('/'))
    const check = async () => { await fetch(page.url() + 'slow'); throw new Error('broken') }
    check()`],
  ['step-without-await', 1, 'fail', /step was still running/, `await page.goto('/')
    step('open', () => new Promise((done) => setTimeout(done, 60)))`],
  ['throw-in-a-listener', 1, 'fail', /outside its own flow.*toBe/, `page.on('response', (response) => expect(response.status()).toBe(404))
    await step('open', () => page.goto('/'))
    await step('wait', () => page.getByText('absent').waitFor())`],
  ['lost-race', 0, 'pass', /^null$/, `await step('open', async () => {
    await page.goto('/')
    await Promise.race([expect.poll(() => 1).toBe(1), expect.poll(() => 1).toBe(0)])
    await new Promise((done) => setTimeout(done, 30))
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
    if (name === 'step-without-await') assert.deepEqual(result.report.steps.map(({ status, error }) => [status, error]), [['fail', 'did not finish']])
  })
}

it('keeps WebM without transcoding by default', async () => {
  const { report, out } = await drive('webm', `await step('open', () => page.goto('/'))`)
  assert.equal(report.steps[0].screenshot, 'steps/01-open.png')
  assert.ok(existsSync(join(out, report.steps[0].screenshot)))
  assert.match(readFileSync(join(out, report.steps[0].aria), 'utf8'), /Test page/)
  assert.equal(report.video, 'video.webm')
  assert.equal('gif' in report, false)
})

it('never passes a run without a video', async () => {
  const script = `await step('open', () => page.goto('/'))
    const video = page.video()
    await page.close()
    await video.delete()`
  const { exitCode, report } = await drive('no-video', script, '60', { hasVideo: false })
  assert.equal(exitCode, 2)
  assert.equal(report.verdict, 'error')
  assert.match(report.harnessError, /video.webm was not produced/)
})

it('reports a script that ends the process', async () => {
  const { exitCode, report } = await drive('process-exit', `await step('open', () => page.goto('/')); process.exit()`, '60', { hasVideo: false })
  assert.equal(exitCode, 2)
  assert.equal(report.verdict, 'error')
  assert.match(report.error, /process\.exit/)
})

it('cuts query strings and key-like path segments from the network log', async () => {
  const keys = ['a1b2c3d4e5f6a1b2c3d4e5f6a1b2', 'a1b2c3d4e5f6a1b2c3d4e'] // 28 and 21 characters
  const name = 'verifymgr1797903807914.eth'
  const { out } = await drive('redaction', `await step('open', async () => {
    for (const path of ${JSON.stringify([...keys, name])}) {
      await page.goto('/v2/' + path + '?key=' + path)
      await page.evaluate((url) => console.log('cannot load ' + url + '. Refused'), page.url().split('?')[0])
    }
  })`)
  const log = ['network.jsonl', 'console.jsonl'].map((file) => readFileSync(join(out, file), 'utf8')).join('')
  assert.match(log, /cannot load .*<token>\. Refused/)
  assert.match(log, new RegExp(`/v2/${name}`))
  for (const key of keys) assert.doesNotMatch(log, new RegExp(key))
})

it('refuses a timeout in milliseconds', () => {
  const { status, stderr } = spawnSync(process.execPath, [join(worktree, '.agents/verify/drive.mjs'), import.meta.filename,
    JSON.stringify({ 'base-url': baseURL, worktree, evidence: root, timeout: '3000000' })], { encoding: 'utf8' })
  assert.equal(status, 2)
  assert.match(stderr, /in seconds/)
})

for (const [name, end] of [
  ['ignores an installed system encoder', 'exit 0'],
  ['ignores a broken system encoder', 'kill -SEGV $'],
]) {
  it(name, async () => {
    const tools = mkdtempSync(join(root, 'tools-'))
    writeFileSync(join(tools, 'ffmpeg'), `#!/bin/sh
echo "$*" >> "${tools}/calls"
${end}
`, { mode: 0o755 })
    const { exitCode, report } = await drive(tools.split('/').at(-1), `await step('open', () => page.goto('/'))`, '60', { PATH: `${tools}:${process.env.PATH}` })
    assert.equal(exitCode, 0)
    assert.equal(report.video, 'video.webm')
    assert.equal(existsSync(join(tools, 'calls')), false)
  })
}
