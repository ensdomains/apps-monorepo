import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it, test } from 'node:test'
import { fundedAccounts } from './seed.ts'

test('native status recognizes the same session through a symlinked temp root', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'native-path-')))
  t.after(() => rmSync(dir, { recursive: true }))
  const home = join(dir, 'native-foundry')
  mkdirSync(home)
  symlinkSync(dir, join(dir, 'alias'))
  writeFileSync(join(home, 'pid'), '12345\n')
  for (const [name, output] of Object.entries({
    ps: `anvil --fork-url http://127.0.0.1:1234 --port 26551 --cache-path ${home}`,
    lsof: '',
    cast: '11155111',
  }))
    writeFileSync(join(dir, name), `#!/bin/sh\necho '${output}'\n`, {
      mode: 0o700,
    })
  const result = spawnSync(
    '/bin/bash',
    [
      join(import.meta.dirname, 'native.sh'),
      'status',
      join(dir, 'alias'),
      '26551',
    ],
    { encoding: 'utf8', env: { PATH: dir } },
  )
  assert.equal(result.status, 0, result.stderr)
})

test('native cleanup refuses a reused pid and leaves the other process running', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'native-fork-'))
  const other = spawn(process.execPath, ['-e', 'process.stdin.resume()'])
  t.after(() => {
    other.kill()
    rmSync(dir, { recursive: true })
  })
  mkdirSync(join(dir, 'native-foundry'))
  writeFileSync(join(dir, 'native-foundry/pid'), `${other.pid}\n`)
  const stop = spawnSync(
    '/bin/bash',
    [join(import.meta.dirname, 'native.sh'), 'stop', dir, '26551'],
    { encoding: 'utf8' },
  )
  assert.equal(stop.status, 1)
  assert.match(stop.stderr, /ownership mismatch/)
  assert.equal(process.kill(other.pid, 0), true)
})

test('only the requested unlocked accounts are prepared for each app', () => {
  const accounts = ['a', 'b', 'c', 'd', 'e']
  assert.deepEqual(fundedAccounts(accounts, 2), ['a', 'b'])
  assert.deepEqual(fundedAccounts(accounts, 4), ['a', 'b', 'c', 'd'])
  assert.throws(() => fundedAccounts(['a', 'b'], 4), /unlocked/)
})

import { checkDeployment } from './deployment.ts'
import { bignameImage, matchesBignameImage } from './docker.ts'

const id = 'm0-20261220T120000Z-abcd'
const run = {
  id,
  project: `verify-chain-${id.toLowerCase()}`,
  anvilPort: 26551,
  apiPort: 26552,
  bignameImage,
  engineId: 'test-engine',
  chainId: 11155111,
  status: 'ready',
}

const revision = '1f7eeebc7942637361aa781738bb8f2b5f5bbddd'
const current = {
  ensRegistry: { address: '0x8883AD83d864B980E4E59616064435a3E4e13Da0' },
  ensEthRegistrar: { address: '0xCb652D346b20CddECcae9083Bcf4B3A0a7999E4c' },
}

test('the private fork and every ENSjs consumer must use the indexed Sepolia deployment', () => {
  const projects = {
    'apps/manager': current,
    'packages/config': current,
    'packages/smart-account': current,
    e2e: current,
  }
  assert.equal(checkDeployment(12_287_880, projects), current)
  assert.throws(() => checkDeployment(12_125_900, projects), /fork block/)
  for (const project of Object.keys(projects)) {
    for (const name of ['ensRegistry', 'ensEthRegistrar']) {
      const mismatched = { ...current, [name]: { address: 'other' } }
      assert.throws(
        () =>
          checkDeployment(12_287_880, { ...projects, [project]: mismatched }),
        (error) =>
          error.message.includes(project) && error.message.includes('ENSjs'),
      )
    }
  }
})

test('the indexer starts below the December deployment', () => {
  const infra = resolve(import.meta.dirname, '..')
  const fork = Number(readFileSync(join(infra, 'fork-block'), 'utf8'))
  const root = mkdtempSync(join(tmpdir(), 'chain-start-'))
  try {
    // The launcher mines two epochs before the indexer starts, so the finalized block is the fork block.
    writeFileSync(
      join(root, 'curl'),
      `#!/bin/sh
case "$*" in
  *anvil_nodeInfo*) echo '{"result":{"forkConfig":{"forkBlockNumber":${fork}}}}' ;;
  *finalized*) echo '{"result":{"number":"0x${fork.toString(16)}"}}' ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o700 },
    )
    writeFileSync(
      join(root, 'phase-runner'),
      '#!/bin/sh\necho "$BIGNAME_PHASE_RUNNER_SOURCES"\n',
      { mode: 0o700 },
    )
    const result = spawnSync('/bin/sh', [join(infra, 'bigname/runner.sh')], {
      env: { BIGNAME_START: 'ensv2', PATH: `${root}:/usr/bin:/bin` },
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    // The December root registry is at 12,287,094. The runner documents its start just below it.
    assert.match(result.stdout, /:ethereum_head:12287080=SOURCE_RPC_URL$/m)
  } finally {
    rmSync(root, { recursive: true })
  }
})

test('Compose handles configuration errors and the launcher cleans up a failed start', () => {
  const state = fixture()
  try {
    writeFileSync(join(state.root, 'clean'), '')
    writeFileSync(join(state.root, 'done'), '')
    writeFileSync(
      join(state.root, 'image'),
      `${JSON.stringify({ 'verify-explorer.bigname-commit': revision })}\n`,
    )
    assert.match(
      state.invoke('up', '26551', '26552').stderr,
      /Compose could not start/,
    )
    assert.equal(
      JSON.parse(readFileSync(state.manifest, 'utf8')).status,
      'stopped',
    )
    assert.doesNotMatch(state.calls(), / config |^image inspect .*foundry/m)
  } finally {
    state.dispose()
  }
})

function fixture({ isolated = false, env = {} } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chain-test-')))
  const scripts = resolve(
    isolated ? root : resolve(import.meta.dirname, '../../..'),
    '.agents/skills/verify-manager/scripts',
  )
  const directory = join(root, 'instances', id)
  const slot = join(root, 'slots/0')
  const manifest = join(directory, 'chain.json')
  const owner = join(slot, 'owner')
  const calls = join(root, 'commands')
  mkdirSync(directory, { recursive: true })
  mkdirSync(slot, { recursive: true })
  writeFileSync(
    owner,
    `pid=1\ninstance=${id}\nworktree=${resolve(scripts, '../../../..')}\n`,
  )
  writeFileSync(calls, '')
  // Restrict PATH to this fixture and use an absolute Node executable.
  writeFileSync(
    join(root, 'docker'),
    `#!/bin/sh
echo "$*" >> "$HOME/commands"
if [ "$1" != context ] && { [ "$DOCKER_HOST" != unix:///example.sock ] || [ -n "$DOCKER_CONTEXT" ]; }; then exit 77; fi
case "$1 $2" in
  'compose --env-file')
    case "$*" in
      *" down "*)
        if [ -f "$HOME/switched" ]; then
          case "$*" in *" -f "*) exit 0 ;; esac
          [ -f "$PWD/compose.yaml" ] || exit 1
        fi
        [ ! -f "$HOME/fail-down" ] || exit 1
        [ -f "$HOME/remain" ] || echo done > "$HOME/done" ;;
      *) [ -f "$HOME/start" ] ;;
    esac ;;
  'context inspect') if [ "$DOCKER_CONTEXT" = remote ]; then echo tcp://invalid; else echo unix:///example.sock; fi ;;
  'info --format') echo test-engine ;;
  'info ') exit 0 ;;
  'image inspect')
    [ -f "$HOME/image" ] || exit 1
    while read -r line; do echo "$line"; done < "$HOME/image" ;;
  'volume ls'|'network ls')
    case "$*" in
      *name=*) if [ -f "$HOME/$1" ]; then read -r name < "$HOME/$1"; echo "$name"; fi; exit 0 ;;
    esac
    [ "$1" = network ] && exit 0
    [ -f "$HOME/clean" ] && exit 0
    echo '["other","another-run"]' ;;
  'container ls')
    case "$*" in
      *name=*) [ ! -f "$HOME/container" ] || echo "${run.project}-anvil-1" ;;
      *HealthStatus*) [ -f "$HOME/start" ] ;;
      *) [ -f "$HOME/done" ] || echo '["owned","${id}"]' ;;
    esac ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o700 },
  )
  const invoke = (action, ...args) =>
    spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
        import {managerFork} from '${resolve(scripts, '../../../verify/manager.ts')}'
        const [action,dir,anvil]=process.argv.slice(1)
        await managerFork(action,dir,new AbortController().signal,Number(anvil)-1)
      `,
        action,
        directory,
        ...args,
      ],
      {
        cwd: root,
        env: {
          VERIFY_MANAGER_STATE_ROOT: root,
          PATH: root,
          HOME: root,
          ...env,
        },
        encoding: 'utf8',
      },
    )
  return {
    invoke,
    owner,
    manifest,
    root,
    calls: () => readFileSync(calls, 'utf8'),
    dispose: () => rmSync(root, { recursive: true }),
  }
}

test('up rejects an incompatible checkout before starting Compose', () => {
  const state = fixture({ isolated: true })
  try {
    const scripts = join(state.root, 'e2e/infra/runtime')
    mkdirSync(scripts, { recursive: true })
    for (const file of ['compose.sh', 'native.sh'])
      copyFileSync(join(import.meta.dirname, file), join(scripts, file))
    const adapter = '.agents/skills/verify-manager/scripts'
    mkdirSync(join(state.root, adapter), { recursive: true })
    mkdirSync(join(state.root, '.agents/verify'), { recursive: true })
    for (const file of [
      `${adapter}/config.ts`,
      '.agents/verify/manager.ts',
      '.agents/verify/session.ts',
    ]) {
      copyFileSync(
        resolve(import.meta.dirname, '../../..', file),
        join(state.root, file),
      )
    }
    for (const file of ['seed', 'fork', 'docker', 'deployment']) {
      copyFileSync(
        join(import.meta.dirname, `${file}.ts`),
        join(scripts, `${file}.ts`),
      )
    }
    const workspace = resolve(import.meta.dirname, '../..')
    symlinkSync(
      join(workspace, 'helpers'),
      join(state.root, 'e2e/helpers'),
      'dir',
    )
    mkdirSync(join(state.root, 'e2e/node_modules'), { recursive: true })
    symlinkSync(
      join(workspace, 'node_modules/viem'),
      join(state.root, 'e2e/node_modules/viem'),
      'dir',
    )
    const install = (project, contracts) => {
      const directory = join(
        state.root,
        project,
        'node_modules/@ensdomains/ensjs',
      )
      mkdirSync(directory, { recursive: true })
      writeFileSync(
        join(directory, 'chain.js'),
        `exports.supportedL1Chains = {sepolia: 11155111}; exports.ensL1Contracts = {11155111: ${JSON.stringify(contracts)}}`,
      )
    }
    install('', current)
    install('apps/manager', {})
    mkdirSync(join(state.root, 'e2e/infra'), { recursive: true })
    const fork = join(state.root, 'e2e/infra/fork-block')
    writeFileSync(
      join(state.root, 'image'),
      `${JSON.stringify({ 'verify-explorer.bigname-commit': revision })}\n`,
    )
    const launch = () => state.invoke('up', '26551', '26552')
    writeFileSync(fork, '12125900')
    assert.match(launch().stderr, /fork block/)
    writeFileSync(fork, '12287880')
    assert.match(launch().stderr, /ENSjs in apps\/manager/)
    assert.doesNotMatch(state.calls(), /^compose /m)
    assert.equal(existsSync(state.manifest), false)
    install('apps/manager', current)
    for (const flag of ['clean', 'done', 'start'])
      writeFileSync(join(state.root, flag), '')
    assert.match(launch().stderr, /Expected one private anvil container/)
    assert.match(
      state.calls(),
      /^compose .* up -d --no-build --pull never .*--wait --wait-timeout 180 anvil$/m,
    )
    assert.doesNotMatch(state.calls(), /^(pull|build) /m)
  } finally {
    state.dispose()
  }
})

describe('shared bigname image cache', () => {
  const commit = revision
  const label = { 'verify-explorer.bigname-commit': commit }

  it('requires an image with labels', () => {
    assert.equal(matchesBignameImage(null), false)
  })

  it('accepts the tested source alongside base image labels', () => {
    assert.equal(
      matchesBignameImage({
        'org.opencontainers.image.version': '24.04',
        ...label,
      }),
      true,
    )
  })

  for (const [reason, labels] of [
    ['missing source label', {}],
    [
      'different commit with the same tag prefix',
      { 'verify-explorer.bigname-commit': `${commit.slice(0, -1)}0` },
    ],
    ['extra build input', { ...label, 'verify-explorer.bigname-extra': 'abc' }],
  ]) {
    it(`refuses an image with ${reason}`, () => {
      assert.equal(matchesBignameImage(labels), false)
    })
  }
})

test('Compose builds the revision accepted by both launchers', () => {
  const result = spawnSync(
    'docker',
    [
      'compose',
      '-f',
      'docker-compose.bigname.yml',
      'config',
      '--format',
      'json',
    ],
    { cwd: resolve(import.meta.dirname, '..'), encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
  const { image, build } = JSON.parse(result.stdout).services.bigname
  assert.equal(image, bignameImage)
  assert.equal(
    build.context,
    `https://github.com/ensdomains/bigname.git#${revision}`,
  )
  assert.equal(build.args.BIGNAME_BUILD_SHA, revision.slice(0, 12))
  assert.equal(matchesBignameImage(build.labels), true)
})

test('startup refuses a patched build before starting any service', () => {
  const state = fixture()
  try {
    writeFileSync(
      join(state.root, 'image'),
      `${JSON.stringify({
        'verify-explorer.bigname-commit': revision,
        'verify-explorer.bigname-patch-sha256': 'abc',
      })}\n`,
    )
    const result = state.invoke('up', '26551', '26552')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Unexpected bigname build labels/)
    assert.doesNotMatch(state.calls(), /^(build|tag|pull|compose) /m)
  } finally {
    state.dispose()
  }
})

test('startup rejects daemon overrides before invoking Docker', () => {
  for (const key of ['DOCKER_HOST', 'DOCKER_CONFIG']) {
    const state = fixture({ env: { [key]: 'override' } })
    try {
      const result = state.invoke('up', '26551', '26552')
      assert.equal(result.status, 1)
      assert.match(result.stderr, /overrides/)
      assert.equal(state.calls(), '')
    } finally {
      state.dispose()
    }
  }
})

test('a remote Docker context stops startup before contacting the engine', () => {
  const state = fixture({ env: { DOCKER_CONTEXT: 'remote' } })
  try {
    const result = state.invoke('up', '26551', '26552')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /local Docker socket/)
    assert.match(state.calls().trim(), /^context inspect [^\n]+$/)
  } finally {
    state.dispose()
  }
})

test('wrong ports and stale owners fail before any Docker command', () => {
  const state = fixture()
  try {
    assert.match(
      state.invoke('up', '26555', '26556').stderr,
      /Ports do not match/,
    )
    writeFileSync(state.owner, 'instance=other')
    assert.match(state.invoke('down').stderr, /another run/)
    assert.equal(state.calls(), '')
  } finally {
    state.dispose()
  }
})

test('a missing image reports the manual build without launching or creating a manifest', () => {
  const state = fixture()
  try {
    const result = state.invoke('up', '26551', '26552')
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /docker compose -f e2e\/infra\/docker-compose\.bigname\.yml build/,
    )
    assert.match(state.calls(), /image inspect/)
    assert.doesNotMatch(state.calls(), /build|pull|compose/)
    assert.equal(existsSync(state.manifest), false)
    assert.equal(state.invoke('down').status, 0)
  } finally {
    state.dispose()
  }
})

for (const [kind, resource] of [
  ['container', 'anvil'],
  ['volume', 'bigname-data'],
  ['network', 'e2e'],
]) {
  test(`refuses an occupied ${kind} name outside Compose ownership`, (t) => {
    const state = fixture()
    t.after(state.dispose)
    writeFileSync(join(state.root, kind), `${run.project}_${resource}\n`)
    for (const flag of ['clean', 'done', 'start'])
      writeFileSync(join(state.root, flag), '')
    writeFileSync(
      join(state.root, 'image'),
      `${JSON.stringify({ 'verify-explorer.bigname-commit': revision })}\n`,
    )
    assert.match(state.invoke('up', '26551', '26552').stderr, /occupied/)
    assert.equal(existsSync(state.manifest), false)
    if (kind !== 'container') {
      writeFileSync(state.manifest, JSON.stringify(run))
      assert.match(state.invoke('down').stderr, /occupied/)
    }
    assert.doesNotMatch(state.calls(), / (up|down) /)
  })
}

test('tears down by project name after an unrelated Compose file replaces the original', (t) => {
  const state = fixture()
  t.after(state.dispose)
  writeFileSync(join(state.root, 'compose.yaml'), 'services: [invalid')
  writeFileSync(state.manifest, JSON.stringify(run))
  for (const flag of ['clean', 'switched'])
    writeFileSync(join(state.root, flag), '')
  const result = state.invoke('down')
  assert.equal(result.status, 0, result.stderr)
  assert.equal(
    JSON.parse(readFileSync(state.manifest, 'utf8')).status,
    'stopped',
  )
})

for (const flag of ['fail-down', 'remain']) {
  test(`keeps teardown retryable after ${flag}`, (t) => {
    const state = fixture()
    t.after(state.dispose)
    writeFileSync(state.manifest, JSON.stringify(run))
    writeFileSync(join(state.root, 'clean'), '')
    writeFileSync(join(state.root, flag), '')
    assert.equal(state.invoke('down').status, 1)
    assert.equal(
      JSON.parse(readFileSync(state.manifest, 'utf8')).status,
      'ready',
    )
    rmSync(join(state.root, flag))
    assert.equal(state.invoke('down').status, 0)
  })
}

test('cleanup rejects a forged project, a changed engine and a foreign volume before removing containers', () => {
  const state = fixture()
  try {
    for (const [change, expected] of [
      [{ project: 'other' }, /manifest/],
      [{ engineId: 'other' }, /engine changed/],
      [{}, /Foreign volume/],
    ]) {
      writeFileSync(state.manifest, JSON.stringify({ ...run, ...change }))
      assert.match(state.invoke('down').stderr, expected)
      assert.equal(state.invoke('status').status, 1)
    }
    assert.doesNotMatch(state.calls(), / (rm|down) /)
    assert.equal(
      JSON.parse(readFileSync(state.manifest, 'utf8')).status,
      'ready',
    )
  } finally {
    state.dispose()
  }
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
  } finally {
    state.dispose()
  }
})

test('down removes the native cache after a failed launch without a pid', (t) => {
  const state = fixture()
  t.after(state.dispose)
  const home = join(state.manifest, '..', 'native-foundry')
  mkdirSync(home)
  writeFileSync(join(home, 'anvil.log'), '')
  writeFileSync(
    state.manifest,
    JSON.stringify({ ...run, native: true, status: 'starting' }),
  )
  writeFileSync(join(state.root, 'clean'), '')
  const result = state.invoke('down')
  assert.equal(result.status, 0, result.stderr)
  assert.equal(existsSync(home), false)
})

test('down removes only owned objects, confirms empty state and tolerates a retry', () => {
  const state = fixture()
  try {
    writeFileSync(state.manifest, JSON.stringify(run))
    writeFileSync(join(state.root, 'clean'), '')
    assert.equal(state.invoke('down').status, 0)
    assert.equal(state.invoke('down').status, 0)
    assert.equal(
      state
        .calls()
        .split('\n')
        .filter((line) => line.startsWith('context inspect')).length,
      1,
    )
    const teardown = state
      .calls()
      .split('\n')
      .filter((line) => line.includes(' down '))
    assert.equal(teardown.length, 1)
    assert.ok(teardown[0].includes(`-p ${run.project} `))
    assert.match(teardown[0], / down --volumes$/)
    assert.doesNotMatch(state.calls(), / rm /)
    assert.equal(
      JSON.parse(readFileSync(state.manifest, 'utf8')).status,
      'stopped',
    )
  } finally {
    state.dispose()
  }
})
