import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateBindings, validateServices } from './docker.ts'

const services = [
  'anvil',
  'upstream-cache',
  'bigname-postgres',
  'bigname-runner',
  'bigname-rpc',
  'bigname-api',
].map((name) => ({
  id: `id-${name}`,
  name,
  state: 'running',
  health: name === 'upstream-cache' ? 'none' : 'healthy',
}))
const native = services.slice(1)

test('requires a single Anvil only for container forks', () => {
  assert.throws(() => validateServices(native, false), /private anvil/)
  assert.equal(validateServices(native, true).anvil, undefined)
  assert.throws(
    () => validateServices([...services, services[0]], false),
    /private anvil/,
  )
  assert.throws(
    () => validateServices([...services, services[3]], false),
    /private bigname-runner/,
  )
})

test('ignores completed setup services while checking long-running services', () => {
  const init = { id: 'init', name: 'bigname-init', state: 'exited', health: '' }
  const snapshot = validateServices([init, ...services], false)
  assert.equal(snapshot.runner, 'id-bigname-runner')
  assert.equal(snapshot.api, 'id-bigname-api')
})

const expected = [{ id: 'api', port: 3000, host: 26607 }]
const binding = { HostIp: '127.0.0.1', HostPort: '26607' }
for (const [reason, bindings] of [
  ['missing', []],
  ['public', [{ ...binding, HostIp: '0.0.0.0' }]],
  ['wrong port', [{ ...binding, HostPort: '26608' }]],
  ['additional listener', [binding, { ...binding, HostIp: '::' }]],
]) {
  test(`rejects a ${reason} API binding`, () => {
    const line = `api ${JSON.stringify({ '3000/tcp': bindings })}`
    assert.throws(() => validateBindings(line, expected), /ports changed/)
  })
}

test('requires a binding for each requested container and redacts malformed output', () => {
  const line = `api ${JSON.stringify({ '3000/tcp': [binding] })}`
  validateBindings(line, expected)
  for (const output of [
    '',
    'api private-upstream',
    line.replace('api ', 'another '),
    `${line}\n${line}`,
  ])
    assert.throws(
      () => validateBindings(output, expected),
      /^Error: Private fork ports changed\.$/,
    )
})
