#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { localDocker } from './compose.ts'

const commit = '1f7eeebc7942637361aa781738bb8f2b5f5bbddd'
// Keep Explorer's image tag so each Docker engine needs only one build.
export const bignameImage = `bigname:verify-explorer-${commit.slice(0, 12)}`

export function checkImage(env = localDocker()) {
  const format =
    '{{println (json (index .Config.Labels "verify-explorer.bigname-commit"))}}' +
    '{{range $key, $_ := .Config.Labels}}{{println $key}}{{end}}'
  const result = spawnSync(
    'docker',
    ['image', 'inspect', '--format', format, bignameImage],
    { env, encoding: 'utf8' },
  )
  if (result.status !== 0) return false
  const [revision, ...labels] = result.stdout.trim().split('\n')
  const inputs = labels.filter((name) =>
    name.startsWith('verify-explorer.bigname-'),
  )
  if (
    revision !== JSON.stringify(commit) ||
    inputs.length !== 1 ||
    inputs[0] !== 'verify-explorer.bigname-commit'
  ) {
    throw new Error('Unexpected bigname build labels.')
  }
  return true
}

function checkSwitch(env: NodeJS.ProcessEnv, image: string, enabled: boolean) {
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--pull',
      'never',
      '--network',
      'none',
      '--entrypoint',
      'phase-runner',
      '-e',
      'BIGNAME_PHASE_RUNNER_SOURCES=ethereum-sepolia:anvil:drpc:ethereum_head:12000000=SOURCE_RPC_URL',
      '-e',
      'SOURCE_RPC_URL=http://127.0.0.1:9',
      '-e',
      'BIGNAME_DATABASE_URL=postgresql://check@127.0.0.1:9/check',
      '-e',
      'BIGNAME_PHASE_RUNNER_VERIFICATION_DATABASE_URL=postgresql://check@127.0.0.1:9/check',
      '-e',
      'BIGNAME_PHASE_RUNNER_MANIFESTS_ROOT=/app/manifests/sepolia',
      '-e',
      'BIGNAME_PHASE_RUNNER_CHAINS=ethereum-sepolia',
      '-e',
      'RUST_LOG=info',
      ...(enabled ? ['-e', 'BIGNAME_DEV_ALLOW_SEPOLIA_START=1'] : []),
      image,
      'run',
    ],
    { env, encoding: 'utf8', timeout: 60_000 },
  )
  const expected = enabled
    ? 'dev_sepolia_start_allowed'
    : 'Sepolia intake must start at block zero'
  if (
    result.error ||
    result.status === 0 ||
    !`${result.stdout}${result.stderr}`.includes(expected)
  ) {
    throw new Error(
      `The local image failed its switch check. Expected "${expected}".`,
    )
  }
}

function build() {
  if (process.argv.length !== 2)
    throw new Error('Run build-bigname-image.ts without arguments.')
  if (
    ['BUILDX_BUILDER', 'BUILDX_CONFIG', 'BUILDKIT_HOST'].some(
      (name) => name in process.env,
    )
  ) {
    throw new Error('Use the local Docker builder without BuildKit overrides.')
  }
  const env = localDocker()
  execFileSync('docker', ['info'], { env, stdio: 'ignore' })
  if (checkImage(env)) return
  const directory = mkdtempSync(join(tmpdir(), 'verify-chain-build-'))
  const source = join(directory, 'source')
  const imageFile = join(directory, 'image.id')
  const gitOptions = {
    env: { PATH: env.PATH, HOME: directory, GIT_TERMINAL_PROMPT: '0' },
    encoding: 'utf8',
  } as const
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', source, ...args], gitOptions)
  try {
    execFileSync('git', ['init', '--quiet', source], gitOptions)
    git(
      'fetch',
      '--depth=1',
      'https://github.com/ensdomains/bigname.git',
      commit,
    )
    git('checkout', '--detach', 'FETCH_HEAD')
    if (git('rev-parse', 'HEAD').trim() !== commit)
      throw new Error('Unexpected bigname revision.')
    execFileSync(
      'docker',
      [
        'build',
        '--builder',
        'default',
        '--iidfile',
        imageFile,
        '--build-arg',
        `BIGNAME_BUILD_SHA=${commit.slice(0, 12)}`,
        '--label',
        `verify-explorer.bigname-commit=${commit}`,
        source,
      ],
      {
        env: { ...env, BUILDX_CONFIG: join(directory, 'buildx') },
        stdio: 'inherit',
      },
    )
    const image = readFileSync(imageFile, 'utf8').trim()
    checkSwitch(env, image, false)
    checkSwitch(env, image, true)
    execFileSync('docker', ['tag', image, bignameImage], { env })
  } finally {
    rmSync(directory, { recursive: true })
  }
}

if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  build()
  console.log(`IMAGE=${bignameImage}`)
}
