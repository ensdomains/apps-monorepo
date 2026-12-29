#!/usr/bin/env node
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { manageFork } from '../../../../e2e/infra/runtime/chain.ts'

const worktree = resolve(import.meta.dirname, '../../../..')
const root = process.env.VERIFY_MANAGER_STATE_ROOT || join(process.env.TMPDIR || '/tmp', 'verify-manager')
const abort = new AbortController()
for (const signal of ['SIGINT', 'SIGHUP', 'SIGTERM']) process.once(signal, () => abort.abort())

function instance(directory:string) {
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
  return { path, identity: { id, project: `verify-chain-${id.toLowerCase()}`, anvilPort, apiPort: anvilPort + 1, chainId: 11155111 } as const }
}


async function main([action, directory, ...ports]:string[]) {
  if (!directory || (action !== 'up' && action !== 'down' && action !== 'status') || ports.length !== (action === 'up' ? 2 : 0)) {
    throw new Error('Usage: chain.ts up INSTANCE_DIR RPC_PORT API_PORT | status INSTANCE_DIR | down INSTANCE_DIR')
  }
  const { path, identity } = instance(directory)

  if (action === "up" && (ports[0] !== String(identity.anvilPort) || ports[1] !== String(identity.apiPort))) throw new Error('Ports do not match the Manager slot.')
  await manageFork(action, {path, identity, accountCount:2, signal:abort.signal})
  if (action === 'status') console.log(`Ready. Anvil port ${identity.anvilPort}, bigname port ${identity.apiPort}.`)
}

main(process.argv.slice(2)).catch(error => {
  console.error('Sepolia fork:', error instanceof SyntaxError ? 'Invalid stack or manifest JSON.' : error.message)
  process.exitCode = 1
})
