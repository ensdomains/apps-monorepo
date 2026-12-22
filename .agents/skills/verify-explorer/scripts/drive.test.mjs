import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'

// The real runner in a folder of its own, with a small stand-in for Playwright.
const playwright = `
const { writeFileSync } = require('node:fs')
exports.expect = { configure: () => () => {} }
exports.chromium = { launch: async () => ({
  version: () => 'stand-in',
  close: () => new Promise((done) => setTimeout(done, 10)),
  newContext: async ({ recordVideo }) => {
    const video = recordVideo.dir + '/recording.webm'
    writeFileSync(video, 'video')
    let rejectPending = () => {}
    return {
      route: async () => {},
      on: () => {},
      close: async () => rejectPending(new Error('the context closed')),
      newPage: async () => ({
        setDefaultTimeout: () => {},
        setDefaultNavigationTimeout: () => {},
        on: () => {},
        url: () => 'about:blank',
        screenshot: async () => {},
        locator: () => ({ ariaSnapshot: async () => '' }),
        video: () => ({ path: async () => video }),
        waitForResponse: () => new Promise((_resolve, reject) => { rejectPending = reject }),
      }),
    }
  },
}) }`

const drive = (context, body) => {
  const root = mkdtempSync(join(tmpdir(), 'explorer-drive-'))
  context.after(() => rmSync(root, { recursive: true }))
  const scripts = join(root, '.agents/skills/verify-explorer/scripts')
  const packageDirectory = join(root, 'e2e/node_modules/@playwright/test')
  for (const directory of [scripts, packageDirectory]) mkdirSync(directory, { recursive: true })
  copyFileSync(join(import.meta.dirname, 'drive.mjs'), join(scripts, 'drive.mjs'))
  writeFileSync(join(packageDirectory, 'index.js'), playwright)
  writeFileSync(join(root, 'git'), '#!/bin/sh\necho test-head\n', { mode: 0o700 })
  writeFileSync(join(root, 'lsof'), `#!/bin/sh\necho ${process.pid}\n`, { mode: 0o700 })
  writeFileSync(join(root, 'run.json'), JSON.stringify({ id: 'test', mode: 'dev', status: 'running', pid: process.pid, port: 1 }))
  writeFileSync(join(root, 'script.mjs'), `export default async ({ page, step }) => {${body}}`)
  const { status } = spawnSync(
    process.execPath,
    [join(scripts, 'drive.mjs'), '--run', root, '--script', join(root, 'script.mjs'), '--viewport', 'desktop', '--no-gif'],
    { env: { PATH: `${root}:/usr/bin:/bin` }, encoding: 'utf8' },
  )
  const drives = join(root, 'evidence/drives')
  const evidence = join(drives, readdirSync(drives)[0])
  return { status, files: readdirSync(evidence), result: () => JSON.parse(readFileSync(join(evidence, 'result.json'), 'utf8')) }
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
