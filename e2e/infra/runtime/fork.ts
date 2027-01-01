import { execFile, spawnSync } from 'node:child_process'
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { checkDeployment, consumers } from './deployment.ts'
import {
  bignameImage,
  docker,
  forkServices,
  inventory,
  requireBignameImage,
  runningService,
  up,
} from './docker.ts'
import { forkClients, seedFork } from './seed.ts'

const worktree = resolve(import.meta.dirname, '../../..')
const infra = join(worktree, 'e2e/infra')
const native = join(infra, 'runtime/native.sh')

export function nativeAnvil(
  action: 'start' | 'status' | 'stop',
  path: string,
  run: Run,
  binding = '',
  signal?: AbortSignal,
) {
  return promisify(execFile)(
    '/bin/bash',
    [
      native,
      action,
      dirname(path),
      String(run.anvilPort),
      String(run.forkBlock),
      binding,
    ],
    { signal },
  )
}

type Identity = {
  readonly id: string
  readonly project: string
  readonly anvilPort: number
  readonly apiPort: number
  readonly chainId: 11155111
}
export type Run = Identity & {
  readonly isNative?: boolean
  readonly forkBlock: number
  readonly engineId: string
  readonly bignameImage: string
  readonly status: 'starting' | 'ready' | 'stopped'
}
export function engine() {
  return docker(['info', '--format', '{{.ID}}'], 'Docker is unavailable.')
}

function save(path: string, run: Run, status: 'ready' | 'stopped') {
  const temporary = `${path}.${process.pid}`
  writeFileSync(temporary, JSON.stringify({ ...run, status }), {
    mode: 0o600,
    flag: 'wx',
  })
  renameSync(temporary, path)
}

async function cleanup(path: string, run: Run) {
  if (!run.engineId || engine() !== run.engineId)
    throw new Error('Docker engine changed. Cleanup refused.')
  const resources = inventory(run)
  if (run.isNative) {
    await nativeAnvil('stop', path, run)
    rmSync(join(dirname(path), 'native-foundry'), {
      recursive: true,
      force: true,
    })
  }
  for (const { kind, ids } of resources) {
    if (ids.length)
      docker(
        [kind, 'rm', ...(kind === 'container' ? ['-f', '-v'] : []), ...ids],
        `Could not remove private ${kind} objects. Retry down.`,
      )
  }
  if (inventory(run).some((group) => group.ids.length))
    throw new Error('Private resources remain. Retry down.')
  save(path, run, 'stopped')
}

async function waitFor(
  signal: AbortSignal,
  description: string,
  seconds: number,
  ready: (signal: AbortSignal) => Promise<boolean> | boolean,
) {
  const deadline = Date.now() + seconds * 1000
  const timeout = AbortSignal.timeout(seconds * 1000)
  const bounded = AbortSignal.any([signal, timeout])
  try {
    while (Date.now() < deadline) {
      bounded.throwIfAborted()
      if (await ready(bounded)) {
        bounded.throwIfAborted()
        if (Date.now() < deadline) return
        break
      }
      await delay(2500, undefined, { signal: bounded })
    }
  } catch (error) {
    signal.throwIfAborted()
    if (!timeout.aborted) throw error
  }
  throw new Error(`Timed out waiting for ${description}.`)
}

export function checkApiPort(
  run: Run,
  api = runningService(run, 'bigname-api'),
) {
  if (
    docker(['port', api, '3000'], 'Cannot inspect bigname.') !==
    `127.0.0.1:${run.apiPort}`
  )
    throw new Error('Private fork ports changed.')
}

async function health(
  run: Run,
  signal: AbortSignal,
  shouldLogDiagnostics = false,
) {
  const services = forkServices(run)
  if (!services) return false
  const { anvil, 'bigname-runner': runner } = services
  if (
    anvil &&
    docker(['port', anvil, '8545'], 'Cannot inspect Anvil.') !==
      `127.0.0.1:${run.anvilPort}`
  )
    throw new Error('Private fork ports changed.')
  checkApiPort(run, services['bigname-api'])
  const { publicClient } = forkClients(run.anvilPort, signal)
  if ((await publicClient.getChainId()) !== run.chainId)
    throw new Error('Unexpected chain ID.')
  const head = await publicClient.getBlockNumber({ cacheTime: 0 })
  if (shouldLogDiagnostics) {
    const info = await publicClient.request<{
      Method: 'anvil_nodeInfo'
      Parameters: never
      ReturnType: { readonly forkConfig: { readonly forkBlockNumber: number } }
    }>({ method: 'anvil_nodeInfo' })
    if (info.forkConfig.forkBlockNumber !== run.forkBlock)
      throw new Error('Unexpected Anvil fork block.')
    const [safe, finalized] = await Promise.all([
      publicClient.getBlock({ blockTag: 'safe' }),
      publicClient.getBlock({ blockTag: 'finalized' }),
    ])
    console.log(
      `Anvil: head ${head}, safe ${safe.number}, finalized ${finalized.number}`,
    )
    if (head - finalized.number !== 64n)
      throw new Error('Unexpected Anvil finality depth.')
    const logs = docker(
      ['logs', '--tail', '500', runner],
      'Cannot inspect bigname runner logs.',
    )
    if (logs.includes('chain supervisor stopped after a terminal error'))
      throw new Error(
        `The bigname runner stopped. Check for a deep rewind before restarting ${runner}.`,
      )
  }
  const view = (await fetch(`http://127.0.0.1:${run.apiPort}/v1/status`, {
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  })
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => {
      // The API can still be starting; waitFor retries an unreachable status until its deadline.
      return null
    })) as {
    readonly data?: {
      readonly status?: string
      readonly chains?: Readonly<
        Record<number, { readonly indexed_block: string }>
      >
    }
  } | null
  const indexed = BigInt(view?.data?.chains?.[run.chainId]?.indexed_block ?? 0)
  const status = view?.data?.status
  if (shouldLogDiagnostics)
    console.log(
      `bigname: indexed_block ${indexed}, status ${status ?? 'unreachable'}`,
    )
  return (
    head >= BigInt(run.forkBlock) + 64n &&
    indexed === head &&
    // On-demand mining can leave a fully indexed head old enough to be degraded.
    (status === 'ready' || status === 'degraded')
  )
}

type ForkOptions = {
  readonly path: string
  readonly identity: Identity
  readonly accountCount: 2 | 4 | readonly string[]
  readonly onSeeded?: (wallet: Awaited<ReturnType<typeof seedFork>>) => void
  readonly signal: AbortSignal
  readonly indexerTimeoutSeconds?: number
}

async function start({
  path,
  identity,
  accountCount,
  signal,
  onSeeded,
  indexerTimeoutSeconds = 900,
}: ForkOptions) {
  if (existsSync(path)) throw new Error('This chain instance already exists.')
  const engineId = engine()
  if (!engineId) throw new Error('Missing Docker engine ID.')
  requireBignameImage()
  const forkBlock = Number(
    readFileSync(join(infra, 'fork-block'), 'utf8').trim(),
  )
  if (!Number.isSafeInteger(forkBlock) || forkBlock <= 0)
    throw new Error('Invalid fork block.')
  const deployments = await Promise.all(
    consumers.map(async (project) => {
      const require = createRequire(join(worktree, project, 'package.json'))
      const { ensL1Contracts, supportedL1Chains } = await import(
        require.resolve('@ensdomains/ensjs/chain')
      )
      return [project, ensL1Contracts[supportedL1Chains.sepolia]]
    }),
  )
  checkDeployment(forkBlock, Object.fromEntries(deployments))
  const run: Run = {
    ...identity,
    isNative: spawnSync('/bin/bash', [native, 'available']).status === 0,
    forkBlock,
    bignameImage,
    engineId,
    status: 'starting',
  }
  if (inventory(run).some((group) => group.ids.length))
    throw new Error('The Compose project already exists.')
  writeFileSync(path, JSON.stringify(run), { flag: 'wx', mode: 0o600 })
  try {
    signal.throwIfAborted()
    if (run.isNative) {
      up(run, 'upstream-cache')
      const cache = runningService(run, 'upstream-cache')
      const binding = docker(
        ['port', cache, '8548'],
        'Cannot inspect upstream cache.',
      )
      await nativeAnvil('start', path, run, binding, signal)
    } else {
      up(run, 'anvil')
      const anvil = runningService(run, 'anvil')
      await waitFor(
        signal,
        'Anvil',
        180,
        () =>
          docker(
            ['inspect', '-f', '{{.State.Health.Status}}', anvil],
            'Cannot inspect Anvil.',
          ) === 'healthy',
      )
      if (
        docker(['port', anvil, '8545'], 'Cannot inspect Anvil.') !==
        `127.0.0.1:${run.anvilPort}`
      )
        throw new Error('Wrong Anvil binding.')
    }
    const wallet = await seedFork(run, accountCount, signal)
    onSeeded?.(wallet)
    console.log('Wallet funded. Waiting for bigname to index the fork…')
    up(run, 'bigname-runner', 'bigname-api')
    await waitFor(
      signal,
      'bigname to reach the head',
      indexerTimeoutSeconds,
      (bounded) => health(run, bounded),
    )
    save(path, run, 'ready')
  } catch (error) {
    await cleanup(path, run)
    throw error
  }
}

function readFork(path: string, identity: Identity) {
  // Sessions started before the flag rename still need native ownership checks and cleanup.
  const { native: legacyNative, ...manifest } = JSON.parse(
    readFileSync(path, 'utf8'),
  )
  const run: Run = { ...manifest, isNative: manifest.isNative ?? legacyNative }
  if (
    !Object.entries(identity).every(
      ([key, value]) => Reflect.get(run, key) === value,
    ) ||
    !['starting', 'ready', 'stopped'].includes(run.status)
  ) {
    throw new Error('The chain manifest does not match the instance.')
  }
  return run
}

export function readReadyFork(path: string, identity: Identity) {
  const run = readFork(path, identity)
  if (run.status !== 'ready' || !run.engineId)
    throw new Error('The chain is not ready.')
  return run
}

export async function manageFork(
  action: 'up' | 'down' | 'status',
  options: ForkOptions,
) {
  if (action === 'up') return start(options)
  const { path, identity, signal } = options
  if (action === 'down') {
    if (!existsSync(path)) return
    const run = readFork(path, identity)
    return run.status === 'stopped' ? undefined : cleanup(path, run)
  }
  const run = readReadyFork(path, identity)
  if (engine() !== run.engineId) throw new Error('The chain is not ready.')
  inventory(run)
  if (run.isNative) await nativeAnvil('status', path, run, '', signal)
  await waitFor(signal, 'bigname to reach the head', 10, (bounded) =>
    health(run, bounded, true),
  )
}
