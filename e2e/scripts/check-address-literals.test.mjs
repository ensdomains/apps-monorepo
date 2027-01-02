import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test('rejects unaccounted addresses in nested verification specs', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'verification-addresses-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const script = 'check-address-literals.ts'
  mkdirSync(join(root, 'scripts'))
  copyFileSync(join(import.meta.dirname, script), join(root, 'scripts', script))
  const directory = join(root, 'verification', 'explorer')
  mkdirSync(directory, { recursive: true })
  writeFileSync(
    join(directory, 'card.spec.ts'),
    `const resolver = '0x${'ab'.repeat(20)}'`,
  )
  const result = spawnSync(process.execPath, [join('scripts', script)], {
    cwd: root,
    encoding: 'utf8',
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /verification\/explorer\/card\.spec\.ts:1/)
})
