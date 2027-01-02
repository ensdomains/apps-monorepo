import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export const root = resolve(import.meta.dirname, '../..')
export const timestamp = () =>
  new Date().toISOString().replace(/[-:]|\.\d+/g, '')
export const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex').slice(0, 10)
export const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error)
export function usage(text: string): never {
  process.exitCode = 2
  throw new Error(text)
}
export function write(path: string, text: string) {
  const tmp = `${path}.${process.pid}`
  writeFileSync(tmp, text, { mode: 0o600 })
  renameSync(tmp, path)
}
export const read = (path: string) =>
  existsSync(path) ? readFileSync(path, 'utf8') : ''
export function command(
  bin: string,
  args: readonly string[],
  allowed: readonly number[] = [0],
) {
  const result = spawnSync(bin, args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, LC_ALL: 'C.UTF-8' },
  })
  if (result.error) throw result.error
  if (result.status === null || !allowed.includes(result.status))
    throw new Error(`${bin} ${args[0]} failed`)
  return result.stdout.trim()
}
export function git(...args: readonly string[]) {
  try {
    return command('git', ['--no-optional-locks', '-C', root, ...args])
  } catch {
    throw new Error(
      `cannot read Git ${args[0] === 'rev-parse' ? 'HEAD' : args[0]}`,
    )
  }
}
export function alive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

function lockError(error: unknown, ...codes: readonly string[]) {
  return (
    error instanceof Error &&
    'code' in error &&
    codes.includes(String(error.code))
  )
}

// Remove only the observed token. rmdir cannot remove a new owner's nonempty directory.
function release(path: string, token: string) {
  rmSync(join(path, token), { force: true })
  try {
    rmdirSync(path)
  } catch (error) {
    if (!lockError(error, 'ENOENT', 'ENOTEMPTY', 'EEXIST')) throw error
  }
}

function reclaim(path: string) {
  try {
    const [token] = readdirSync(path)
    if (!token) return
    // Older launchers wrote the PID into a fixed file.
    const pid = Number(
      token === 'pid'
        ? readFileSync(join(path, token), 'utf8')
        : token.replace(/^pid\./, '').split('-')[0],
    )
    if (pid && !alive(pid)) release(path, token)
  } catch (error) {
    if (!lockError(error, 'ENOENT')) throw error
  }
}

// Publish an already populated directory: rename cannot replace a nonempty lock.
export async function locked<T>(
  path: string,
  signal: AbortSignal,
  run: () => Promise<T>,
): Promise<T> {
  const pending = mkdtempSync(`${path}.pending-`)
  const token = `${process.pid}-${pending.slice(-6)}`
  const deadline = Date.now() + 240000
  try {
    writeFileSync(join(pending, token), '')
    for (;;) {
      signal.throwIfAborted()
      try {
        renameSync(pending, path)
        break
      } catch (error) {
        if (!lockError(error, 'ENOTEMPTY', 'EEXIST')) throw error
      }
      reclaim(path)
      if (Date.now() > deadline) throw new Error(`Timed out acquiring ${path}`)
      await delay(100, undefined, { signal })
    }
  } catch (error) {
    rmSync(pending, { recursive: true, force: true })
    throw error
  }
  try {
    return await run()
  } finally {
    release(path, token)
  }
}

export async function run(
  bin: string,
  args: readonly string[],
  signal: AbortSignal,
  options: {
    readonly cwd?: string
    readonly env?: Readonly<NodeJS.ProcessEnv>
    readonly log?: string
  } = {},
) {
  signal.throwIfAborted()
  const fd = options.log ? openSync(options.log, 'w') : undefined
  const child = spawn(bin, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: fd === undefined ? 'inherit' : ['ignore', fd, fd],
  })
  if (fd !== undefined) closeSync(fd)
  const abort = () => child.kill('SIGTERM')
  signal.addEventListener('abort', abort, { once: true })
  try {
    const [code] = await once(child, 'close')
    signal.throwIfAborted()
    if (code !== 0)
      throw new Error(
        `${bin} exited ${code}${options.log ? ` (see ${options.log})` : ''}`,
      )
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export type Server = {
  readonly pid: number
  readonly port: number
  readonly config: string
}
export function startVite(
  app: string,
  env: Readonly<NodeJS.ProcessEnv>,
  log: string,
  config: string,
  port: number,
  args: readonly string[],
) {
  const fd = openSync(log, 'w')
  try {
    const child = spawn(
      process.execPath,
      [
        join(app, 'node_modules/vite/bin/vite.js'),
        ...args,
        '--config',
        config,
        '--port',
        String(port),
        '--strictPort',
        '--host',
        '127.0.0.1',
      ],
      {
        cwd: app,
        env,
        detached: true,
        stdio: ['ignore', fd, fd],
      },
    )
    if (!child.pid) throw new Error('Could not start Vite')
    child.unref()
    return child.pid
  } finally {
    closeSync(fd)
  }
}
function members(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 1)
    throw new Error('Invalid process group')
  return command('ps', ['-A', '-o', 'pid=,pgid='])
    .split('\n')
    .flatMap((line) => {
      const [member, group] = line.trim().split(/\s+/).map(Number)
      return group === pid && member !== undefined ? [member] : []
    })
}
function processCommand(pid: number) {
  return command('ps', ['-ww', '-o', 'command=', '-p', String(pid)], [0, 1])
}
export function isVite({ pid, port, config }: Server) {
  const cmd = `${processCommand(pid)} `
  return (
    cmd.includes(`--config ${config} `) &&
    cmd.includes(`--port ${port} `) &&
    cmd.includes('vite')
  )
}
export function listeners(port: number) {
  return command('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], [0, 1])
    .split(/\s+/)
    .filter(Boolean)
    .map(Number)
}
export async function stopVite(server: Server) {
  const group = members(server.pid)
  if (!group.length) return
  const ours = (pid: number) => processCommand(pid).includes(`${root}/`)
  if (!(group.includes(server.pid) ? isVite(server) : group.every(ours)))
    throw new Error('Unrecognized process group; refusing to signal')
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    if (signal === 'SIGKILL' && !members(server.pid).every(ours))
      throw new Error('Unknown group member; refusing SIGKILL')
    try {
      process.kill(-server.pid, signal)
    } catch (error) {
      if (
        !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
      )
        throw error
    }
    for (let i = 0; i < 60; i++) {
      await delay(250)
      const remaining = members(server.pid)
      if (!remaining.length) return
      if (!remaining.every(ours))
        throw new Error('Unknown group member; refusing SIGKILL')
    }
  }
  throw new Error('Vite group still running')
}
export function checkServer(server: Server) {
  const { pid, port } = server
  const group = members(pid)
  const low =
    process.platform === 'darwin'
      ? Number(command('sysctl', ['-n', 'net.inet.ip.portrange.first']))
      : Number(read('/proc/sys/net/ipv4/ip_local_port_range').split(/\s+/)[0])
  const sockets = command(
    'lsof',
    ['-nP', '-a', '-g', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fpcn'],
    [0, 1],
  )
  let hasAppListener = false,
    name = ''
  for (const line of sockets.split('\n')) {
    if (line.startsWith('c')) name = line.slice(1)
    if (!line.startsWith('n')) continue
    const addr = line.slice(1)
    if (addr === `127.0.0.1:${port}`) hasAppListener = true
    else if (
      !/^127\.0\.0\.1:\d+$/.test(addr) ||
      Number(addr.split(':')[1]) < low ||
      !['node', 'MainThread', 'node-MainThread', 'workerd'].includes(name)
    )
      throw new Error(`Unexpected listener ${addr}`)
    console.log(`PASS listener ${addr}`)
  }
  if (
    !hasAppListener ||
    !group.includes(pid) ||
    !isVite(server) ||
    listeners(port).some((p) => !group.includes(p))
  )
    throw new Error(`Vite does not own port ${port}`)
}
export async function home(port: number, signal: AbortSignal) {
  const response = await fetch(`http://127.0.0.1:${port}/`, {
    headers: { accept: 'text/html' },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  })
  if (response.status !== 200)
    throw new Error(`GET / returned ${response.status}`)
  return response.text()
}
export async function ready(
  server: Server,
  signal: AbortSignal,
  marker: string,
  seconds: number,
) {
  const deadline = Date.now() + seconds * 1000
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    if (!alive(server.pid))
      throw new Error('vite exited before the app answered')
    // Vite can refuse connections while starting; retry until the readiness deadline.
    const html = await home(server.port, signal).catch(() => '')
    if (html.includes(marker)) {
      const group = members(server.pid)
      for (const pid of listeners(server.port))
        if (!group.includes(pid))
          throw new Error(
            `port ${server.port} is served by pid ${pid}, not by this instance`,
          )
      return
    }
    await delay(500, undefined, { signal })
  }
  throw new Error(`Vite did not serve ${marker} within ${seconds}s`)
}
export type Target = {
  readonly app: 'manager' | 'explorer'
  readonly id: string
  readonly url: string
  readonly evidence: string
  readonly head: string
  readonly slot?: number
  readonly mode?: string
  readonly chain?: string
}

export function availableChecks({
  app,
  chain,
  mode,
}: Pick<Target, 'app' | 'chain' | 'mode'>) {
  if (chain) return ['search']
  if (app === 'manager')
    return ['search', 'profile', 'search-results', 'registration', 'renewal']
  return [
    'search',
    'name-overview',
    'search-results',
    'address',
    'records',
    'subnames',
    ...(mode === 'preview' ? ['link-previews'] : []),
  ]
}

export function checkProjects(viewport: string, names: ReadonlySet<string>) {
  if (viewport === 'both') return []
  return names.has('link-previews') ? [viewport, 'worker'] : [viewport]
}

export function validateChecks(target: Target, names: ReadonlySet<string>) {
  const available = availableChecks(target)
  for (const name of names) {
    if (!available.includes(name))
      usage(
        `Unavailable check for this session: ${name}. Choose ${available.join(', ')}.`,
      )
  }
}

// Keep each scenario in a fresh process: scripts may install timers, throw or exit.
export async function scenario(
  target: Target,
  script: string,
  signal: AbortSignal,
  flags: Readonly<Record<string, string | boolean | undefined>> = {},
  log?: string,
) {
  const { app, id, url, evidence, head, slot, mode, chain } = target
  const options = {
    app,
    instance: id,
    'base-url': url,
    evidence,
    worktree: root,
    head,
    slot: slot === undefined ? undefined : String(slot),
    mode,
    chain,
    ...flags,
  }
  await run(
    process.execPath,
    [join(import.meta.dirname, 'drive.mjs'), script, JSON.stringify(options)],
    signal,
    { log },
  )
}

export async function main(
  fn: (args: readonly string[], signal: AbortSignal) => Promise<void>,
) {
  process.umask(0o077)
  const controller = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
    process.on(signal, () => controller.abort())
  try {
    if (process.versions.node.split('.')[0] !== '24')
      usage('Node 24 is required')
    await fn(process.argv.slice(2), controller.signal)
  } catch (error) {
    console.error(message(error))
    process.exitCode ??= 1
  }
}
