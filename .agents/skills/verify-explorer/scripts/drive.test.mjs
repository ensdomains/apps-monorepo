import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'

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

it('opens a viewport without repeating Docker health checks and rejects a changed fork', (context) => {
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
  const setup = () =>
    run(
      '--input-type=module',
      '-e',
      `
    import { explorerHelpers } from './wallet.mjs'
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
