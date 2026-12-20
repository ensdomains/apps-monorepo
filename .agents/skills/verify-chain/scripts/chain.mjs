import { createRequire } from 'node:module'
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { anvilResult } from './anvil.mjs'
import { bignameImage, checkImage } from './build-bigname-image.mjs'
import { docker, inventory, prepare, runningService } from './compose.mjs'
import { checkDeployment, consumers } from './deployment.mjs'

const worktree = resolve(import.meta.dirname, '../../../..')
const infra = join(worktree, 'e2e/infra')
const root = process.env.VERIFY_MANAGER_STATE_ROOT || join(process.env.TMPDIR || '/tmp', 'verify-manager')
const abort = new AbortController()
for (const signal of ['SIGINT', 'SIGHUP', 'SIGTERM']) process.once(signal, () => abort.abort())
function engine() {
  return docker(['info', '--format', '{{.ID}}'], 'Docker is unavailable.')
}

function instance(directory) {
  const id = basename(directory)
  const match = /^m([0-9])-\d{8}T\d{6}Z-[0-9a-f]{4}$/.exec(id)
  if (!match || resolve(directory) !== resolve(root, 'instances', id) ||
    realpathSync(directory) !== join(realpathSync(root), 'instances', id)) throw new Error('Invalid Manager instance directory.')
  const slot = match[1]
  const owner = join(root, 'slots', slot, 'owner')
  if (realpathSync(owner) !== join(realpathSync(root), 'slots', slot, 'owner')) throw new Error('Refusing a linked slot owner.')
  const record = readFileSync(owner, 'utf8')
  if (!/^pid=[1-9]\d*\n/.test(record) || record.slice(record.indexOf('\n')) !== `\ninstance=${id}\nworktree=${worktree}\n`) {
    throw new Error('The Manager slot belongs to another run or worktree.')
  }
  const anvilPort = 26551 + 5 * Number(slot)
  const path = join(directory, 'chain.json')
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (file && (!file.isFile() || file.nlink !== 1)) throw new Error('Refusing an unsafe manifest.')
  return { path, identity: { id, project: `verify-chain-${id.toLowerCase()}`, anvilPort, apiPort: anvilPort + 1, chainId: 11155111 } }
}

function save(path, run, status) {
  const temporary = `${path}.${process.pid}`
  writeFileSync(temporary, JSON.stringify({ ...run, status }), { mode: 0o600, flag: 'wx' })
  renameSync(temporary, path)
}

function cleanup(path, run) {
  if (!run.engineId || engine() !== run.engineId) throw new Error('Docker engine changed. Cleanup refused.')
  for (const { kind, ids } of inventory(run)) {
    if (ids.length) docker([kind, 'rm', ...(kind === 'container' ? ['-f', '-v'] : []), ...ids], `Could not remove private ${kind} objects. Retry down.`)
  }
  if (inventory(run).some(group => group.ids.length)) throw new Error('Private resources remain. Retry down.')
  save(path, run, 'stopped')
}

async function local(port, route, payload, timeout = 30_000) {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, {
    redirect: 'error', signal: AbortSignal.any([abort.signal, AbortSignal.timeout(timeout)]),
    ...(payload && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }),
  })
  if (!response.ok) throw new Error('Private endpoint unavailable.')
  return response.json()
}

async function rpc(run, method, params = [], timeout) {
  const reply = await local(run.anvilPort, '/', { jsonrpc: '2.0', id: 1, method, params }, timeout)
  return anvilResult(method, reply)
}

async function waitFor(description, seconds, ready) {
  const deadline = Date.now() + seconds * 1000
  while (Date.now() < deadline) {
    abort.signal.throwIfAborted()
    if (await ready()) return
    await delay(2500, undefined, { signal: abort.signal })
  }
  throw new Error(`Timed out waiting for ${description}.`)
}

async function health(run) {
  runningService(run, 'anvil')
  runningService(run, 'bigname-api')
  const runner = runningService(run, 'bigname-runner')
  if (docker(['inspect', '-f', '{{.State.Running}}', runner], 'Cannot inspect bigname.') !== 'true') {
    throw new Error('The bigname runner stopped.')
  }
  const head = BigInt(await rpc(run, 'eth_blockNumber'))
  if (BigInt(await rpc(run, 'eth_chainId')) !== BigInt(run.chainId)) throw new Error('Unexpected chain ID.')
  const view = await local(run.apiPort, '/v1/status', undefined, 10_000).catch(() => null)
  const indexed = BigInt(view?.data?.chains?.[run.chainId]?.indexed_block ?? 0)
  return head > 0n && indexed >= head
}

async function seed(run, contracts) {
  const anvil = runningService(run, 'anvil')
  await waitFor('Anvil', 180, () => docker(['inspect', '-f', '{{.State.Health.Status}}', anvil], 'Cannot inspect Anvil.') === 'healthy')
  const block = await rpc(run, 'eth_getBlockByNumber', ['latest', false])
  if (BigInt(block.number) !== BigInt(run.forkBlock) || BigInt(await rpc(run, 'eth_chainId')) !== BigInt(run.chainId)) {
    throw new Error('The local chain does not match the Sepolia fork.')
  }
  const depth = 64n
  const next = Math.max(Number(block.timestamp) + 1, Math.floor(Date.now() / 1000) - Number(depth) + 1)
  await rpc(run, 'evm_setNextBlockTimestamp', [next])
  // Anvil continues mining after its client times out.
  await rpc(run, 'anvil_mine', [`0x${depth.toString(16)}`, '0x1'], 5000).catch(error => {
    if (error.name !== 'TimeoutError') throw error
  })
  await waitFor('the initial blocks', 600, async () => BigInt(await rpc(run, 'eth_blockNumber')) >= BigInt(block.number) + depth)
  const accounts = await rpc(run, 'eth_accounts')
  if (accounts.length < 2) throw new Error('Anvil needs two unlocked test accounts.')
  for (const account of accounts.slice(0, 2)) {
    await rpc(run, 'anvil_setCode', [account, '0x'])
    await rpc(run, 'anvil_setBalance', [account, '0x21e19e0c9bab2400000'])
  }
  for (const [token, decimals] of [[contracts.usdc, 6n], [contracts.dai, 18n]]) {
    const owner = accounts[0]
    docker(['exec', '-e', 'ETH_RPC_URL=http://127.0.0.1:8545', anvil, 'cast', 'send', token.address,
      'mint(address,uint256)', owner, String(10_000n * 10n ** decimals), '--from', owner, '--unlocked'], 'Could not fund the wallet.')
  }
}

async function start(path, identity, ports) {
  if (ports[0] !== String(identity.anvilPort) || ports[1] !== String(identity.apiPort)) throw new Error('Ports do not match the Manager slot.')
  if (existsSync(path)) throw new Error('This chain instance already exists.')
  const engineId = engine()
  if (!engineId) throw new Error('Missing Docker engine ID.')
  if (!checkImage()) throw new Error(`Missing ${bignameImage}. To build it, run .agents/skills/verify-chain/scripts/build-bigname-image.mjs`)
  const forkBlock = Number(readFileSync(join(infra, 'fork-block'), 'utf8').trim())
  if (!Number.isSafeInteger(forkBlock) || forkBlock <= 0) throw new Error('Invalid fork block.')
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
  const choice = process.env.VERIFY_CHAIN_FOUNDRY_1_9 ?? '0'
  if (!['0', '1'].includes(choice)) throw new Error('Set VERIFY_CHAIN_FOUNDRY_1_9 to 0 or 1.')
  const run = { ...identity, forkBlock, bignameImage, engineId, status: 'starting', foundry19: choice === '1' }
  const up = prepare(run, infra)
  if (inventory(run).some(group => group.ids.length)) throw new Error('The Compose project already exists.')
  writeFileSync(path, JSON.stringify(run), { flag: 'wx', mode: 0o600 })
  try {
    abort.signal.throwIfAborted()
    up(['anvil'])
    await seed(run, contracts)
    up(['bigname-runner', 'bigname-api'])
    await waitFor('bigname to reach the head', 900, () => health(run))
    save(path, run, 'ready')
  } catch (error) {
    cleanup(path, run)
    throw error
  }
}

async function main([action, directory, ...ports]) {
  if (!directory || !['up', 'status', 'down'].includes(action) || ports.length !== (action === 'up' ? 2 : 0)) {
    throw new Error('Usage: verify-chain up INSTANCE_DIR RPC_PORT API_PORT | status INSTANCE_DIR | down INSTANCE_DIR')
  }
  const { path, identity } = instance(directory)
  if (action === 'up') return start(path, identity, ports)
  if (action === 'down' && !existsSync(path)) return
  const run = JSON.parse(readFileSync(path, 'utf8'))
  if (!Object.entries(identity).every(([key, value]) => run[key] === value) || !['starting', 'ready', 'stopped'].includes(run.status)) {
    throw new Error('The chain manifest does not match the instance.')
  }
  if (action === 'down') return run.status === 'stopped' ? undefined : cleanup(path, run)
  if (run.status !== 'ready' || !run.engineId || engine() !== run.engineId) throw new Error('The chain is not ready.')
  inventory(run)
  if (!await health(run)) throw new Error('The chain is not ready.')
  console.log(`Ready. Anvil port ${run.anvilPort}, bigname port ${run.apiPort}.`)
}

main(process.argv.slice(2)).catch(error => {
  console.error('verify-chain:', error instanceof SyntaxError ? 'Invalid stack or manifest JSON.' : error.message)
  process.exitCode = 1
})
