import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'

it('explains how to drive a stack launched without the app server', (context) => {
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
      noApp: true,
    }),
  )

  const result = spawnSync(
    process.execPath,
    ['../../../verify/cli.ts', 'drive', id, 'snapshot.mjs'],
    {
      env: { ...process.env, VERIFY_EXPLORER_HOME: home },
      cwd: import.meta.dirname,
      encoding: 'utf8',
    },
  )
  assert.equal(result.status, 2)
  assert.match(result.stderr, /without --no-app/)
})
