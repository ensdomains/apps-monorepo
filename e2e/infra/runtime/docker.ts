import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import type { Run } from './fork.ts'

const environment = { PATH: process.env.PATH, HOME: process.env.HOME }
let socket: string | undefined

// Docker errors can contain the upstream RPC URL.
function invoke(
  args: readonly string[],
  failure: string,
  env: Readonly<NodeJS.ProcessEnv>,
) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    env,
    timeout: 120_000,
  })
  if (result.status !== 0) throw new Error(failure)
  return args[0] === 'logs'
    ? result.stdout + result.stderr
    : result.stdout.trim()
}

export function localDocker() {
  if ('DOCKER_HOST' in process.env || 'DOCKER_CONFIG' in process.env)
    throw new Error(
      'Use the local Docker context without host or config overrides.',
    )
  socket ??= invoke(
    ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
    'Cannot inspect the Docker context.',
    { ...environment, DOCKER_CONTEXT: process.env.DOCKER_CONTEXT },
  )
  if (!socket.startsWith('unix:///'))
    throw new Error('Use a local Docker socket.')
  return { ...environment, DOCKER_HOST: socket }
}

export function docker(args: readonly string[], failure: string) {
  return invoke(args, failure, localDocker())
}

function meetsMinimum(version: string, minimum: string) {
  const release = /^v?(\d+\.\d+\.\d+)(?:-desktop\.\d+)?(?:\+[\w.-]+)?$/.exec(
    version,
  )?.[1]
  if (!release) return false
  const parts = release.split('.').map(Number)
  const required = minimum.split('.').map(Number)
  const first = required.findIndex((value, i) => parts[i] !== value)
  return first === -1 || Number(parts[first]) > Number(required[first])
}

export function requireDocker() {
  const cli = docker(
    ['version', '--format', '{{.Client.Version}}'],
    'Docker is unavailable.',
  )
  if (!meetsMinimum(cli, '29.5.0'))
    throw new Error('Docker CLI 29.5.0+ is required.')
  const compose = docker(
    ['compose', 'version', '--short'],
    'Docker Compose is required.',
  )
  if (!meetsMinimum(compose, '5.8.1'))
    throw new Error('Docker Compose 5.8.1+ is required.')
  requireBignameImage()
}

const BIGNAME_REVISION = '1f7eeebc7942637361aa781738bb8f2b5f5bbddd'
export const bignameImage = `bigname:verify-explorer-${BIGNAME_REVISION.slice(0, 12)}`

export function matchesBignameImage(
  labels: Readonly<Record<string, string>> | null,
) {
  if (!labels) return false
  const inputs = Object.keys(labels).filter((key) =>
    key.startsWith('verify-explorer.bigname-'),
  )
  return (
    inputs.length === 1 &&
    labels['verify-explorer.bigname-commit'] === BIGNAME_REVISION
  )
}

export function requireBignameImage() {
  const labels = docker(
    ['image', 'inspect', '--format', '{{json .Config.Labels}}', bignameImage],
    `Missing ${bignameImage}. The first build needs BuildKit, downloads Rust and Ubuntu base images and compiles bigname. Allow several minutes. Run only at the engine owner's explicit request:\ndocker compose -f e2e/infra/docker-compose.bigname.yml build`,
  )
  if (!matchesBignameImage(JSON.parse(labels || 'null')))
    throw new Error(
      `Unexpected bigname build labels on ${bignameImage}. Check the local tag.`,
    )
}

function label(run: Run) {
  return run.project.startsWith('verify-explorer-')
    ? 'verify-explorer.run'
    : 'verify-chain.run'
}

async function compose(
  run: Run,
  args: readonly string[],
  failure: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const infra = `${import.meta.dirname}/..`
  const child = spawn(
    '/bin/bash',
    [
      `${import.meta.dirname}/compose.sh`,
      infra,
      `${infra}/docker-compose.verify.yml`,
      run.project,
      ...args,
    ],
    {
      stdio: 'ignore',
      timeout: 210_000,
      env: {
        ...localDocker(),
        SEPOLIA_FORK_URL: process.env.SEPOLIA_FORK_URL,
        BIGNAME_UPSTREAM_RPC_URL: process.env.BIGNAME_UPSTREAM_RPC_URL,
        ANVIL_FORK_URL: 'http://upstream-cache:8548',
        SEPOLIA_FORK_BLOCK: String(run.forkBlock),
        BIGNAME_IMAGE: run.bignameImage,
        VERIFY_EPOCH_SLOTS: '32',
        VERIFY_RUN: run.id,
        VERIFY_LABEL: label(run),
        VERIFY_NATIVE: run.isNative ? '1' : '0',
        VERIFY_ANVIL_PORT: String(run.anvilPort),
        VERIFY_API_PORT: String(run.apiPort),
      },
    },
  )
  const abort = () => child.kill('SIGTERM')
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const [code] = await once(child, 'close')
    signal?.throwIfAborted()
    if (code !== 0) throw new Error(failure)
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}

export function up(
  run: Run,
  signal: AbortSignal,
  ...targets: readonly string[]
) {
  return compose(
    run,
    [
      'up',
      '-d',
      '--no-build',
      '--pull',
      'never',
      '--no-recreate',
      '--wait',
      '--wait-timeout',
      '180',
      ...targets,
    ],
    `Compose could not start ${targets.join(', ')}. Check the local images and service health.`,
    signal,
  )
}

export function down(run: Run) {
  return compose(
    run,
    ['down', '--volumes'],
    'Compose teardown failed. Retry down.',
  )
}

function list(run: Run, kind: string, ...labels: readonly string[]) {
  const filters = [`com.docker.compose.project=${run.project}`, ...labels]
  return docker(
    [
      kind,
      'ls',
      ...(kind === 'container'
        ? ['-a', '--no-trunc', '-q']
        : ['--format', '{{.Name}}']),
      ...filters.flatMap((label) => ['--filter', `label=${label}`]),
    ],
    `Could not list the project's ${kind} objects.`,
  )
    .split(/\s+/)
    .filter(Boolean)
}

// Compose scopes private networks and volumes as <project>_<key>, even when labels are missing.
function checkNames(run: Run, kind: string, owned: readonly string[]) {
  const prefix = `${run.project}_`
  const names = docker(
    [kind, 'ls', '--filter', `name=${prefix}`, '--format', '{{.Name}}'],
    `Cannot check private ${kind} names.`,
  ).split(/\s+/)
  if (names.some((name) => name.startsWith(prefix) && !owned.includes(name)))
    throw new Error(
      `Private ${kind} name is occupied. Refusing Compose operation.`,
    )
}

export function inventory(run: Run, shouldCheckNames = false) {
  return ['container', 'network', 'volume'].map((kind) => {
    const ids = list(run, kind)
    const own = list(run, kind, `${label(run)}=${run.id}`)
    if (ids.some((id) => !own.includes(id)))
      throw new Error(`Foreign ${kind} in the project. Cleanup refused.`)
    if (shouldCheckNames && kind !== 'container') checkNames(run, kind, own)
    return { kind, ids }
  })
}

export function requireEmptyProject(run: Run) {
  if (inventory(run, true).some((group) => group.ids.length))
    throw new Error('The Compose project already exists.')
  const containers = docker(
    ['container', 'ls', '-aq', '--filter', `name=^/${run.project}-`],
    'Cannot check private container names.',
  )
  if (containers) throw new Error('Private container name is occupied.')
}

export function runningService(run: Run, service: string) {
  const ids = list(
    run,
    'container',
    `${label(run)}=${run.id}`,
    `com.docker.compose.service=${service}`,
  )
  const [id] = ids
  if (!id || ids.length !== 1)
    throw new Error(`Expected one private ${service} container.`)
  return id
}

export function forkServices(run: Run) {
  const names = [
    'upstream-cache',
    'bigname-postgres',
    'bigname-rpc',
    'bigname-runner',
    'bigname-api',
  ]
  if (!run.isNative) names.push('anvil')
  return Object.fromEntries(
    names.map((name) => [name, runningService(run, name)]),
  )
}

export function checkRunning(services: Readonly<Record<string, string>>) {
  const states = docker(
    [
      'inspect',
      '-f',
      '{{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}',
      ...Object.values(services),
    ],
    'Cannot inspect private fork services.',
  ).split('\n')
  for (const [index, name] of Object.keys(services).entries()) {
    const state = states[index]
    if (state !== 'true healthy' && state !== 'true none')
      throw new Error(`Private ${name} is stopped or unhealthy.`)
  }
}
