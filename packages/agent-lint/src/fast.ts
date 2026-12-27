import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { biomeBin } from './paths.ts'
import { runtimeBiomeConfig } from './runtimeConfig.ts'

const args = process.argv.slice(2)
const hasSelectionFlag = args.includes('--changed') || args.includes('--staged')
const config = runtimeBiomeConfig()
try {
  const result = spawnSync(
    biomeBin,
    [
      'lint',
      `--config-path=${config.path}`,
      '--vcs-enabled=true',
      '--vcs-client-kind=git',
      `--vcs-root=${process.cwd()}`,
      '--no-errors-on-unmatched',
      ...(hasSelectionFlag ? args : ['--staged', ...args]),
    ],
    { stdio: 'inherit' },
  )
  if (result.error) console.error(result.error.message)
  process.exitCode = result.status ?? 2
} finally {
  rmSync(config.dir, { recursive: true, force: true })
}
