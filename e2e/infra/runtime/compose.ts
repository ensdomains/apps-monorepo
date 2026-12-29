import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const services = [
  'upstream-cache',
  'anvil-cache-init',
  'anvil',
  'bigname-postgres',
  'bigname-init',
  'bigname-roles',
  'bigname-rpc',
  'bigname-runner',
  'bigname-api',
]
const bindings = [
  'upstream-cache.mjs',
  'fork-rpc.mjs',
  'runner.sh',
  'roles.sql',
]
const runLabel = 'verify-chain.run'
type Stack = {
  id: string
  project: string
  anvilPort: number
  apiPort: number
  bignameImage: string
}
type Service = {
  image: string
  command: string[]
  environment?: Record<string, string>
  volumes?: { type: string; source: string; read_only?: boolean }[]
  [key: string]: unknown
}
const endpoints: Record<string, ['anvilPort' | 'apiPort', number]> = {
  anvil: ['anvilPort', 8545],
  'bigname-api': ['apiPort', 3000],
}
const slotsInAnEpoch = '32'
const environment = { PATH: process.env.PATH, HOME: process.env.HOME }
let checkedSocket: string | undefined

// Keep upstream settings in the pipe between Compose processes. Never log the rendered configuration.
export function docker(
  args: string[],
  failure: string,
  { input, env }: { input?: string; env?: NodeJS.ProcessEnv } = {},
) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    env: { ...env, ...localDocker() },
    timeout: 120_000,
    input,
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

function localService(
  service: Service,
  name: string,
  run: Stack,
  infra: string,
) {
  const networks = Object.keys(service?.networks ?? {})
  if (
    !service?.image ||
    service.container_name ||
    service.network_mode ||
    service.build ||
    service.privileged ||
    service.secrets ||
    service.volumes_from ||
    networks.length !== 1 ||
    !['e2e', 'default'].includes(networks[0]) ||
    Object.keys(service.depends_on ?? {}).some(
      (dependency) => !services.includes(dependency),
    )
  ) {
    throw new Error(`Unexpected stack configuration for ${name}.`)
  }
  if (
    ['bigname-api', 'bigname-init', 'bigname-runner'].includes(name) &&
    service.image !== run.bignameImage
  ) {
    throw new Error('The stack did not select the pinned bigname image.')
  }
  for (const volume of service.volumes ?? []) {
    if (volume.type === 'volume' && /^[a-z][a-z0-9-]+$/.test(volume.source))
      continue
    if (
      volume.type !== 'bind' ||
      !volume.read_only ||
      !bindings.some(
        (file) => resolve(infra, 'bigname', file) === volume.source,
      )
    ) {
      throw new Error(`Unexpected mount for ${name}.`)
    }
  }
  const port = endpoints[name]
  const ports = port ? [`127.0.0.1:${run[port[0]]}:${port[1]}`] : []
  const local = {
    ...service,
    profiles: undefined,
    labels: { [runLabel]: run.id },
    ports,
    pull_policy: 'never',
  }
  if (name === 'bigname-runner') {
    // Not 'fork': with 32 slots it starts 80 blocks below the fork, above the December registries.
    return {
      ...local,
      environment: {
        ...service.environment,
        BIGNAME_DEV_ALLOW_SEPOLIA_START: '1',
        BIGNAME_START: 'ensv2',
      },
    }
  }
  if (name !== 'anvil') return local
  const command = service.command
  const index = command.indexOf('--slots-in-an-epoch')
  if (
    index < 0 ||
    index !== command.lastIndexOf('--slots-in-an-epoch') ||
    command[index + 1] !== '1024'
  ) {
    throw new Error('Check the Anvil epoch setting in the test stack.')
  }
  return { ...local, command: command.with(index + 1, slotsInAnEpoch) }
}

export function projectConfig(
  config: { services: Record<string, Service> },
  run: Stack,
  infra: string,
) {
  const selected = services.map(
    (name) =>
      [name, localService(config.services[name], name, run, infra)] as const,
  )
  const volumes = selected.flatMap(([, service]) =>
    (service.volumes ?? [])
      .filter((volume) => volume.type === 'volume')
      .map((volume) => volume.source),
  )
  const resources = (names: string[]) =>
    Object.fromEntries(
      names.map((name) => [
        name,
        { name: `${run.project}_${name}`, labels: { [runLabel]: run.id } },
      ]),
    )
  return {
    services: Object.fromEntries(selected),
    networks: resources(['e2e', 'default']),
    volumes: resources(volumes),
  }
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
  ]
  const text = docker(
    [
      ...compose,
      resolve(infra, 'docker-compose.yml'),
      '--profile',
      'bigname',
      'config',
      '--format',
      'json',
    ],
    'Cannot render the test stack. Check Docker Compose and e2e/infra.',
    {
      env: {
        ANVIL_FORK_URL: 'http://upstream-cache:8548',
        SEPOLIA_FORK_BLOCK: String(run.forkBlock),
        BIGNAME_IMAGE: run.bignameImage,
      },
    },
  )
  const project = projectConfig(JSON.parse(text), run, infra)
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
  // Compose interpolates dollar signs again when it reads the private copy.
  const input = JSON.stringify(project).replaceAll('$', () => '$$')
  return (targets: string[]) =>
    docker(
      [
        ...compose,
        '-',
        'up',
        '-d',
        '--no-build',
        '--pull',
        'never',
        '--no-recreate',
        ...targets,
      ],
      'Compose could not start the private stack.',
      { input },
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
