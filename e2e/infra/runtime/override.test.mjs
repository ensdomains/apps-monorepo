import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { bignameImage } from './docker.ts'

test('passes both RPC overrides to Compose and falls back when mounted Foundry cannot run', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foundry-shim-'))
  t.after(() => rmSync(dir, { recursive: true }))
  for (const name of ['cast', 'anvil'])
    writeFileSync(join(dir, name), '#!/missing/interpreter\n', { mode: 0o700 })
  writeFileSync(
    join(dir, 'docker'),
    `#!/bin/sh
case "$1" in
 context) echo unix:///fixture ;;
 run) exit 127 ;;
 compose)
   case "$*" in *docker-compose.foundry.yml*) exit 12 ;; esac
   case "$*" in
     *" --wait --wait-timeout 180 anvil") ;;
     *" --wait --wait-timeout 180 upstream-cache"|*" --wait --wait-timeout 180 bigname-runner bigname-api")
       case "$*" in *docker-compose.native.yml*) ;; *) exit 13 ;; esac ;;
     *) exit 14 ;;
   esac
   [ "$SEPOLIA_FORK_URL" = https://private.invalid ] &&
   [ "$BIGNAME_UPSTREAM_RPC_URL" = https://archive.invalid ] &&
   [ "$ANVIL_FORK_URL" = http://upstream-cache:8548 ] ;;
 *) exit 1 ;;
esac`,
    { mode: 0o700 },
  )
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import {up,bignameImage} from './docker.ts'
    const run={id:'test',project:'verify-explorer-test',bignameImage,anvilPort:26601,apiPort:26602,forkBlock:123}
    const signal=new AbortController().signal
    await up(run,signal,'anvil')
    await up({...run,isNative:true},signal,'upstream-cache')
    await up({...run,isNative:true},signal,'bigname-runner','bigname-api')
  `,
    ],
    {
      cwd: import.meta.dirname,
      encoding: 'utf8',
      env: {
        HOME: dir,
        PATH: dir,
        SEPOLIA_FORK_URL: 'https://private.invalid',
        BIGNAME_UPSTREAM_RPC_URL: 'https://archive.invalid',
      },
    },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(
    result.stdout + result.stderr,
    /private.invalid|archive.invalid/,
  )
})

// Compose renders the actual dependency graph without starting containers or pulling images.
function render(
  project,
  label,
  port,
  verify = true,
  path = process.env.PATH,
  native = false,
) {
  const result = spawnSync(
    verify ? '/bin/bash' : 'docker',
    [
      ...(verify
        ? ['runtime/compose.sh', '.', 'docker-compose.verify.yml', project]
        : [
            'compose',
            '--env-file',
            '/dev/null',
            '-p',
            project,
            '-f',
            'docker-compose.yml',
            '--profile',
            'bigname',
          ]),
      'config',
      '--format',
      'json',
      'bigname-runner',
      'bigname-api',
    ],
    {
      cwd: resolve(import.meta.dirname, '..'),
      encoding: 'utf8',
      env: {
        PATH: path,
        VERIFY_NATIVE: native ? '1' : '0',
        HOME: process.env.HOME,
        SEPOLIA_FORK_URL: 'http://example.invalid',
        ...(verify && {
          VERIFY_RUN: 'session',
          VERIFY_LABEL: label,
          BIGNAME_IMAGE: bignameImage,
          VERIFY_ANVIL_PORT: String(port),
          VERIFY_API_PORT: String(port + 1),
          VERIFY_EPOCH_SLOTS: '32',
        }),
      },
    },
  )
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

test('uses local Linux Foundry when both tools are available and falls back without them', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foundry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const docker = spawnSync('/bin/bash', ['-c', 'type -P docker'], {
    encoding: 'utf8',
  }).stdout.trim()
  symlinkSync(docker, join(dir, 'docker'))
  const anvil = () =>
    render('foundry-test', 'verify-chain.run', 26551, true, dir).services.anvil
  symlinkSync(process.execPath, join(dir, 'anvil'))
  assert.match(anvil().image, /^ghcr.io\/foundry-rs\/foundry@/)
  symlinkSync(process.execPath, join(dir, 'cast'))
  const service = anvil()
  if (process.platform !== 'linux')
    return assert.match(service.image, /^ghcr.io\/foundry-rs\/foundry@/)
  assert.equal(service.image, bignameImage)
  for (const tool of ['anvil', 'cast']) {
    const mount = service.volumes.find(
      (v) => v.target === `/usr/local/bin/${tool}`,
    )
    assert.equal(mount.source, join(dir, tool))
    assert.equal(mount.read_only, true)
  }
})

test('native forks route both indexer services to the host without starting container Anvil', () => {
  const { services } = render(
    'native',
    'verify-chain.run',
    26551,
    true,
    process.env.PATH,
    true,
  )
  assert.equal(services.anvil, undefined)
  for (const name of ['bigname-runner', 'bigname-rpc']) {
    assert.equal(
      services[name].environment.ANVIL_RPC_URL,
      'http://host.docker.internal:26551',
    )
  }
  const [binding] = services['upstream-cache'].ports
  assert.equal(binding.host_ip, '127.0.0.1')
  assert.equal(binding.target, 8548)
  assert.equal(binding.published, undefined)
})

test('ordinary E2E retains its deep rewind window and shared network', () => {
  const config = render('shared', '', 0, false)
  const { command } = config.services.anvil
  assert.equal(config.services.anvil.healthcheck.start_period, '20s')
  assert.equal(command[command.indexOf('--slots-in-an-epoch') + 1], '1024')
  assert.equal(config.networks.e2e.name, 'ens-e2e')
  assert.equal(
    config.services['bigname-runner'].environment.BIGNAME_START,
    'fork',
  )
})

for (const [label, port] of [
  ['verify-chain.run', 26551],
  ['verify-explorer.run', 26601],
]) {
  test(`isolates the ${label} fork`, async (t) => {
    const project = `fork-${port}`
    const config = render(project, label, port)
    const { command } = config.services.anvil
    // Compose aborts --wait as soon as Docker reports unhealthy.
    assert.equal(config.services.anvil.healthcheck.start_period, '3m0s')
    assert.equal(command[command.indexOf('--slots-in-an-epoch') + 1], '32')
    assert.equal(
      config.services['bigname-runner'].environment.BIGNAME_START,
      'ensv2',
    )
    await t.test('only the private RPC and API publish ports', () => {
      const ports = Object.values(config.services).flatMap(
        (service) => service.ports ?? [],
      )
      assert.deepEqual(
        ports.map((p) => `${p.host_ip}:${p.published}:${p.target}`).sort(),
        [`127.0.0.1:${port}:8545`, `127.0.0.1:${port + 1}:3000`],
      )
    })
    for (const service of Object.values(config.services)) {
      assert.equal(service.labels[label], 'session')
      assert.equal(service.pull_policy, 'never')
    }
    for (const group of [config.volumes, config.networks]) {
      for (const [name, resource] of Object.entries(group)) {
        assert.equal(resource.name, `${project}_${name}`)
        assert.equal(resource.labels[label], 'session')
      }
    }
  })
}
