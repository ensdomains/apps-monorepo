import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { anvilResult, fundedAccounts } from './anvil.ts'
import { bignameImage, checkImage } from './build-bigname-image.ts'
import { docker, inventory, prepare, runningService } from './compose.ts'
import { checkDeployment, consumers, type Deployment } from './deployment.ts'

const worktree = resolve(import.meta.dirname, '../../..')
const infra = join(worktree, 'e2e/infra')

type Identity = {
  id: string
  project: string
  anvilPort: number
  apiPort: number
  chainId: 11155111
}
type Run = Identity & {
  forkBlock: number
  engineId: string
  bignameImage: string
  status: 'starting' | 'ready' | 'stopped'
}
type Responses = {
  eth_getBlockByNumber: { number: string; timestamp: string }
  eth_chainId: string
  eth_blockNumber: string
  eth_accounts: string[]
  evm_setNextBlockTimestamp: unknown
  anvil_mine: unknown
  anvil_setCode: unknown
  anvil_setBalance: unknown
}
function engine() {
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

function cleanup(path: string, run: Run) {
  if (!run.engineId || engine() !== run.engineId)
    throw new Error('Docker engine changed. Cleanup refused.')
  for (const { kind, ids } of inventory(run)) {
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

function forkClient(signal: AbortSignal) {
  async function local(
    port: number,
    route: string,
    payload: object | undefined,
    timeout = 30_000,
  ) {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      ...(payload && {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }),
    })
    if (!response.ok) throw new Error('Private endpoint unavailable.')
    return response.json()
  }

  async function rpc<M extends keyof Responses>(
    run: Run,
    method: M,
    params: unknown[] = [],
    timeout?: number,
  ) {
    const reply = await local(
      run.anvilPort,
      '/',
      { jsonrpc: '2.0', id: 1, method, params },
      timeout,
    )
    return anvilResult(
      method,
      reply as { error?: { code: number }; result?: unknown },
    ) as Responses[M]
  }

  async function waitFor(
    description: string,
    seconds: number,
    ready: () => Promise<boolean> | boolean,
  ) {
    const deadline = Date.now() + seconds * 1000
    while (Date.now() < deadline) {
      signal.throwIfAborted()
      if (await ready()) return
      await delay(2500, undefined, { signal })
    }
    throw new Error(`Timed out waiting for ${description}.`)
  }

  async function health(run: Run) {
    runningService(run, 'anvil')
    runningService(run, 'bigname-api')
    const runner = runningService(run, 'bigname-runner')
    if (
      docker(
        ['inspect', '-f', '{{.State.Running}}', runner],
        'Cannot inspect bigname.',
      ) !== 'true'
    ) {
      throw new Error('The bigname runner stopped.')
    }
    const head = BigInt(await rpc(run, 'eth_blockNumber'))
    if (BigInt(await rpc(run, 'eth_chainId')) !== BigInt(run.chainId))
      throw new Error('Unexpected chain ID.')
    const view = (await local(
      run.apiPort,
      '/v1/status',
      undefined,
      10_000,
    ).catch(() => null)) as {
      data?: { chains?: Record<number, { indexed_block: string }> }
    } | null
    const indexed = BigInt(
      view?.data?.chains?.[run.chainId]?.indexed_block ?? 0,
    )
    return head > 0n && indexed >= head
  }

  async function seed(run: Run, contracts: Deployment, accountCount: 2 | 4) {
    const anvil = runningService(run, 'anvil')
    await waitFor(
      'Anvil',
      180,
      () =>
        docker(
          ['inspect', '-f', '{{.State.Health.Status}}', anvil],
          'Cannot inspect Anvil.',
        ) === 'healthy',
    )
    const block = await rpc(run, 'eth_getBlockByNumber', ['latest', false])
    if (
      BigInt(block.number) !== BigInt(run.forkBlock) ||
      BigInt(await rpc(run, 'eth_chainId')) !== BigInt(run.chainId)
    ) {
      throw new Error('The local chain does not match the Sepolia fork.')
    }
    const depth = 64n
    const next = Math.max(
      Number(block.timestamp) + 1,
      Math.floor(Date.now() / 1000) - Number(depth) + 1,
    )
    await rpc(run, 'evm_setNextBlockTimestamp', [next])
    // Anvil continues mining after its client times out.
    await rpc(
      run,
      'anvil_mine',
      [`0x${depth.toString(16)}`, '0x1'],
      5000,
    ).catch((error) => {
      if (!(error instanceof Error) || error.name !== 'TimeoutError')
        throw error
    })
    await waitFor(
      'the initial blocks',
      600,
      async () =>
        BigInt(await rpc(run, 'eth_blockNumber')) >=
        BigInt(block.number) + depth,
    )
    const accounts = await rpc(run, 'eth_accounts')
    for (const account of fundedAccounts(accounts, accountCount)) {
      await rpc(run, 'anvil_setCode', [account, '0x'])
      await rpc(run, 'anvil_setBalance', [account, '0x21e19e0c9bab2400000'])
    }
    for (const [token, decimals] of [
      [contracts.usdc, 6n],
      [contracts.dai, 18n],
    ] as const) {
      const owner = accounts[0]
      docker(
        [
          'exec',
          '-e',
          'ETH_RPC_URL=http://127.0.0.1:8545',
          anvil,
          'cast',
          'send',
          token.address,
          'mint(address,uint256)',
          owner,
          String(10_000n * 10n ** decimals),
          '--from',
          owner,
          '--unlocked',
        ],
        'Could not fund the wallet.',
      )
    }
  }

  return { seed, health, waitFor }
}

type ForkOptions = {
  path: string
  identity: Identity
  accountCount: 2 | 4
  signal: AbortSignal
}

async function start({ path, identity, accountCount, signal }: ForkOptions) {
  const { seed, health, waitFor } = forkClient(signal)
  if (existsSync(path)) throw new Error('This chain instance already exists.')
  const engineId = engine()
  if (!engineId) throw new Error('Missing Docker engine ID.')
  if (!checkImage())
    throw new Error(
      `Missing ${bignameImage}. To build it, run node e2e/infra/runtime/build-bigname-image.ts`,
    )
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
  const contracts = checkDeployment(forkBlock, Object.fromEntries(deployments))
  const run: Run = {
    ...identity,
    forkBlock,
    bignameImage,
    engineId,
    status: 'starting',
  }
  const up = prepare(run, infra)
  if (inventory(run).some((group) => group.ids.length))
    throw new Error('The Compose project already exists.')
  writeFileSync(path, JSON.stringify(run), { flag: 'wx', mode: 0o600 })
  try {
    signal.throwIfAborted()
    up(['anvil'])
    await seed(run, contracts, accountCount)
    up(['bigname-runner', 'bigname-api'])
    await waitFor('bigname to reach the head', 900, () => health(run))
    save(path, run, 'ready')
  } catch (error) {
    cleanup(path, run)
    throw error
  }
}

export async function manageFork(
  action: 'up' | 'down' | 'status',
  options: ForkOptions,
) {
  if (action === 'up') return start(options)
  const { path, identity, signal } = options
  if (action === 'down' && !existsSync(path)) return
  const run: Run = JSON.parse(readFileSync(path, 'utf8'))
  if (
    !Object.entries(identity).every(
      ([key, value]) => Reflect.get(run, key) === value,
    ) ||
    !['starting', 'ready', 'stopped'].includes(run.status)
  ) {
    throw new Error('The chain manifest does not match the instance.')
  }
  if (action === 'down')
    return run.status === 'stopped' ? undefined : cleanup(path, run)
  if (run.status !== 'ready' || !run.engineId || engine() !== run.engineId)
    throw new Error('The chain is not ready.')
  inventory(run)
  if (!(await forkClient(signal).health(run)))
    throw new Error('The chain is not ready.')
}
