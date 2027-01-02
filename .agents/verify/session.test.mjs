import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { alive, availableChecks, checkProjects, locked } from './session.ts'

test('a viewport filter keeps Worker checks alongside the selected browser project', () => {
  const preview = new Set(['link-previews'])
  assert.deepEqual(checkProjects('both', preview), [])
  assert.deepEqual(checkProjects('desktop', preview), ['desktop', 'worker'])
  assert.deepEqual(
    checkProjects('mobile', new Set(['search', 'link-previews'])),
    ['mobile', 'worker'],
  )
  assert.deepEqual(checkProjects('mobile', new Set(['search'])), ['mobile'])
})

test('offers live checks only for the matching app outside private forks', () => {
  assert.deepEqual(availableChecks({ app: 'explorer' }), [
    'search',
    'name-overview',
    'search-results',
    'address',
    'records',
    'subnames',
  ])
  assert.deepEqual(availableChecks({ app: 'manager' }), [
    'search',
    'profile',
    'search-results',
    'registration',
    'renewal',
  ])
  assert.ok(
    availableChecks({ app: 'explorer', mode: 'preview' }).includes(
      'link-previews',
    ),
  )
  for (const app of ['manager', 'explorer']) {
    assert.deepEqual(availableChecks({ app, chain: '/fork' }), ['search'])
  }
})

test('keeps a claim when the process exists but signaling it is forbidden', (t) => {
  t.mock.method(process, 'kill', () => {
    throw Object.assign(new Error('permission denied'), { code: 'EPERM' })
  })
  assert.equal(alive(12345), true)
})

test('recovers a legacy lock interrupted while writing its PID', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'verify-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const lock = join(dir, 'claim')
  mkdirSync(lock)
  writeFileSync(join(lock, 'pid.999999999'), '')
  assert.equal(
    await locked(lock, AbortSignal.timeout(2000), async () => 42),
    42,
  )
})

test('concurrent stale-lock recovery admits one owner at a time', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'verify-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const lock = join(dir, 'claim')
  mkdirSync(lock)
  writeFileSync(join(lock, 'pid'), '999999999')
  const code = `
    import {locked} from './session.ts'
    import {mkdirSync,rmdirSync} from 'node:fs'
    import {setTimeout as delay} from 'node:timers/promises'
    await locked(process.argv[1],AbortSignal.timeout(10000),async()=>{
      const marker=process.argv[1]+'.active'
      mkdirSync(marker)
      await delay(65)
      rmdirSync(marker)
    })`
  const results = await Promise.all(
    Array.from({ length: 6 }, async () => {
      const child = spawn(
        process.execPath,
        ['--input-type=module', '-e', code, lock],
        { cwd: import.meta.dirname },
      )
      let error = ''
      child.stderr.on('data', (data) => {
        error += data
      })
      const [exit] = await once(child, 'close')
      return { exit, error }
    }),
  )
  for (const result of results) assert.equal(result.exit, 0, result.error)
})
