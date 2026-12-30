import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'

// The real runner in a folder of its own, with a small stand-in for Playwright.
const playwright = `
const { existsSync, rmSync, writeFileSync } = require('node:fs')
const never = () => new Promise(() => {})
const expect = () => ({ toBe: () => {}, toPass: never })
expect.poll = () => ({ toBe: never, not: { toBe: never } })
exports.expect = { configure: () => expect }
exports.chromium = { launch: async () => ({
  version: () => 'stand-in',
  close: () => new Promise((done) => setTimeout(done, 10)),
  newContext: async ({ recordVideo }) => {
    const video = recordVideo.dir + '/recording.webm'
    writeFileSync(video, 'video')
    let rejectPending = () => {}
    let say
    return {
      route: async () => {},
      on: () => {},
      close: async () => rejectPending(new Error('the context closed')),
      newPage: async () => ({
        setDefaultTimeout: () => {},
        setDefaultNavigationTimeout: () => {},
        on: (name, listener) => { if (name === 'console') say = listener },
        say: (text) => say({ type: () => 'log', text: () => text, location: () => ({ url: text }) }),
        url: () => 'about:blank',
        screenshot: async () => {},
        locator: () => ({ ariaSnapshot: async () => '' }),
        dropVideo: () => rmSync(video),
        video: () => ({ path: async () => {
          if (existsSync(video)) return video
          throw new Error('Page did not produce any video frames')
        } }),
        waitForResponse: () => new Promise((_resolve, reject) => { rejectPending = reject }),
      }),
    }
  },
}) }`

const fakeFfmpeg = (seconds) => `#!/bin/sh
case "$*" in
  *-encoders) echo ' V..... gif GIF'; exit 0 ;;
  *palettegen*paletteuse*) exit 1 ;;
esac
sleep ${seconds}
for output; do :; done
echo picture > "$output"
`

// Stand-ins for the wallet library and viem. The library only prints a transaction that fails.
const walletPackages = {
  '@ensdomains/headless-web3-provider/index.js': `exports.Web3RequestKind = { SendTransaction: 'transaction' }
exports.injectHeadlessWeb3Provider = async () => ({ authorize: () => new Promise(() => {
  setTimeout(() => console.error('Error submitting transaction', { shortMessage: 'Execution reverted' }), 10)
}) })`,
  'viem/accounts.js': "exports.mnemonicToAccount = () => ({ address: '0x', getHdKey: () => ({ privateKey: [] }) })",
  'viem/chains.js': 'exports.sepolia = {}',
}

const drive = (context, body, { ffmpeg, wallet = false, top = '' } = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'explorer-drive-'))
  context.after(() => rmSync(root, { recursive: true }))
  const scripts = join(root, '.agents/skills/verify-explorer/scripts')
  const packageDirectory = join(root, 'e2e/node_modules/@playwright/test')
  for (const directory of [scripts, packageDirectory]) mkdirSync(directory, { recursive: true })
  copyFileSync(join(import.meta.dirname, 'drive.mjs'), join(scripts, 'drive.mjs'))
  writeFileSync(join(packageDirectory, 'index.js'), playwright)
  writeFileSync(join(root, 'git'), '#!/bin/sh\necho test-head\n', { mode: 0o700 })
  writeFileSync(join(root, 'lsof'), `#!/bin/sh\necho ${process.pid}\n`, { mode: 0o700 })
  writeFileSync(join(root, 'run.json'), JSON.stringify({ id: 'test', mode: wallet ? 'stack' : 'dev', status: 'running', pid: process.pid, port: 1, stack: { anvilPort: 2, apiPort: 3 } }))
  for (const [file, source] of Object.entries(walletPackages)) {
    mkdirSync(join(root, 'e2e/node_modules', file, '..'), { recursive: true })
    writeFileSync(join(root, 'e2e/node_modules', file), source)
  }
  writeFileSync(join(root, 'helper.mjs'), 'export const check = async () => { await new Promise((done) => setTimeout(done, 9000)); throw new Error() }')
  writeFileSync(join(root, 'script.mjs'), `${top}
export default async ({ page, step, expect, approve }) => {${body}}`)
  if (ffmpeg) writeFileSync(join(root, 'ffmpeg'), ffmpeg, { mode: 0o700 })
  const { status, stdout } = spawnSync(
    process.execPath,
    [join(scripts, 'drive.mjs'), '--run', root, '--script', join(root, 'script.mjs'), '--viewport', 'desktop', ...(ffmpeg ? [] : ['--no-gif']), ...(wallet ? ['--wallet'] : [])],
    { env: { PATH: `${root}:/usr/bin:/bin` }, encoding: 'utf8' },
  )
  const drives = join(root, 'evidence/drives')
  const evidence = join(drives, readdirSync(drives)[0])
  return { status, stdout, evidence, files: readdirSync(evidence), result: () => JSON.parse(readFileSync(join(evidence, 'result.json'), 'utf8')) }
}

it('passes a script whose step passed', (context) => {
  const { status, result } = drive(context, "await step('open', async () => {})")
  assert.equal(status, 0)
  assert.equal(result().status, 'pass')
})

it('fails with a report when a promise the script did not await is rejected', (context) => {
  const { status, files, result } = drive(context, "await step('open', async () => { page.waitForResponse('/absent') })")
  assert.equal(status, 1)
  for (const file of ['result.json', 'SUMMARY.md', 'video.webm']) assert.ok(files.includes(file), file)
  assert.equal(result().status, 'fail')
  assert.match(result().error, /did not await.*the context closed/)
})

for (const [name, body, error, stepError] of [
  ['expect.poll', "await step('open', async () => { expect.poll(() => 1).toBe(0) })", /toBe was still running/],
  ['expect.poll with not', "await step('open', async () => { expect.poll(() => 1).not.toBe(1) })", /toBe was still running/],
  ['toPass after the last step', "await step('open', async () => {}); expect(() => {}).toPass()", /toPass was still running/],
  ['a value given to expect', "await step('open', async () => { expect(Promise.resolve(false)).toBe(true) })", /got a promise/, /got a promise/],
  ['a check of its own', "await step('open', async () => {}); (async () => { while (true) await new Promise((done) => setTimeout(done, 50)) })()", /timer of the script/],
  ['the end of an interval', "await step('open', async () => {}); setInterval(() => {}, 10); await new Promise((done) => setTimeout(done, 50))", /timer of the script/],
  ['a check in a module of its own', "await step('open', async () => {}); (await import('./helper.mjs')).check()", /timer of the script/],
  ['a step', "step('open', () => new Promise(() => {}))", /step was still running/, /did not finish/],
]) {
  it(`fails a script that forgot await before ${name}`, (context) => {
    const { status, result } = drive(context, body)
    assert.equal(status, 1)
    assert.match(result().error, error)
    if (stepError) assert.match(result().steps[0].error, stepError)
  })
}

it('fails a script that forgot await before a request', (context) => {
  const { status, result } = drive(context, `await step('open', async () => {})
    const server = (await import('node:http')).createServer(() => {})
    await new Promise((done) => server.listen(0, '127.0.0.1', done))
    fetch('http://127.0.0.1:' + server.address().port)`)
  assert.equal(status, 1)
  assert.match(result().error, /fetch was still running/)
})

it('fails a script that caught the error of a step', (context) => {
  const { status, result } = drive(context, "await step('open', async () => { throw new Error('broken') }).catch(() => {}); await step('go on', async () => {})")
  assert.equal(status, 1)
  assert.equal(result().status, 'fail')
  assert.match(result().error, /step 1 failed: broken/)
})

it('passes a script that lost a race on purpose', (context) => {
  const { status } = drive(context, "await step('open', async () => { await Promise.race([Promise.resolve(), expect.poll(() => 1).toBe(0)]); await new Promise((done) => setTimeout(done, 20)) })")
  assert.equal(status, 0)
})

it('fails with a report when a listener or a timer throws', (context) => {
  const { status, result } = drive(context, "await step('open', async () => { setTimeout(() => { throw new Error('broken') }, 10); await new Promise((done) => setTimeout(done, 5000)) })")
  assert.equal(status, 1)
  assert.match(result().error, /outside its own flow.*broken/)
  assert.equal(result().steps[0].error, 'did not finish')
})

it('cuts keys from the URLs in the logs and keeps names and addresses', (context) => {
  const key = 'a1b2c3d4e5f6a1b2c3d4e'
  const address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
  const { evidence } = drive(context, `await step('open', async () => {
    page.say('https://rpc.example.invalid/v2/${key}?key=${key}&q=${address}')
    page.say('https://app.example.invalid/${address}/verifymgr1797903807914.eth')
    page.say('cannot load https://rpc.example.invalid/v2/${key}. Refused by https://app.example.invalid/${address}. End')
  })`)
  const log = readFileSync(join(evidence, 'console.jsonl'), 'utf8')
  assert.ok(!log.includes(key), log)
  assert.equal(log.split(address).length, 7)
  assert.ok(log.includes('verifymgr1797903807914.eth'))
})

it('cuts a user and key before the host of a URL in the logs', (context) => {
  const { evidence, result } = drive(context, `await step('open', async () => {
    page.say('cannot load https://user:short-key@rpc.example.invalid:8545/v2 from http://localhost:3000/@name.eth')
    page.url = () => 'https://user:short-key@app.example.invalid/'
  })`)
  const log = readFileSync(join(evidence, 'console.jsonl'), 'utf8')
  assert.ok(!log.includes('short-key'), log)
  assert.equal(result().finalUrl, 'https://<key>@app.example.invalid/')
  assert.ok(log.includes('https://<key>@rpc.example.invalid:8545/v2 from http://localhost:3000/@name.eth'), log)
})

it('makes the palette and the GIF in two ffmpeg calls', (context) => {
  const { files, result } = drive(context, "await step('open', async () => {})", { ffmpeg: fakeFfmpeg(0) })
  assert.equal(result().gif.status, 'made')
  assert.deepEqual(files.filter((file) => file.startsWith('video.')), ['video.gif', 'video.webm'])
})

it('keeps the report when a timer throws again while the GIF is made', (context) => {
  const { status, files, result } = drive(context, "await step('open', async () => {}); setInterval(() => { throw new Error('broken') }, 50); await new Promise(() => {})", { ffmpeg: fakeFfmpeg(1) })
  assert.equal(status, 1)
  assert.match(result().error, /outside its own flow.*broken/)
  assert.ok(files.includes('SUMMARY.md'))
})

it('reports a script that ends the process', (context) => {
  const { status, result } = drive(context, "await step('open', async () => {}); process.exit()")
  assert.equal(status, 1)
  assert.match(result().error, /process\.exit/)
})

it('reports a script that ends the process at its top level', (context) => {
  const { status, result } = drive(context, '', { top: 'process.exit(0)' })
  assert.equal(status, 1)
  assert.match(result().error, /process\.exit/)
})

it('prints the result and the evidence folder of a script that ends the process', (context) => {
  const { stdout, evidence } = drive(context, "await step('open', async () => {}); process.exit(0)")
  assert.match(stdout, /^RESULT=fail script desktop\nERROR=.*process\.exit.*\nGIF=none .*\nEVIDENCE=/m)
  assert.ok(stdout.endsWith(`EVIDENCE=${evidence}\n`), stdout)
})

it('passes a script whose request had a time limit', (context) => {
  const { status } = drive(context, "await step('open', async () => { await (await fetch('data:,page', { signal: AbortSignal.timeout(30000) })).text() })")
  assert.equal(status, 0)
})

it('names the reason when an approved transaction fails', (context) => {
  const { status, result } = drive(context, "await step('approve', () => approve(undefined, 3000))", { wallet: true })
  assert.equal(status, 1)
  assert.match(result().steps[0].error, /approved transaction failed: Execution reverted/)
})

it('fails with a report when no video was written', (context) => {
  const { status, result } = drive(context, "await step('open', async () => {}); page.dropVideo()")
  assert.equal(status, 1)
  assert.match(result().error, /no video/)
})

it('fails a script that ran no step', (context) => {
  const { status, result } = drive(context, '')
  assert.equal(status, 1)
  assert.match(result().error, /ran no step/)
})

it('explains how to drive a stack launched without the app server', (context) => {
  const runDirectory = mkdtempSync(join(tmpdir(), 'explorer-drive-'))
  context.after(() => rmSync(runDirectory, { recursive: true }))
  writeFileSync(
    join(runDirectory, 'run.json'),
    JSON.stringify({
      id: 'stack-only',
      mode: 'stack',
      status: 'running',
      noApp: true,
    }),
  )

  const result = spawnSync(
    process.execPath,
    ['drive.mjs', '--run', runDirectory, '--script', 'snapshot.mjs'],
    { cwd: import.meta.dirname, encoding: 'utf8' },
  )
  assert.equal(result.status, 2)
  assert.match(result.stderr, /without --no-app/)
})
