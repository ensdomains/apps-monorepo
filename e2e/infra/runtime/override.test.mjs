import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { bignameImage } from './build-bigname-image.ts'
import { validateProject } from './validate.ts'

// Compose renders the actual dependency graph without starting containers or pulling images.
function render(project, label, port, verify = true) {
  const result = spawnSync(
    'docker',
    [
      'compose',
      '--env-file',
      '/dev/null',
      '-p',
      project,
      '-f',
      'docker-compose.yml',
      ...(verify ? ['-f', 'docker-compose.verify.yml'] : []),
      '--profile',
      'bigname',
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
        PATH: process.env.PATH,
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

test('ordinary E2E retains its deep rewind window and shared network', () => {
  const config = render('shared', '', 0, false)
  const { command } = config.services.anvil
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
  test(`isolates the ${label} fork and its published ports`, () => {
    const project = `fork-${port}`
    const config = render(project, label, port)
    validateProject(
      config,
      {
        id: 'session',
        project,
        anvilPort: port,
        apiPort: port + 1,
        bignameImage,
      },
      resolve(import.meta.dirname, '..'),
      label,
    )
    const { command } = config.services.anvil
    assert.equal(command[command.indexOf('--slots-in-an-epoch') + 1], '32')
    assert.equal(
      config.services['bigname-runner'].environment.BIGNAME_START,
      'ensv2',
    )
    assert.deepEqual(
      Object.values(config.services)
        .flatMap((service) =>
          (service.ports ?? []).map(
            (p) => `${p.host_ip}:${p.published}:${p.target}`,
          ),
        )
        .sort(),
      [`127.0.0.1:${port}:8545`, `127.0.0.1:${port + 1}:3000`],
    )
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
