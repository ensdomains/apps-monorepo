import { appEnvironment, cloudflareDrift } from './config.ts'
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

// A free port in place of the port of a real slot, so that several test runs and instances can work at once.
const reservation = createServer().listen(0, '127.0.0.1')
await once(reservation, 'listening')
const { port } = reservation.address()
reservation.close()
const serve = `import('node:http').then(({ createServer }) =>
  createServer((_request, response) => response.end('<input placeholder=".eth">')).listen(${port}, '127.0.0.1'))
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
  for (const name of ['session.ts', 'manager.ts'])
    copyFileSync(
      join(import.meta.dirname, '../../../verify', name),
      join(verify, name),
    )
  for (const name of ['verify-manager', 'config.ts'])
    copyFileSync(join(import.meta.dirname, name), join(scripts, name))
  const path = join(verify, 'manager.ts')
  const launcher = readFileSync(path, 'utf8')
  assert.match(launcher, /const portBase = 26550/)
  writeFileSync(
    path,
    launcher.replace('const portBase = 26550', 'const portBase = ' + port),
  )
  writeFileSync(
    join(scripts, 'drive.mjs'),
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
      spawnSync(join(scripts, 'verify-manager'), args, {
        env: {
          PATH: `${root}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
          VERIFY_MANAGER_STATE_ROOT: join(root, 'state'),
        },
        encoding: 'utf8',
        timeout: 60_000,
      }),
  }
}

for (const folder of ['worktree', 'Büro'])
  it(`launches, passes doctor and stops in a folder named ${folder}`, (context) => {
    const { run, slot } = fixture(context, { folder })
    const launch = run('launch', '--slot', '0')
    assert.equal(launch.status, 0, launch.stderr)
    const id = launch.stdout.match(/^instance: +(\S+)/m)[1]
    const doctor = run('doctor', '--instance', id)
    assert.match(doctor.stdout, /DOCTOR PASS/)
    assert.equal(run('stop', '--instance', id).status, 0)
    assert.equal(existsSync(slot), false)
  })

it('fails when the warm-up fails, and releases the slot', (context) => {
  const { run, slot } = fixture(context, { warmup: 1 })
  const launch = run('launch', '--slot', '0')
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
  const launch = run('launch', '--slot', '0')
  assert.equal(launch.status, 1, launch.stdout)
  assert.match(
    launch.stderr,
    /port \d+ is served by pid \d+, not by this instance/,
  )
  assert.equal(existsSync(slot), false)
  await delay(8000)
})

it('gives the app of a private fork local endpoints only', async (context) => {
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
