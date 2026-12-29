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
export const runLabel = 'verify-chain.run'
export type Stack = {
  id: string
  project: string
  anvilPort: number
  apiPort: number
  bignameImage: string
}
type Service = {
  image: string
  command: string[]
  labels?: Record<string, string>
  ports?: {
    host_ip: string
    published: string
    target: number
    protocol: string
  }[]
  environment?: Record<string, string>
  volumes?: { type: string; source: string; read_only?: boolean }[]
  [key: string]: unknown
}
export const endpoints: Record<string, ['anvilPort' | 'apiPort', number]> = {
  anvil: ['anvilPort', 8545],
  'bigname-api': ['apiPort', 3000],
}
export const slotsInAnEpoch = '32'
function validateService(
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
  const endpoint = endpoints[name]
  const ports = service.ports ?? []
  if (
    ports.length !== (endpoint ? 1 : 0) ||
    (endpoint &&
      (ports[0].host_ip !== '127.0.0.1' ||
        ports[0].published !== String(run[endpoint[0]]) ||
        ports[0].target !== endpoint[1] ||
        ports[0].protocol !== 'tcp'))
  )
    throw new Error(`Unexpected port binding for ${name}.`)
}

type Resource = {
  name: string
  labels?: Record<string, string>
  external?: boolean
}
export type Project = {
  services: Record<string, Service>
  networks: Record<string, Resource>
  volumes: Record<string, Resource>
}

export function validateProject(
  project: Project,
  run: Stack,
  infra: string,
  label = runLabel,
) {
  if (Object.keys(project.services).length !== services.length)
    throw new Error('Unexpected service count.')
  for (const name of services) {
    const service = project.services[name]
    validateService(service, name, run, infra)
    if (service.labels?.[label] !== run.id || service.pull_policy !== 'never')
      throw new Error(`Unowned service: ${name}.`)
  }
  const runner = project.services['bigname-runner'].environment
  if (
    runner?.BIGNAME_START !== 'ensv2' ||
    runner.BIGNAME_DEV_ALLOW_SEPOLIA_START !== '1'
  )
    throw new Error('Unexpected bigname starting point.')
  const args = project.services.anvil.command
  const index = args.indexOf('--slots-in-an-epoch')
  if (
    index < 0 ||
    index !== args.lastIndexOf('--slots-in-an-epoch') ||
    args[index + 1] !== slotsInAnEpoch
  )
    throw new Error('Check the Anvil epoch setting in the test stack.')
  for (const resources of [project.networks, project.volumes]) {
    for (const [key, resource] of Object.entries(resources)) {
      if (
        resource.external ||
        resource.name !== `${run.project}_${key}` ||
        resource.labels?.[label] !== run.id
      )
        throw new Error('Unexpected shared Docker resource.')
    }
  }
}
