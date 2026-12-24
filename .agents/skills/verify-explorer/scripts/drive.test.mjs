import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'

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
