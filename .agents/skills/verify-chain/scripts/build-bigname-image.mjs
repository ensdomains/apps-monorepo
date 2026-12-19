#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { localDocker } from './compose.mjs'

const commit = '4a263226d0bd2541435baa49dcfdc2dabf2902d2'
const patch = join(import.meta.dirname, 'bigname-sepolia-start.patch')
const digest = createHash('sha256').update(readFileSync(patch)).digest('hex')
// Keep Explorer's image tag so each Docker engine needs only one build.
export const bignameImage = `bigname:verify-explorer-${commit.slice(0, 12)}-p${digest.slice(0, 8)}`

export function checkImage(env = localDocker()) {
  const format = '{{index .Config.Labels "verify-explorer.bigname-commit"}} {{index .Config.Labels "verify-explorer.bigname-patch-sha256"}}'
  const result = spawnSync('docker', ['image', 'inspect', '--format', format, bignameImage], { env, encoding: 'utf8' })
  if (result.status !== 0) return false
  if (result.stdout.trim() !== `${commit} ${digest}`) throw new Error('Unexpected bigname revision or patch label.')
  return true
}

function checkSwitch(env, image, enabled) {
  const result = spawnSync('docker', [
    'run', '--rm', '--pull', 'never', '--network', 'none', '--entrypoint', 'phase-runner',
    '-e', 'BIGNAME_PHASE_RUNNER_SOURCES=ethereum-sepolia:anvil:drpc:ethereum_head:12000000=SOURCE_RPC_URL',
    '-e', 'SOURCE_RPC_URL=http://127.0.0.1:9',
    '-e', 'BIGNAME_DATABASE_URL=postgresql://check@127.0.0.1:9/check',
    '-e', 'BIGNAME_PHASE_RUNNER_VERIFICATION_DATABASE_URL=postgresql://check@127.0.0.1:9/check',
    '-e', 'BIGNAME_PHASE_RUNNER_MANIFESTS_ROOT=/app/manifests/sepolia',
    '-e', 'BIGNAME_PHASE_RUNNER_CHAINS=ethereum-sepolia', '-e', 'RUST_LOG=info',
    ...(enabled ? ['-e', 'BIGNAME_DEV_ALLOW_SEPOLIA_START=1'] : []),
    image, 'run',
  ], { env, encoding: 'utf8', timeout: 60_000 })
  const expected = enabled ? 'dev_sepolia_start_allowed' : 'Sepolia intake must start at block zero'
  if (result.error || result.status === 0 || !`${result.stdout}${result.stderr}`.includes(expected)) {
    throw new Error(`The local image failed its switch check. Expected "${expected}".`)
  }
}

function build() {
  if (process.argv.length !== 2) throw new Error('Run build-bigname-image.mjs without arguments.')
  if (['BUILDX_BUILDER', 'BUILDX_CONFIG', 'BUILDKIT_HOST'].some(name => name in process.env)) {
    throw new Error('Use the local Docker builder without BuildKit overrides.')
  }
  const env = localDocker()
  execFileSync('docker', ['info'], { env, stdio: 'ignore' })
  if (checkImage(env)) return
  const directory = mkdtempSync(join(tmpdir(), 'verify-chain-build-'))
  const source = join(directory, 'source')
  const imageFile = join(directory, 'image.id')
  const gitOptions = { env: { PATH: env.PATH, HOME: directory, GIT_TERMINAL_PROMPT: '0' }, encoding: 'utf8' }
  const git = (...args) => execFileSync('git', ['-C', source, ...args], gitOptions)
  try {
    execFileSync('git', ['init', '--quiet', source], gitOptions)
    git('fetch', '--depth=1', 'https://github.com/ensdomains/bigname.git', commit)
    git('checkout', '--detach', 'FETCH_HEAD')
    if (git('rev-parse', 'HEAD').trim() !== commit) throw new Error('Unexpected bigname revision.')
    git('apply', '--check', patch)
    git('apply', patch)
    execFileSync('docker', [
      'build', '--builder', 'default', '--iidfile', imageFile, '--build-arg', `BIGNAME_BUILD_SHA=${commit.slice(0, 12)}+verify-explorer-${digest.slice(0, 12)}`,
      '--label', `verify-explorer.bigname-commit=${commit}`, '--label', `verify-explorer.bigname-patch-sha256=${digest}`, source,
    ], { env: { ...env, BUILDX_CONFIG: join(directory, 'buildx') }, stdio: 'inherit' })
    const image = readFileSync(imageFile, 'utf8').trim()
    checkSwitch(env, image, false)
    checkSwitch(env, image, true)
    execFileSync('docker', ['tag', image, bignameImage], { env })
  } finally {
    rmSync(directory, { recursive: true })
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  build()
  console.log(`IMAGE=${bignameImage}`)
}
