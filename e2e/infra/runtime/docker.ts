import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import {
  endpoints,
  type Project,
  runLabel,
  type Stack,
  slotsInAnEpoch,
  validateProject,
} from './validate.ts'

const environment = { PATH: process.env.PATH, HOME: process.env.HOME }
let checkedSocket: string | undefined

// Rendered configuration may contain upstream credentials. Never log Docker output.
export function docker(
  args: string[],
  failure: string,
  env: NodeJS.ProcessEnv = {},
) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    env: { ...env, ...localDocker() },
    timeout: 120_000,
  })
  if (result.status !== 0) throw new Error(failure)
  return result.stdout.trim()
}

export function localDocker() {
  if ('DOCKER_HOST' in process.env || 'DOCKER_CONFIG' in process.env)
    throw new Error(
      'Use the local Docker context without host or config overrides.',
    )
  if (!checkedSocket) {
    const result = spawnSync(
      'docker',
      ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
      {
        env: { ...environment, DOCKER_CONTEXT: process.env.DOCKER_CONTEXT },
        encoding: 'utf8',
        timeout: 120_000,
      },
    )
    if (result.status !== 0)
      throw new Error('Cannot inspect the Docker context.')
    const socket = result.stdout.trim()
    if (!socket.startsWith('unix:///'))
      throw new Error('Use a local Docker socket.')
    checkedSocket = socket
  }
  return { ...environment, DOCKER_HOST: checkedSocket }
}

export function prepare(run: Stack & { forkBlock: number }, infra: string) {
  const compose = [
    'compose',
    '--env-file',
    '/dev/null',
    '--project-directory',
    infra,
    '-p',
    run.project,
    '-f',
    resolve(infra, 'docker-compose.yml'),
    '-f',
    resolve(infra, 'docker-compose.verify.yml'),
    '--profile',
    'bigname',
  ]
  const env = {
    ANVIL_FORK_URL: 'http://upstream-cache:8548',
    SEPOLIA_FORK_BLOCK: String(run.forkBlock),
    BIGNAME_IMAGE: run.bignameImage,
    VERIFY_EPOCH_SLOTS: slotsInAnEpoch,
    VERIFY_RUN: run.id,
    VERIFY_ANVIL_PORT: String(run.anvilPort),
    VERIFY_API_PORT: String(run.apiPort),
  }
  const text = docker(
    [...compose, 'config', '--format', 'json', 'bigname-runner', 'bigname-api'],
    'Cannot render the test stack. Check Docker Compose 2.24.4+ and e2e/infra.',
    env,
  )
  const project: Project = JSON.parse(text)
  validateProject(project, run, infra)
  // Compose can reuse a named object even when it lacks the project's labels.
  for (const [kind, resources] of [
    ['volume', project.volumes],
    ['network', project.networks],
  ] as const) {
    const occupied = new Set(
      docker(
        [kind, 'ls', '--format', '{{.Name}}'],
        `Cannot check ${kind} names.`,
      ).split('\n'),
    )
    if (
      Object.values(resources).some((resource) => occupied.has(resource.name))
    ) {
      throw new Error(`A private ${kind} name is already in use.`)
    }
  }
  for (const image of new Set(
    Object.values(project.services).map((service) => service.image),
  )) {
    docker(
      ['image', 'inspect', '--format', '{{.Id}}', image],
      `The test stack image ${image} is missing. No images were pulled. To get it, run: docker pull ${image}`,
    )
  }
  return (targets: string[]) =>
    docker(
      [
        ...compose,
        'up',
        '-d',
        '--no-build',
        '--pull',
        'never',
        '--no-recreate',
        ...targets,
      ],
      'Compose could not start the private stack.',
      env,
    )
}

function list(run: Stack, kind: string, filters: string[] = []) {
  const args = [
    kind,
    'ls',
    ...(kind === 'container' ? ['-a', '--no-trunc'] : []),
    '-q',
    '--filter',
    `label=com.docker.compose.project=${run.project}`,
    ...filters,
  ]
  return docker(args, `Could not list the project's ${kind} objects.`)
    .split(/\s+/)
    .filter(Boolean)
}

// Check every kind before deleting the first object. Never run project-wide teardown.
export function inventory(run: Stack) {
  return ['container', 'network', 'volume'].map((kind) => {
    const ids = list(run, kind)
    const own = list(run, kind, ['--filter', `label=${runLabel}=${run.id}`])
    if (ids.some((id) => !own.includes(id)))
      throw new Error(`Foreign ${kind} in the project. Cleanup refused.`)
    return { kind, ids }
  })
}

export function runningService(run: Stack, service: string) {
  const ids = list(run, 'container', [
    '--filter',
    `label=${runLabel}=${run.id}`,
    '--filter',
    `label=com.docker.compose.service=${service}`,
  ])
  if (ids.length !== 1)
    throw new Error(`Expected one private ${service} container.`)
  const id = ids[0]
  const endpoint = endpoints[service]
  if (endpoint) {
    const binding = docker(
      ['port', id, String(endpoint[1])],
      'Cannot inspect the private port.',
    )
    if (binding !== `127.0.0.1:${run[endpoint[0]]}`)
      throw new Error(`Wrong ${service} binding.`)
  }
  return id
}
