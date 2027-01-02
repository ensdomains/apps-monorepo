import { randomBytes } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  appEnvironment,
  cloudflareDrift,
} from '../skills/verify-manager/scripts/config.ts'
import {
  alive,
  checkServer,
  git,
  hash,
  home,
  isVite,
  listeners,
  locked,
  message,
  read,
  ready,
  root,
  scenario,
  startVite,
  stopVite,
  type Target,
  timestamp,
  usage,
  validateChecks,
  write,
} from './session.ts'

const PORT_BASE = 26550
const scripts = join(root, '.agents/skills/verify-manager/scripts')
const app = join(root, 'apps/manager')
const config = join(scripts, 'vite.verify.config.mjs')
const evidence = join(root, '.verify/manager')
const SSR_MARKER = 'placeholder=".eth"'
const { HOME, TMPDIR, VERIFY_MANAGER_STATE_ROOT } = process.env
const state =
  VERIFY_MANAGER_STATE_ROOT ||
  (TMPDIR && join(TMPDIR, 'verify-manager')) ||
  (HOME && join(HOME, '.local/state/verify-manager')) ||
  ''
const directory = (id: string) => join(state, 'instances', id)
const slotPath = (slot: number) => join(state, 'slots', String(slot))
export const portOf = (slot: number) => PORT_BASE + 5 * slot
const owner = (slot: number) => read(join(slotPath(slot), 'owner'))
const ownerText = (pid: number, id: string) =>
  `pid=${pid}\ninstance=${id}\nworktree=${root}\n`
type Instance = {
  readonly id: string
  readonly launcherPid?: number
  readonly slot: number
  readonly worktree: string
  readonly port: number
  readonly pgid: number | 'reserving' | 'pending'
  readonly stack: boolean // Persisted meta.json key shared with existing sessions.
  readonly url: string
  readonly network?: string
  readonly head: string
  readonly started: string
}
const meta = (id: string) => join(directory(id), 'meta.json')
const load = (id: string): Instance => JSON.parse(read(meta(id)))
const server = (m: Instance) => ({ pid: Number(m.pgid), port: m.port, config })
function instances() {
  const dir = join(state, 'instances')
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((id) => existsSync(meta(id)))
        .map(load)
    : []
}
function claim(slot: number, hasFork: boolean) {
  const record = owner(slot)
  const old = /^instance=([\w.-]+)$/m.exec(record)?.[1]
  if (alive(Number(/^pid=(\d+)$/m.exec(record)?.[1]))) return false
  // A dead server may still have a live private fork.
  if (
    old &&
    (existsSync(join(directory(old), 'chain.json')) ||
      (existsSync(meta(old)) && load(old).stack))
  )
    return false
  return Array.from(
    { length: hasFork ? 3 : 1 },
    (_, i) => portOf(slot) + i,
  ).every((port) => !listeners(port).length)
}
export async function managerFork(
  action: 'up' | 'down' | 'status',
  dir: string,
  signal: AbortSignal,
  port?: number,
  onPrepared?: () => void,
) {
  const id = basename(dir)
  const match = /^m([0-9])-\d{8}T\d{6}Z-[0-9a-f]{4}$/.exec(id)
  if (
    !match?.[1] ||
    resolve(dir) !== resolve(directory(id)) ||
    realpathSync(dir) !== join(realpathSync(state), 'instances', id)
  )
    throw new Error('Invalid Manager instance directory.')
  const slot = Number(match[1])
  const file = join(slotPath(slot), 'owner')
  if (
    realpathSync(file) !== join(realpathSync(state), 'slots', match[1], 'owner')
  )
    throw new Error('Refusing a linked slot owner.')
  const record = owner(slot)
  const pid = Number(/^pid=([1-9]\d*)\n/.exec(record)?.[1])
  if (!pid || record !== ownerText(pid, id))
    throw new Error('The Manager slot belongs to another run or worktree.')
  const path = join(dir, 'chain.json')
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info && (!info.isFile() || info.nlink !== 1))
    throw new Error('Refusing an unsafe manifest.')
  if (action === 'up' && port !== portOf(slot))
    throw new Error('Ports do not match the Manager slot.')
  const anvilPort = portOf(slot) + 1
  const { manageFork } = await import('../../e2e/infra/runtime/fork.ts')
  try {
    await manageFork(action, {
      path,
      identity: {
        id,
        project: `verify-chain-${id.toLowerCase()}`,
        anvilPort,
        apiPort: anvilPort + 1,
        chainId: 11155111,
      },
      accountCount: 2,
      onPrepared,
      signal,
    })
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new Error('Invalid stack or manifest JSON.')
    throw error
  }
}

function target(m: Instance): Target {
  return {
    app: 'manager',
    id: m.id,
    url: m.url,
    slot: m.slot,
    evidence,
    head: git('rev-parse', 'HEAD'),
    chain: m.stack ? directory(m.id) : undefined,
  }
}

async function stop(m: Instance, isLaunching = false) {
  const { id, slot, port, stack: hasFork } = m
  const dir = directory(id)
  const record = owner(slot)
  const savedPid = Number(read(join(dir, 'pid')))
  const pid = typeof m.pgid === 'number' ? m.pgid : savedPid
  const holder = Number(/^pid=(\d+)$/m.exec(record)?.[1])
  const isOwner = record === ownerText(holder, id)
  const hasManifest = existsSync(join(dir, 'chain.json'))
  const isBeforeHandoff = m.launcherPid === holder || typeof m.pgid !== 'number'
  if (!isLaunching && isOwner && isBeforeHandoff && alive(holder))
    throw new Error('Launch still in progress')
  if (hasFork || hasManifest) {
    // The launcher can die after persisting the child but before transferring the slot.
    const isInterrupted =
      hasManifest &&
      holder > 1 &&
      !alive(holder) &&
      savedPid === pid &&
      pid > 1 &&
      (m.launcherPid === holder ||
        (m.launcherPid === undefined && m.pgid === pid && !alive(pid)))
    if (
      !hasFork ||
      !isOwner ||
      port !== portOf(slot) ||
      (!isLaunching && pid && holder !== pid && !isInterrupted)
    ) {
      if (isLaunching)
        throw new Error('Stack ownership changed; refusing to signal')
      usage('Invalid stack ownership')
    }
    if (!hasManifest && (m.pgid !== 'reserving' || pid))
      throw new Error('Missing chain manifest')
  }
  if (pid) await stopVite({ pid, port, config })
  if (isOwner && !isLaunching && listeners(port).length)
    throw new Error(`Port ${port} is still in use`)
  if (hasManifest) {
    // If handoff failed, keep a retryable record for the fork without a Vite group.
    if (isLaunching && holder === process.pid) {
      write(meta(id), JSON.stringify({ ...m, pgid: 'pending' }))
      rmSync(join(dir, 'pid'), { force: true })
    }
    await managerFork('down', dir, new AbortController().signal)
  }
  const log = join(dir, 'server.log')
  if (existsSync(log))
    copyFileSync(log, join(evidence, 'logs', `${id}.server.log`))
  await locked(join(state, 'claim'), new AbortController().signal, async () => {
    rmSync(dir, { recursive: true, force: true })
    if (isOwner && owner(slot) === record)
      rmSync(slotPath(slot), { recursive: true })
  })
  console.log(`stopped ${id}; evidence: ${evidence}`)
}
async function launch(
  requested: string | undefined,
  hasFork: boolean,
  signal: AbortSignal,
) {
  if (requested !== undefined && !/^\d$/.test(requested))
    usage('Expected --slot 0 to 9')
  const head = git('rev-parse', 'HEAD')
  const drift = cloudflareDrift(read(join(app, 'vite.config.ts')))
  if (drift) throw new Error(drift)
  if (!existsSync(join(app, 'node_modules/vite/bin/vite.js')))
    throw new Error('Install Manager dependencies first')
  if (hasFork) {
    const { requireDocker } = await import('../../e2e/infra/runtime/docker.ts')
    requireDocker()
  }
  mkdirSync(join(state, 'slots'), { recursive: true })
  let m = await locked(join(state, 'claim'), signal, async () => {
    const slots = requested
      ? [Number(requested)]
      : Array.from({ length: 10 }, (_, i) => i)
    const slot = slots.find((k) => claim(k, hasFork))
    if (slot === undefined) throw new Error('No free Manager slot')
    const port = portOf(slot)
    const id = `m${slot}-${timestamp()}-${randomBytes(2).toString('hex')}`
    mkdirSync(directory(id), { recursive: true })
    mkdirSync(slotPath(slot), { recursive: true })
    write(join(slotPath(slot), 'owner'), ownerText(process.pid, id))
    const instance: Instance = {
      id,
      launcherPid: process.pid,
      slot,
      port,
      head,
      stack: hasFork,
      worktree: root,
      started: new Date().toISOString(),
      url: `http://127.0.0.1:${port}`,
      pgid: hasFork ? 'reserving' : 'pending',
      network: 'sepolia',
    }
    return instance
  })
  const { id, port, slot, url } = m
  const dir = directory(id)
  const cache = join(state, 'cache', hash(root), `slot-${slot}`)
  const tmp = join(evidence, 'tsr-tmp', `slot-${slot}`)
  try {
    write(meta(id), JSON.stringify(m))
    for (const folder of [
      'vite',
      'home',
      'wrangler-cache',
      'miniflare-cache',
      'registry',
      'wrangler-state',
      'wrangler-logs',
      'node-compile-cache',
    ])
      mkdirSync(join(cache, folder), { recursive: true })
    mkdirSync(tmp, { recursive: true })
    if (hasFork) {
      console.log(`Starting private fork for ${id}`)
      await managerFork('up', dir, signal, port, () => {
        m = { ...m, pgid: 'pending' }
        write(meta(id), JSON.stringify(m))
      })
    }
    const env = {
      ...appEnvironment(hasFork ? port : undefined),
      HOME: `${cache}/home`,
      TZ: 'UTC',
      BROWSER: 'none',
      VITE_ENS_NETWORK: 'sepolia',
      DO_NOT_TRACK: '1',
      XDG_CONFIG_HOME: `${cache}/home/.config`,
      XDG_CACHE_HOME: `${cache}/home/.cache`,
      XDG_DATA_HOME: `${cache}/home/.local/share`,
      NODE_COMPILE_CACHE: `${cache}/node-compile-cache`,
      WRANGLER_SEND_METRICS: 'false',
      WRANGLER_LOG_PATH: `${cache}/wrangler-logs`,
      WRANGLER_CACHE_DIR: `${cache}/wrangler-cache`,
      MINIFLARE_CACHE_DIR: `${cache}/miniflare-cache`,
      MINIFLARE_REGISTRY_PATH: `${cache}/registry`,
      WRANGLER_REGISTRY_PATH: `${cache}/registry`,
      TSR_TMP_DIR: tmp,
      VERIFY_MANAGER_APP_DIR: app,
      VERIFY_MANAGER_CACHE: cache,
      ...(hasFork ? { VERIFY_MANAGER_STACK_PORT: String(port) } : {}),
    }
    const pid = startVite(app, env, join(dir, 'server.log'), config, port, [
      'dev',
      '--configLoader',
      'native',
      '--mode',
      'development',
    ])
    m = { ...m, pgid: pid }
    write(join(dir, 'pid'), String(pid))
    try {
      write(
        meta(id),
        JSON.stringify({
          ...m,
          cache,
          mode: 'development',
          ports: Array.from({ length: 5 }, (_, i) => port + i),
        }),
      )
    } catch {
      throw new Error('could not write meta')
    }
    if (owner(slot) !== ownerText(process.pid, id))
      throw new Error('Slot ownership changed')
    write(join(slotPath(slot), 'owner'), ownerText(pid, id))
    await ready(server(m), signal, SSR_MARKER, 240)
    const out = join(evidence, 'logs', `${id}-warmup`)
    try {
      await scenario(
        target(m),
        join(scripts, 'warmup.mjs'),
        signal,
        { out, timeout: '180' },
        join(dir, 'warmup.out'),
      )
    } catch {
      throw new Error(`warm-up page load failed (see ${out})`)
    }
    console.log(
      `instance:   ${id}\nurl:        ${url}\nslot:       ${slot}\npgid:       ${pid}\nevidence:   ${evidence}`,
    )
  } catch (error) {
    try {
      await stop(m, true)
    } catch (cleanup) {
      console.error(`${message(cleanup)}; retry: pnpm verify stop ${id}`)
    }
    throw error
  }
}
async function doctor(m: Instance, signal: AbortSignal) {
  const checks = [
    () => checkServer(server(m)),
    async () => {
      if (!(await home(m.port, signal)).includes(SSR_MARKER))
        throw new Error('Missing SSR marker')
    },
    () => {
      console.log(
        `HEAD ${git('rev-parse', 'HEAD')}, ${git('status', '--porcelain').split('\n').filter(Boolean).length} changed files`,
      )
    },
  ]
  if (m.stack) checks.push(() => managerFork('status', directory(m.id), signal))
  const failures: string[] = []
  for (const check of checks) {
    try {
      await check()
    } catch (error) {
      failures.push(message(error))
    }
  }
  const legacy = [
    '.env',
    '.env.local',
    '.env.development',
    '.env.development.local',
  ]
    .map(
      (file) =>
        read(join(app, file)).match(/^VITE_ENS_NETWORK=["']?([\w-]+)/m)?.[1],
    )
    .filter(Boolean)
    .at(-1)
  console.log(
    `network ${m.stack ? 'sepolia-fork' : (m.network ?? legacy ?? 'unknown')}`,
  )
  for (const failure of failures) console.log(`FAIL ${failure}`)
  if (failures.length) throw new Error('DOCTOR FAIL')
  console.log(`DOCTOR PASS (${m.id})`)
}
function ensureEvidence() {
  for (const folder of ['runs', 'logs'])
    mkdirSync(join(evidence, folder), { recursive: true })
  const ignore = join(root, '.verify/.gitignore')
  if (!existsSync(ignore)) write(ignore, '*\n')
}
export async function manager(
  action: string,
  args: readonly string[],
  signal: AbortSignal,
) {
  if (!state) usage('Set HOME, TMPDIR or VERIFY_MANAGER_STATE_ROOT')
  if (action === 'help')
    return console.log(`State root: ${state}. Evidence: ${evidence}`)
  if (action === 'list' && !args.length) return console.table(instances())
  if (action === 'doctor' && !args.length) {
    const local = instances().filter((m) => m.worktree === root)
    const [instance] = local
    if (!instance || local.length !== 1) usage('Specify a session ID')
    return doctor(instance, signal)
  }
  if (action !== 'start') usage('Expected manager start or manager list')
  const { values } = parseArgs({
    args,
    options: { slot: { type: 'string' }, fork: { type: 'boolean' } },
  })
  ensureEvidence()
  await launch(values.slot, Boolean(values.fork), signal)
}
export async function managerSession(
  id: string,
  action: string,
  signal: AbortSignal,
  checks?: ReadonlySet<string>,
) {
  if (!state) usage('Set HOME, TMPDIR or VERIFY_MANAGER_STATE_ROOT')
  if (!/^m\d-[\w.-]+$/.test(id) || !existsSync(meta(id)))
    usage('Specify a valid Manager session ID')
  const m = load(id)
  if (m.worktree !== root) usage(`Instance belongs to ${m.worktree}`)
  if (
    m.id !== id ||
    !id.startsWith(`m${m.slot}-`) ||
    m.port !== portOf(m.slot) ||
    (m.url && m.url !== `http://127.0.0.1:${m.port}`)
  )
    usage(m.stack ? 'Invalid stack ownership' : 'Invalid instance metadata')

  if (action === 'stop') {
    ensureEvidence()
    return stop(m)
  }
  if (action === 'status') usage('Use doctor for Manager')
  if (action === 'doctor') return doctor(m, signal)
  const current = target(m)
  if (checks) validateChecks(current, checks)
  if (action !== 'drive') await doctor(m, signal)
  if (!owner(m.slot).split('\n').includes(`instance=${id}`))
    usage('Manager lost its slot')
  if (!isVite(server(m))) usage('Manager is not running on the slot')
  if (!m.stack && existsSync(join(directory(id), 'chain.json')))
    usage('Unexpected chain manifest')
  if (action === 'drive') checkServer(server(m))
  ensureEvidence()
  return current
}
