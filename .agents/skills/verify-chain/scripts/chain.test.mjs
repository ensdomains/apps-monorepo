import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { anvilResult } from './anvil.mjs'
import { bignameImage } from './build-bigname-image.mjs'
import { projectConfig } from './compose.mjs'

const { test } = process.env.VITEST ? await import('vitest') : await import('node:test')
const id = 'm0-20261220T120000Z-abcd'
const run = { id, project: `verify-chain-${id.toLowerCase()}`, anvilPort: 26551, apiPort: 26552, bignameImage,
  engineId: 'test-engine', chainId: 11155111, status: 'ready' }
const pin = 'ghcr.io/foundry-rs/foundry@sha256:8347b728d5d393dac1c018691b36f506d23b9dcd78341d40ea0fcb11c3a19cdd'

test('Anvil setters can acknowledge with null while reads must produce a value', () => {
  for (const method of ['evm_setNextBlockTimestamp', 'anvil_mine', 'anvil_setCode', 'anvil_setBalance']) {
    assert.equal(anvilResult(method, { result: null }), null)
    assert.throws(() => anvilResult(method, {}), /missing result/)
  }
  assert.throws(() => anvilResult('eth_getBlockByNumber', { result: null }), /fork.*eth_getBlockByNumber.*null result/)
  assert.equal(anvilResult('eth_blockNumber', { result: '0x1' }), '0x1')
})

test('Anvil failures report only the stage, known method and normalized JSON-RPC code', () => {
  for (const [code, display] of [[-32602, '-32602'], [12345678, 'unknown'], ['UNEXPECTED_VALUE', 'unknown']]) {
    const error = { code, message: 'UNEXPECTED_VALUE', data: 'UNEXPECTED_VALUE' }
    assert.throws(() => anvilResult('anvil_setBalance', { error, result: null }), {
      message: `Anvil wallet anvil_setBalance failed (RPC code ${display}).`,
    })
  }
  assert.throws(() => anvilResult('UNEXPECTED_METHOD', {}), { message: 'Unknown Anvil method.' })
})

function stack() {
  const service = { image: 'local', networks: { e2e: {} }, ports: ['1234:1234'] }
  const indexer = { ...service, image: bignameImage }
  return { services: {
    'upstream-cache': service, 'anvil-cache-init': service,
    anvil: { ...service, image: pin, command: ['--slots-in-an-epoch', '1024'] },
    'bigname-postgres': { ...service, volumes: [{ type: 'volume', source: 'bigname-data' }] },
    'bigname-init': indexer, 'bigname-roles': service, 'bigname-rpc': service,
    'bigname-runner': indexer, 'bigname-api': indexer, unrelated: service,
  } }
}

test('only the private RPC and API publish ports, and the source model stays intact', () => {
  const source = stack()
  const project = projectConfig(source, run, '/infra')
  assert.deepEqual(source, stack())
  assert.equal(project.services.unrelated, undefined)
  assert.deepEqual(Object.values(project.services).flatMap(service => service.ports), ['127.0.0.1:26551:8545', '127.0.0.1:26552:3000'])
  assert.deepEqual(project.services.anvil.command, ['--slots-in-an-epoch', '32'])
  assert.equal(project.services.anvil.image, pin)
  assert.equal(project.services['bigname-runner'].environment.BIGNAME_DEV_ALLOW_SEPOLIA_START, '1')
  assert.equal(project.volumes['bigname-data'].name, `${run.project}_bigname-data`)
  for (const group of [project.services, project.networks, project.volumes]) {
    for (const resource of Object.values(group)) assert.equal(resource.labels['verify-chain.run'], id)
  }
})

test('the optional Foundry image requires the reviewed source pin', () => {
  const choice = { ...run, foundry19: true }
  const source = stack()
  assert.equal(projectConfig(source, choice, '/infra').services.anvil.image,
    'ghcr.io/foundry-rs/foundry@sha256:3a392c18f9b16e665e932de159fb6fa9ed972c4b4352f2f76a1a8c7ca9b57d39')
  source.services.anvil.image = 'unknown'
  assert.throws(() => projectConfig(source, choice, '/infra'), /Foundry pin/)
})

test('a changed epoch or an unreviewed bind mount stops launch', () => {
  const source = stack()
  source.services.anvil.command = ['--slots-in-an-epoch', '64']
  assert.throws(() => projectConfig(source, run, '/infra'), /epoch/)
  source.services.anvil.volumes = [{ type: 'bind', source: '/unrelated' }]
  assert.throws(() => projectConfig(source, run, '/infra'), /mount/)
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'chain-test-'))
  const directory = join(root, 'instances', id)
  const slot = join(root, 'slots/0')
  const manifest = join(directory, 'chain.json')
  const owner = join(slot, 'owner')
  const calls = join(root, 'commands')
  mkdirSync(directory, { recursive: true })
  mkdirSync(slot, { recursive: true })
  writeFileSync(owner, `pid=1\ninstance=${id}\nworktree=${resolve(import.meta.dirname, '../../../..')}\n`)
  writeFileSync(calls, '')
  // Restrict PATH to this fixture and use an absolute Node executable.
  writeFileSync(join(root, 'docker'), `#!/bin/sh
echo "$*" >> "$HOME/commands"
if [ "$1" != context ] && { [ "$DOCKER_HOST" != unix:///example.sock ] || [ -n "$DOCKER_CONTEXT" ]; }; then exit 77; fi
case "$1 $2" in
  'context inspect') if [ "$DOCKER_CONTEXT" = remote ]; then echo tcp://invalid; else echo unix:///example.sock; fi ;;
  'info --format') echo test-engine ;;
  'image inspect') exit 1 ;;
  'volume ls') [ -f "$HOME/clean" ] && exit 0
    case "$*" in *verify-chain.run*) exit 0 ;; *) echo other ;; esac ;;
  'container ls') [ -f "$HOME/done" ] || echo owned ;;
  'container rm') echo done > "$HOME/done" ;;
  'network ls') exit 0 ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 })
  const invoke = (action, ...args) => spawnSync(process.execPath, [join(import.meta.dirname, 'chain.mjs'), action, directory, ...args], {
    env: { VERIFY_MANAGER_STATE_ROOT: root, PATH: root, HOME: root }, encoding: 'utf8',
  })
  const build = overrides => spawnSync(process.execPath, [join(import.meta.dirname, 'build-bigname-image.mjs')], {
    env: { PATH: root, HOME: root, TMPDIR: root, ...overrides }, encoding: 'utf8', timeout: 5000,
  })
  return { invoke, build, owner, manifest, root, calls: () => readFileSync(calls, 'utf8'), dispose: () => rmSync(root, { recursive: true }) }
}

test('manual builds reject daemon and builder overrides before invoking Docker', () => {
  const state = fixture()
  try {
    for (const key of ['DOCKER_HOST', 'DOCKER_CONFIG', 'BUILDX_BUILDER', 'BUILDX_CONFIG', 'BUILDKIT_HOST']) {
      const result = state.build({ [key]: 'override' })
      assert.equal(result.status, 1)
      assert.match(result.stderr, /overrides/)
    }
    assert.equal(state.calls(), '')
  } finally { state.dispose() }
})

test('a remote Docker context stops the manual build before contacting the engine', () => {
  const state = fixture()
  try {
    const result = state.build({ DOCKER_CONTEXT: 'remote' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /local Docker socket/)
    assert.deepEqual(state.calls().trim().split('\n').map(call => call.split(' ').slice(0, 2)), [['context', 'inspect']])
  } finally { state.dispose() }
})

test('wrong ports and stale owners fail before any Docker command', () => {
  const state = fixture()
  try {
    assert.match(state.invoke('up', '26555', '26556').stderr, /Ports do not match/)
    writeFileSync(state.owner, 'instance=other')
    assert.match(state.invoke('down').stderr, /another run/)
    assert.equal(state.calls(), '')
  } finally { state.dispose() }
})

test('a missing image reports the manual build without launching or creating a manifest', () => {
  const state = fixture()
  try {
    const result = state.invoke('up', '26551', '26552')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /build-bigname-image.mjs/)
    assert.match(state.calls(), /image inspect/)
    assert.doesNotMatch(state.calls(), /build|pull|compose/)
    assert.equal(existsSync(state.manifest), false)
    assert.equal(state.invoke('down').status, 0)
  } finally { state.dispose() }
})

test('cleanup rejects a forged project, a changed engine and a foreign volume before removing containers', () => {
  const state = fixture()
  try {
    for (const [change, expected] of [[{ project: 'other' }, /manifest/], [{ engineId: 'other' }, /engine changed/], [{}, /Foreign volume/]]) {
      writeFileSync(state.manifest, JSON.stringify({ ...run, ...change }))
      assert.match(state.invoke('down').stderr, expected)
      assert.equal(state.invoke('status').status, 1)
    }
    assert.doesNotMatch(state.calls(), / rm /)
    assert.equal(JSON.parse(readFileSync(state.manifest, 'utf8')).status, 'ready')
  } finally { state.dispose() }
})

test('failure output never includes values from a malformed manifest', () => {
  const state = fixture()
  try {
    writeFileSync(state.manifest, '{ "upstream": UNEXPECTED_VALUE }')
    for (const command of ['status', 'down']) {
      const result = state.invoke(command)
      assert.equal(result.status, 1)
      assert.doesNotMatch(result.stdout + result.stderr, /UNEXPECTED_VALUE/)
    }
    assert.equal(state.calls(), '')
  } finally { state.dispose() }
})

test('down removes only owned objects, confirms empty state and tolerates a retry', () => {
  const state = fixture()
  try {
    writeFileSync(state.manifest, JSON.stringify(run))
    writeFileSync(join(state.root, 'clean'), '')
    assert.equal(state.invoke('down').status, 0)
    assert.equal(state.invoke('down').status, 0)
    assert.equal(state.calls().split('\n').filter(line => line.startsWith('context inspect')).length, 1)
    assert.deepEqual(state.calls().split('\n').filter(line => line.includes(' rm ')), ['container rm -f -v owned'])
    assert.equal(JSON.parse(readFileSync(state.manifest, 'utf8')).status, 'stopped')
  } finally { state.dispose() }
})
