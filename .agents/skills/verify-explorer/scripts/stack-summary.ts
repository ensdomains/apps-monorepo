import { readFileSync } from 'node:fs'
import { type Project, validateProject } from '../../../../e2e/infra/runtime/validate.ts'

const [infra, project, id, rpc, api, bignameImage] = process.argv.slice(2)
const run = { project, id, anvilPort: Number(rpc), apiPort: Number(api), bignameImage }

// Only write the service summary to evidence. The rendered environment contains credentials.
try {
  const config: Project = JSON.parse(readFileSync(0, 'utf8'))
  validateProject(config, run, infra, 'verify-explorer.run')
  for (const [name, service] of Object.entries(config.services)) {
    const port = service.ports?.[0]
    const binding = port ? `${port.host_ip}:${port.published}->${port.target}` : '-'
    const [network] = Object.keys(service.networks ?? {})
    console.log(name, service.image, binding, config.networks[network].name)
  }
} catch {
  console.error('Cannot validate the private Sepolia stack. Check the Compose files and run settings.')
  process.exitCode = 1
}
