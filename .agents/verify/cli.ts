import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const manager = '.agents/verify/manager.ts'
const explorer = '.agents/verify/explorer.ts'
const usage = `pnpm verify manager start [--fork]
pnpm verify explorer start [--fork | --preview]
pnpm verify check <session> [search]
pnpm verify stop <session>`

async function run(command: string, args: string[], env = process.env) {
  const child = spawn(process.execPath, [command, ...args], {
    cwd: root,
    env,
    stdio: 'inherit',
  })
  const terminate = () => child.kill('SIGTERM')
  process.once('SIGTERM', terminate)
  process.once('SIGINT', terminate)
  try {
    const [code] = await once(child, 'close')
    if (code !== 0) process.exit(code ?? 1)
  } finally {
    process.off('SIGTERM', terminate)
    process.off('SIGINT', terminate)
  }
}

async function main([command, id, option, ...extra]: string[]) {
  if (!command || command === '--help') return console.log(usage)
  if (extra.length) throw new Error(usage)
  if (id === 'start') {
    if (command === 'manager' && (!option || option === '--fork')) {
      return run(manager, option ? ['launch', '--stack'] : ['launch'])
    }
    if (
      command === 'explorer' &&
      (!option || option === '--fork' || option === '--preview')
    ) {
      const mode =
        option === '--fork'
          ? 'stack'
          : option === '--preview'
            ? 'preview'
            : 'dev'
      return run(explorer, ['launch', mode])
    }
    throw new Error(usage)
  }
  const stop = command === 'stop'
  if (
    (!stop && command !== 'check') ||
    (option && (stop || option !== 'search'))
  )
    throw new Error(usage)

  // Only derive URLs from a session ID after the launcher verifies process and port ownership.
  const slot = /^m(\d)-\d{8}T\d{6}Z-[a-f0-9]{4}$/.exec(id)
  const portal = /^\d{8}T\d{6}Z-(dev|preview|stack)-(\d+)-\d+$/.exec(id)
  if (slot) {
    await run(manager, [stop ? 'stop' : 'doctor', '--instance', id])
  } else if (portal) {
    const dir = resolve(
      process.env.VERIFY_EXPLORER_HOME || '/tmp/verify-explorer',
      'runs',
      id,
    )
    if (stop) return run(explorer, ['stop', dir])
    await run(explorer, ['doctor', dir, '--before-browser'])
  } else {
    throw new Error(usage)
  }
  if (stop) return
  const port = slot ? 26550 + 5 * Number(slot[1]) : Number(portal?.[2])
  const env = {
    ...process.env,
    NO_COLOR: undefined,
    VERIFY_APP: slot ? 'manager' : 'explorer',
    VERIFY_PORT: String(port),
    VERIFY_SESSION: id,
    VERIFY_CHECK_ID: randomUUID(),
  }
  return run(
    'e2e/node_modules/@playwright/test/cli.js',
    ['test', '--config=e2e/verification/playwright.config.ts'],
    env,
  )
}

try {
  await main(process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Verification failed')
  process.exitCode = 2
}
