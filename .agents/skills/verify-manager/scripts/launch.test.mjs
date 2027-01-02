import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { it } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { appEnvironment, cloudflareDrift } from './config.ts'

// A free port in place of the port of a real slot, so that several test runs and instances can work at once.
const reservation = createServer().listen(0, '127.0.0.1')
await once(reservation, 'listening')
const { port } = reservation.address()
reservation.close()
const serve = `const fs = require('node:fs')
import('node:http').then(({ createServer }) =>
  createServer((_request, response) => response.end(fs.existsSync('down') ? 'Unavailable' : '<input placeholder=".eth">')).listen(${port}, '127.0.0.1'))
setTimeout(() => process.exit(), 30_000)`

// The real launcher, process groups, lsof and ps, with a small server in place of Vite and of the warm-up.
function fixture(
  context,
  { vite = serve, warmup = 0, folder = 'worktree' } = {},
) {
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), 'manager-launch-')))
  context.after(() => rmSync(temporary, { recursive: true }))
  const root = join(temporary, folder)
  const scripts = join(root, '.agents/skills/verify-manager/scripts')
  const bin = join(root, 'apps/manager/node_modules/vite/bin')
  for (const folder of [scripts, bin]) mkdirSync(folder, { recursive: true })
  const verify = join(root, '.agents/verify')
  mkdirSync(verify, { recursive: true })
  for (const name of ['session.ts', 'manager.ts', 'cli.ts'])
    copyFileSync(
      join(import.meta.dirname, '../../../verify', name),
      join(verify, name),
    )
  copyFileSync(
    join(import.meta.dirname, 'config.ts'),
    join(scripts, 'config.ts'),
  )
  const path = join(verify, 'manager.ts')
  const launcher = readFileSync(path, 'utf8')
  assert.match(launcher, /const PORT_BASE = 26550/)
  writeFileSync(
    path,
    launcher.replace('const PORT_BASE = 26550', `const PORT_BASE = ${port}`),
  )
  writeFileSync(
    join(verify, 'drive.mjs'),
    `setTimeout(() => process.exit(${warmup}), 500)`,
  )
  writeFileSync(join(bin, 'vite.js'), vite)
  writeFileSync(
    join(root, 'apps/manager/vite.config.ts'),
    "cloudflare({ viteEnvironment: { name: 'ssr' } })",
  )
  writeFileSync(join(root, 'git'), '#!/bin/sh\necho test-head\n', {
    mode: 0o755,
  })
  return {
    root,
    slot: join(root, 'state/slots/0'),
    run: (...args) =>
      spawnSync(process.execPath, [join(verify, 'cli.ts'), ...args], {
        env: {
          PATH: `${root}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
          VERIFY_MANAGER_STATE_ROOT: join(root, 'state'),
        },
        encoding: 'utf8',
        timeout: 60_000,
      }),
  }
}

for (const app of ['manager', 'explorer'])
  it(`shows usage when ${app} has no action`, (context) => {
    const { run } = fixture(context)
    const result = run(app)
    assert.equal(result.status, 2, result.stderr)
    assert.ok(result.stderr.includes(`pnpm verify ${app} start`), result.stderr)
  })

for (const folder of ['worktree', 'Büro'])
  it(`launches, passes doctor and stops in a folder named ${folder}`, (context) => {
    const { run, slot } = fixture(context, { folder })
    const launch = run('manager', 'start', '--slot', '0')
    assert.equal(launch.status, 0, launch.stderr)
    const id = launch.stdout.match(/^instance: +(\S+)/m)[1]
    const doctor = run('doctor', id)
    assert.match(doctor.stdout, /DOCTOR PASS/)
    assert.equal(run('stop', id).status, 0)
    assert.equal(existsSync(slot), false)
  })

it('drives both viewports sequentially and refuses a wallet on a live session', (context) => {
  const { root, run } = fixture(context)
  const launch = run('manager', 'start', '--slot', '0')
  assert.equal(launch.status, 0, launch.stderr)
  const id = launch.stdout.match(/^instance: +(\S+)/m)[1]
  try {
    const empty = run('drive', id, '')
    assert.equal(empty.status, 2, empty.stderr)
    assert.match(empty.stderr, /pnpm verify drive <session> <script\.mjs>/)
    const script = join(root, 'scenario.mjs')
    writeFileSync(script, '')
    writeFileSync(
      join(root, '.agents/verify/drive.mjs'),
      `
    const { viewport, instance } = JSON.parse(process.argv[3])
    console.log(instance, viewport)
    if(viewport==='desktop')process.exitCode=1
  `,
    )
    const refused = run('drive', id, script, '--wallet')
    assert.equal(refused.status, 2, refused.stderr)
    assert.match(refused.stderr, /private fork/)
    const result = run('drive', id, script, '--viewport', 'both')
    assert.equal(result.status, 1, result.stderr)
    assert.ok(
      result.stdout.includes(`${id} desktop\n${id} mobile`),
      result.stdout,
    )
  } finally {
    assert.equal(run('stop', id).status, 0)
  }
})

it('rejects invalid check arguments before probing an unhealthy app', (context) => {
  const { root, run } = fixture(context)
  const launch = run('manager', 'start', '--slot', '0')
  assert.equal(launch.status, 0, launch.stderr)
  const id = launch.stdout.match(/^instance: +(\S+)/m)[1]
  try {
    writeFileSync(join(root, 'apps/manager/down'), '')
    assert.equal(run('doctor', id).status, 1)
    for (const args of [
      ['--viewport', 'tv'],
      ['--list', 'profile'],
      ['name-overview'],
    ]) {
      const result = run('check', id, ...args)
      assert.equal(result.status, 2, result.stderr)
      assert.doesNotMatch(result.stdout, /PASS listener/)
    }
  } finally {
    run('stop', id)
  }
})

it('lists and selects lightweight checks for this session only', (context) => {
  const { root, run } = fixture(context)
  const launch = run('manager', 'start', '--slot', '0')
  assert.equal(launch.status, 0, launch.stderr)
  const id = launch.stdout.match(/^instance: +(\S+)/m)[1]
  const check = (...args) => run('check', id, ...args)
  try {
    const list = check('--list')
    assert.equal(list.status, 0, list.stderr)
    assert.match(list.stdout, /profile/)
    assert.doesNotMatch(list.stdout, /name-overview/)
    for (const args of [
      ['name-overview'],
      ['../profile'],
      ['--viewport', 'tv'],
      ['--list', 'profile'],
      ['--wallet'],
    ]) {
      assert.equal(check(...args).status, 2)
    }
    const bin = join(root, 'e2e/node_modules/@playwright/test')
    mkdirSync(bin, { recursive: true })
    writeFileSync(
      join(bin, 'cli.js'),
      'console.log(JSON.stringify(process.argv.slice(2)))',
    )
    const defaults = check()
    assert.equal(defaults.status, 0, defaults.stderr)
    assert.match(defaults.stdout, /search/)
    assert.doesNotMatch(defaults.stdout, /profile|--project/)
    assert.doesNotMatch(defaults.stdout, /--workers=1/)
    const live = check('search', 'registration')
    assert.equal(live.status, 0, live.stderr)
    assert.match(live.stdout, /--workers=1/)
    const selected = check('search', 'profile', '--viewport', 'mobile')
    assert.equal(selected.status, 0, selected.stderr)
    assert.match(selected.stdout, /verification\/playwright.config.ts/)
    assert.match(selected.stdout, /search.*profile/)
    assert.match(selected.stdout, /--project=mobile/)
  } finally {
    run('stop', id)
  }
})

it('fails when the warm-up fails, and releases the slot', (context) => {
  const { run, slot } = fixture(context, { warmup: 1 })
  const launch = run('manager', 'start', '--slot', '0')
  assert.equal(launch.status, 1)
  assert.match(launch.stderr, /warm-up page load failed/)
  assert.equal(existsSync(slot), false)
})

it('refuses a server that took the port after the port check', async (context) => {
  // Vite with --strictPort gives up when another process holds the port.
  const vite = `import('node:child_process').then(({ spawn }) =>
    spawn(process.execPath, ['-e', ${JSON.stringify(`${serve}\nsetTimeout(() => process.exit(), 8000)`)}], { detached: true, stdio: 'ignore' }).unref())
  setTimeout(() => process.exit(1), 4000)`
  const { run, slot } = fixture(context, { vite })
  const launch = run('manager', 'start', '--slot', '0')
  assert.equal(launch.status, 1, launch.stdout)
  assert.match(
    launch.stderr,
    /port \d+ is served by pid \d+, not by this instance/,
  )
  assert.equal(existsSync(slot), false)
  await delay(8000)
})

it('gives the app of a private fork local endpoints only', () => {
  const environment = appEnvironment(26595)
  for (const name of ['VITE_RPC_URL', 'VITE_RPC_URL_SERVER', 'ANVIL_RPC_URL'])
    assert.equal(environment[name], 'http://127.0.0.1:26596')
  assert.equal(environment.VITE_BIGNAME_API_URL, 'http://127.0.0.1:26597')
  assert.equal(environment.VITE_FF_USE_EOA, 'true')
})

it('accepts the real Cloudflare options and stops on changed ones', (context) => {
  const { root } = fixture(context)
  const config = readFileSync(
    resolve(import.meta.dirname, '../../../../apps/manager/vite.config.ts'),
    'utf8',
  )
  const changed = join(root, 'changed.ts')
  const check = (source) => {
    writeFileSync(changed, source)
    return cloudflareDrift(readFileSync(changed, 'utf8')) ? 1 : 0
  }
  assert.equal(check(config), 0)
  assert.equal(
    check(config.replace('cloudflare({', 'cloudflare({ inspectorPort: 1,')),
    1,
  )
})
