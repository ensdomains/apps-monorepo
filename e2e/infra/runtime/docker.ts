import { spawnSync } from 'node:child_process'
import type { Run } from './fork.ts'

const environment = { PATH: process.env.PATH, HOME: process.env.HOME }
let socket: string | undefined

// Docker errors can contain the upstream RPC URL.
function invoke(
  args: readonly string[],
  failure: string,
  env: Readonly<NodeJS.ProcessEnv>,
  command = 'docker',
) {
  const result = spawnSync(command, args, {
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

export function up(run: Run, ...targets: readonly string[]) {
  const infra = `${import.meta.dirname}/..`
  invoke(
    [
      `${import.meta.dirname}/compose.sh`,
      infra,
      `${infra}/docker-compose.verify.yml`,
      run.project,
      'up',
      '-d',
      '--no-build',
      '--pull',
      'never',
      '--no-recreate',
      ...targets,
    ],
    `Compose could not start ${targets.join(', ')}. Check the local images and Compose 2.24.4+.`,
    {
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
    '/bin/bash',
  )
}

function list(run: Run, kind: string, ...labels: readonly string[]) {
  const filters = [`com.docker.compose.project=${run.project}`, ...labels]
  return docker(
    [
      kind,
      'ls',
      ...(kind === 'container' ? ['-a', '--no-trunc'] : []),
      '-q',
      ...filters.flatMap((label) => ['--filter', `label=${label}`]),
    ],
    `Could not list the project's ${kind} objects.`,
  )
    .split(/\s+/)
    .filter(Boolean)
}

// Check every kind before deleting the first object.
export function inventory(run: Run) {
  return ['container', 'network', 'volume'].map((kind) => {
    const ids = list(run, kind)
    const own = list(run, kind, `${label(run)}=${run.id}`)
    if (ids.some((id) => !own.includes(id)))
      throw new Error(`Foreign ${kind} in the project. Cleanup refused.`)
    return { kind, ids }
  })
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
  const ids = names.map((name) => runningService(run, name))
  const states = docker(
    [
      'inspect',
      '-f',
      '{{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}',
      ...ids,
    ],
    'Cannot inspect private fork services.',
  ).split('\n')
  for (const [index, name] of names.entries()) {
    const state = states[index]
    if (state === 'true starting' && run.status === 'starting') return
    if (state !== 'true healthy' && state !== 'true none')
      throw new Error(`Private ${name} is stopped or unhealthy.`)
  }
  return Object.fromEntries(names.map((name, i) => [name, ids[i]]))
}
