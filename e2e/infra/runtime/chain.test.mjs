import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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
import { test } from 'node:test'
import { anvilResult, fundedAccounts } from './anvil.ts'

test('only the requested unlocked accounts are prepared for each app', () => {
  const accounts = ['a', 'b', 'c', 'd', 'e']
  assert.deepEqual(fundedAccounts(accounts, 2), ['a', 'b'])
  assert.deepEqual(fundedAccounts(accounts, 4), ['a', 'b', 'c', 'd'])
  assert.throws(() => fundedAccounts(['a', 'b'], 4), /unlocked/)
})

import { bignameImage } from './build-bigname-image.ts'
import { checkDeployment } from './deployment.ts'
import { validateProject } from './validate.ts'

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

test('Anvil setters can acknowledge with null while reads must produce a value', () => {
  for (const method of [
    'evm_setNextBlockTimestamp',
    'anvil_mine',
    'anvil_setCode',
    'anvil_setBalance',
  ]) {
    assert.equal(anvilResult(method, { result: null }), null)
    assert.throws(() => anvilResult(method, {}), /missing result/)
  }
  assert.throws(
    () => anvilResult('eth_getBlockByNumber', { result: null }),
    /fork.*eth_getBlockByNumber.*null result/,
  )
  assert.equal(anvilResult('eth_blockNumber', { result: '0x1' }), '0x1')
})

test('Anvil failures report only the stage, known method and normalized JSON-RPC code', () => {
  for (const [code, display] of [
    [-32602, '-32602'],
    [12345678, 'unknown'],
    ['UNEXPECTED_VALUE', 'unknown'],
  ]) {
    const error = {
      code,
      message: 'UNEXPECTED_VALUE',
      data: 'UNEXPECTED_VALUE',
    }
    assert.throws(
      () => anvilResult('anvil_setBalance', { error, result: null }),
      {
        message: `Anvil wallet anvil_setBalance failed (RPC code ${display}).`,
      },
    )
  }
  assert.throws(() => anvilResult('UNEXPECTED_METHOD', {}), {
    message: 'Unknown Anvil method.',
  })
})

function stack() {
  const labels = { 'verify-chain.run': id }
  const service = {
    image: 'local',
    networks: { e2e: {} },
    labels,
    pull_policy: 'never',
  }
  const binding = (published, target) => [
    {
      host_ip: '127.0.0.1',
      published: String(published),
      target,
      protocol: 'tcp',
    },
  ]
  const indexer = { ...service, image: bignameImage }
  return {
    volumes: {
      'bigname-data': { name: `${run.project}_bigname-data`, labels },
    },
    networks: { e2e: { name: `${run.project}_e2e`, labels } },
    services: {
      'upstream-cache': service,
      'anvil-cache-init': service,
      anvil: {
        ...service,
        image: 'foundry',
        command: ['--slots-in-an-epoch', '32'],
        ports: binding(run.anvilPort, 8545),
      },
      'bigname-postgres': {
        ...service,
        volumes: [{ type: 'volume', source: 'bigname-data' }],
      },
      'bigname-init': indexer,
      'bigname-roles': service,
      'bigname-rpc': service,
      'bigname-runner': {
        ...indexer,
        environment: {
          BIGNAME_START: 'ensv2',
          BIGNAME_DEV_ALLOW_SEPOLIA_START: '1',
        },
      },
      'bigname-api': { ...indexer, ports: binding(run.apiPort, 3000) },
    },
  }
}

test('only the private RPC and API publish ports, and the source model stays intact', () => {
  const source = stack()
  validateProject(source, run, '/infra')
  const project = source
  assert.deepEqual(source, stack())
  assert.equal(project.services.unrelated, undefined)
  assert.deepEqual(
    Object.values(project.services).flatMap((service) =>
      (service.ports ?? []).map(
        (p) => `${p.host_ip}:${p.published}:${p.target}`,
      ),
    ),
    ['127.0.0.1:26551:8545', '127.0.0.1:26552:3000'],
  )
  assert.deepEqual(project.services.anvil.command, [
    '--slots-in-an-epoch',
    '32',
  ])
  assert.equal(project.services.anvil.image, 'foundry')
  assert.equal(
    project.services['bigname-runner'].environment
      .BIGNAME_DEV_ALLOW_SEPOLIA_START,
    '1',
  )
  assert.equal(
    project.volumes['bigname-data'].name,
    `${run.project}_bigname-data`,
  )
  for (const service of Object.values(project.services))
    assert.equal(service.pull_policy, 'never')
  for (const group of [project.services, project.networks, project.volumes]) {
    for (const resource of Object.values(group))
      assert.equal(resource.labels['verify-chain.run'], id)
  }
  const foreign = stack()
  foreign.networks.e2e.name = 'ens-e2e'
  assert.throws(
    () => validateProject(foreign, run, '/infra'),
    /shared Docker resource/,
  )
  const exposed = stack()
  exposed.services.anvil.ports[0].host_ip = '0.0.0.0'
  assert.throws(() => validateProject(exposed, run, '/infra'), /port binding/)
  assert.throws(
    () =>
      validateProject(
        { ...source, services: { ...source.services, unrelated: {} } },
        run,
        '/infra',
      ),
    /service count/,
  )
})

test('the indexer starts below the December deployment', () => {
  const source = stack()
  source.services['bigname-runner'].environment = {
    BIGNAME_START: 'ensv2',
    BIGNAME_DEV_ALLOW_SEPOLIA_START: '1',
    ANVIL_SLOTS_IN_AN_EPOCH: '1024',
  }
  validateProject(source, run, '/infra')
  const runner = source.services['bigname-runner']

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
      env: { ...runner.environment, PATH: `${root}:/usr/bin:/bin` },
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    // The December root registry is at 12,287,094. The runner documents its start just below it.
    assert.match(result.stdout, /:ethereum_head:12287080=SOURCE_RPC_URL$/m)
  } finally {
    rmSync(root, { recursive: true })
  }
})

test('a changed epoch or an unreviewed bind mount stops launch', () => {
  const source = stack()
  source.services.anvil.command = ['--slots-in-an-epoch', '64']
  assert.throws(() => validateProject(source, run, '/infra'), /epoch/)
  source.services.anvil.volumes = [{ type: 'bind', source: '/unrelated' }]
  assert.throws(() => validateProject(source, run, '/infra'), /mount/)
})

function fixture({ isolated = false } = {}) {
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
  'compose --env-file') [ -f "$HOME/compose.json" ] || exit 1
    while read -r line; do echo "$line"; done < "$HOME/compose.json" ;;
  'context inspect') if [ "$DOCKER_CONTEXT" = remote ]; then echo tcp://invalid; else echo unix:///example.sock; fi ;;
  'info --format') echo test-engine ;;
  'info ') exit 0 ;;
  'image inspect') case "$*" in *foundry*) [ -f "$HOME/foundry" ] || exit 1 ;; esac
    [ -f "$HOME/image" ] || exit 1
    while read -r line; do echo "$line"; done < "$HOME/image" ;;
  'build --builder') echo local-image > "$5" ;;
  'run --rm')
    case "$*" in
      *BIGNAME_DEV_ALLOW_SEPOLIA_START=1*) [ -f "$HOME/override" ] || echo dev_sepolia_start_allowed ;;
      *) [ -f "$HOME/default" ] || echo 'Sepolia intake must start at block zero' ;;
    esac
    exit 1 ;;
  'tag local-image') exit 0 ;;
  'volume ls') [ -f "$HOME/clean" ] && exit 0
    case "$*" in *verify-chain.run*) exit 0 ;; *) echo other ;; esac ;;
  'container ls') [ -f "$HOME/done" ] || echo owned ;;
  'container rm') echo done > "$HOME/done" ;;
  'network ls') exit 0 ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o700 },
  )
  const invoke = (action, ...args) =>
    spawnSync(
      process.execPath,
      [join(scripts, 'chain.ts'), action, directory, ...args],
      {
        env: { VERIFY_MANAGER_STATE_ROOT: root, PATH: root, HOME: root },
        encoding: 'utf8',
      },
    )
  const build = (overrides) =>
    spawnSync(
      process.execPath,
      [join(import.meta.dirname, 'build-bigname-image.ts')],
      {
        env: { PATH: root, HOME: root, TMPDIR: root, ...overrides },
        encoding: 'utf8',
        timeout: 5000,
      },
    )
  return {
    invoke,
    build,
    owner,
    manifest,
    root,
    calls: () => readFileSync(calls, 'utf8'),
    dispose: () => rmSync(root, { recursive: true }),
  }
}

test('up rejects an incompatible checkout before rendering Compose', () => {
  const state = fixture({ isolated: true })
  try {
    const scripts = join(state.root, 'e2e/infra/runtime')
    mkdirSync(scripts, { recursive: true })
    const adapter = '.agents/skills/verify-manager/scripts'
    mkdirSync(join(state.root, adapter), { recursive: true })
    copyFileSync(
      resolve(import.meta.dirname, '../../..', adapter, 'chain.ts'),
      join(state.root, adapter, 'chain.ts'),
    )
    for (const file of [
      'anvil',
      'build-bigname-image',
      'chain',
      'docker',
      'validate',
      'deployment',
    ]) {
      copyFileSync(
        join(import.meta.dirname, `${file}.ts`),
        join(scripts, `${file}.ts`),
      )
    }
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
      `"${revision}"\nverify-explorer.bigname-commit\n`,
    )
    const launch = () => state.invoke('up', '26551', '26552')
    writeFileSync(fork, '12125900')
    assert.match(launch().stderr, /fork block/)
    writeFileSync(fork, '12287880')
    assert.match(launch().stderr, /ENSjs in apps\/manager/)
    assert.doesNotMatch(state.calls(), /^compose /m)
    assert.equal(existsSync(state.manifest), false)
    install('apps/manager', current)
    assert.match(launch().stderr, /Cannot render the test stack/)
    assert.match(state.calls(), /^compose .* config /m)
    writeFileSync(
      join(state.root, 'compose.json'),
      `${JSON.stringify(stack())}\n`,
    )
    writeFileSync(join(state.root, 'clean'), '')
    assert.match(
      launch().stderr,
      /image foundry is missing.*docker pull foundry/,
    )
    assert.equal(existsSync(state.manifest), false)
    // With every image present, Compose starts the stack without a pull or a build.
    for (const flag of ['foundry', 'done'])
      writeFileSync(join(state.root, flag), '')
    assert.match(launch().stderr, /Expected one private anvil container/)
    assert.match(
      state.calls(),
      /^compose .* up -d --no-build --pull never .*anvil$/m,
    )
    assert.doesNotMatch(state.calls(), /^(pull|build) /m)
  } finally {
    state.dispose()
  }
})

test('a fresh build fetches the pinned source and tags only after both switch checks', () => {
  for (const failure of ['default', 'override', 'none']) {
    const state = fixture()
    try {
      writeFileSync(join(state.root, failure), '')
      writeFileSync(
        join(state.root, 'git'),
        `#!/bin/sh
echo "$*" >> "$PATH/commands"
case "$*" in
  init*|*fetch*|*checkout*) exit 0 ;;
  *rev-parse*) echo ${revision} ;;
  *) exit 1 ;;
esac
`,
        { mode: 0o700 },
      )
      const result = state.build()
      const calls = state.calls()
      assert.ok(
        calls.includes(
          `fetch --depth=1 https://github.com/ensdomains/bigname.git ${revision}`,
        ),
      )
      assert.doesNotMatch(calls, / apply /)
      assert.ok(
        calls.includes(
          `--build-arg BIGNAME_BUILD_SHA=${revision.slice(0, 12)} --label verify-explorer.bigname-commit=${revision}`,
        ),
      )
      if (failure === 'none') {
        assert.equal(result.status, 0)
        assert.equal(calls.match(/^run /gm).length, 2)
        assert.equal(
          calls.trim().split('\n').at(-1),
          `tag local-image ${bignameImage}`,
        )
      } else {
        assert.equal(result.status, 1)
        assert.match(result.stderr, /failed its switch check/)
        assert.doesNotMatch(calls, /^tag /m)
      }
    } finally {
      state.dispose()
    }
  }
})

test('the builder reuses only the unpatched image for the full pinned revision', () => {
  const state = fixture()
  try {
    const labels = [
      'org.opencontainers.image.version',
      'verify-explorer.bigname-commit',
    ]
    const image = join(state.root, 'image')
    const linked = join(state.root, 'linked')
    symlinkSync(import.meta.dirname, linked)
    const build = (source, keys) => {
      writeFileSync(image, [JSON.stringify(source), ...keys, ''].join('\n'))
      return state.build()
    }
    const cached = build(revision, labels)
    assert.equal(cached.status, 0)
    assert.equal(
      cached.stdout.trim(),
      `IMAGE=bigname:verify-explorer-${revision.slice(0, 12)}`,
    )
    const throughLink = spawnSync(
      process.execPath,
      [join(linked, 'build-bigname-image.ts')],
      {
        env: { PATH: state.root, HOME: state.root },
        encoding: 'utf8',
      },
    )
    assert.equal(throughLink.stdout, cached.stdout)
    for (const [source, keys] of [
      ['', []],
      [`${revision.slice(0, 12)}${'0'.repeat(28)}`, labels],
      [revision, [...labels, 'verify-explorer.bigname-patch-sha256']],
      [revision, [...labels, 'verify-explorer.bigname-extra']],
    ]) {
      const result = build(source, keys)
      assert.equal(result.status, 1)
      assert.match(result.stderr, /Unexpected bigname build labels/)
    }
    assert.match(
      state.calls(),
      /image inspect .*verify-explorer\.bigname-commit.*range .*\.Config\.Labels/,
    )
    assert.doesNotMatch(state.calls(), /^(build|tag|pull) /m)
  } finally {
    state.dispose()
  }
})

test('manual builds reject daemon and builder overrides before invoking Docker', () => {
  const state = fixture()
  try {
    for (const key of [
      'DOCKER_HOST',
      'DOCKER_CONFIG',
      'BUILDX_BUILDER',
      'BUILDX_CONFIG',
      'BUILDKIT_HOST',
    ]) {
      const result = state.build({ [key]: 'override' })
      assert.equal(result.status, 1)
      assert.match(result.stderr, /overrides/)
    }
    assert.equal(state.calls(), '')
  } finally {
    state.dispose()
  }
})

test('a remote Docker context stops the manual build before contacting the engine', () => {
  const state = fixture()
  try {
    const result = state.build({ DOCKER_CONTEXT: 'remote' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /local Docker socket/)
    assert.deepEqual(
      state
        .calls()
        .trim()
        .split('\n')
        .map((call) => call.split(' ').slice(0, 2)),
      [['context', 'inspect']],
    )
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
    assert.match(result.stderr, /build-bigname-image\.ts/)
    assert.match(state.calls(), /image inspect/)
    assert.doesNotMatch(state.calls(), /build|pull|compose/)
    assert.equal(existsSync(state.manifest), false)
    assert.equal(state.invoke('down').status, 0)
  } finally {
    state.dispose()
  }
})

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
    assert.doesNotMatch(state.calls(), / rm /)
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
    assert.deepEqual(
      state
        .calls()
        .split('\n')
        .filter((line) => line.includes(' rm ')),
      ['container rm -f -v owned'],
    )
    assert.equal(
      JSON.parse(readFileSync(state.manifest, 'utf8')).status,
      'stopped',
    )
  } finally {
    state.dispose()
  }
})
