import { randomBytes } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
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
  main,
  message,
  read,
  ready,
  root,
  run,
  startVite,
  stopVite,
  timestamp,
  usage,
  write,
} from './session.ts'

const portBase = 26550
const scripts = join(root, '.agents/skills/verify-manager/scripts')
const app = join(root, 'apps/manager')
const config = join(scripts, 'vite.verify.config.mjs')
const chain = join(scripts, 'chain.ts')
const drive = join(scripts, 'drive.mjs')
const evidence = join(root, '.verify/manager')
const marker = 'placeholder=".eth"'
const { HOME, TMPDIR, VERIFY_MANAGER_STATE_ROOT } = process.env
const state =
  VERIFY_MANAGER_STATE_ROOT ||
  (TMPDIR
    ? join(TMPDIR, 'verify-manager')
    : HOME
      ? join(HOME, '.local/state/verify-manager')
      : '')
const directory = (id: string) => join(state, 'instances', id)
const slotPath = (slot: number) => join(state, 'slots', String(slot))
const portOf = (slot: number) => portBase + 5 * slot
const owner = (slot: number) => read(join(slotPath(slot), 'owner'))
const ownerText = (pid: number, id: string) =>
  `pid=${pid}\ninstance=${id}\nworktree=${root}\n`
type Instance = {
  id: string
  slot: number
  worktree: string
  port: number
  pgid: number | 'pending'
  stack: boolean
  url: string
  network?: string
  head: string
  started: string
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
function claim(slot: number, stack: boolean) {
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
    { length: stack ? 3 : 1 },
    (_, i) => portOf(slot) + i,
  ).every((port) => !listeners(port).length)
}
async function stop(m: Instance, launching = false) {
  const { id, slot, port, stack } = m
  const dir = directory(id)
  const record = owner(slot)
  const pid = m.pgid === 'pending' ? Number(read(join(dir, 'pid'))) : m.pgid
  const holder = Number(/^pid=(\d+)$/m.exec(record)?.[1])
  const owns = record === ownerText(holder, id)
  const fork = existsSync(join(dir, 'chain.json'))
  if (stack || fork) {
    if (
      !stack ||
      !owns ||
      port !== portOf(slot) ||
      (!launching && (pid ? holder !== pid : alive(holder)))
    ) {
      if (launching)
        throw new Error('Stack ownership changed; refusing to signal')
      usage('Invalid stack ownership')
    }
    if (!launching && !fork && m.pgid !== 'pending')
      throw new Error('Missing chain manifest')
  }
  if (pid) await stopVite({ pid, port, config })
  if (owns && !launching && listeners(port).length)
    throw new Error(`Port ${port} is still in use`)
  if (fork) {
    // If handoff failed, keep a retryable record for the fork without a Vite group.
    if (launching && holder === process.pid) {
      write(meta(id), JSON.stringify({ ...m, pgid: 'pending' }))
      rmSync(join(dir, 'pid'), { force: true })
    }
    await run(chain, ['down', dir], new AbortController().signal)
  }
  const log = join(dir, 'server.log')
  if (existsSync(log))
    copyFileSync(log, join(evidence, 'logs', `${id}.server.log`))
  rmSync(dir, { recursive: true, force: true })
  if (owns && owner(slot) === record)
    rmSync(slotPath(slot), { recursive: true })
  console.log(`stopped ${id}; evidence: ${evidence}`)
}
async function launch(
  requested: string | undefined,
  stack: boolean,
  signal: AbortSignal,
) {
  if (requested !== undefined && !/^\d$/.test(requested))
    usage('Expected --slot 0 to 9')
  const head = git('rev-parse', 'HEAD')
  const drift = cloudflareDrift(read(join(app, 'vite.config.ts')))
  if (drift) throw new Error(drift)
  if (!existsSync(join(app, 'node_modules/vite/bin/vite.js')))
    throw new Error('Install Manager dependencies first')
  mkdirSync(join(state, 'slots'), { recursive: true })
  const m = await locked(join(state, 'claim'), signal, async () => {
    const slots = requested
      ? [Number(requested)]
      : Array.from({ length: 10 }, (_, i) => i)
    const slot = slots.find((k) => claim(k, stack))
    if (slot === undefined) throw new Error('No free Manager slot')
    const port = portOf(slot)
    const id = `m${slot}-${timestamp()}-${randomBytes(2).toString('hex')}`
    mkdirSync(directory(id), { recursive: true })
    mkdirSync(slotPath(slot), { recursive: true })
    write(join(slotPath(slot), 'owner'), ownerText(process.pid, id))
    const instance: Instance = {
      id,
      slot,
      port,
      head,
      stack,
      worktree: root,
      started: new Date().toISOString(),
      url: `http://127.0.0.1:${port}`,
      pgid: 'pending',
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
    if (stack) {
      console.log(`Starting private fork for ${id}`)
      await run(chain, ['up', dir, String(port + 1), String(port + 2)], signal)
    }
    const env = {
      ...appEnvironment(stack ? port : undefined),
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
      ...(stack ? { VERIFY_MANAGER_STACK_PORT: String(port) } : {}),
    }
    const pid = startVite(app, env, join(dir, 'server.log'), config, port, [
      'dev',
      '--configLoader',
      'native',
      '--mode',
      'development',
    ])
    m.pgid = pid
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
    await ready(server(m), signal, marker, 240)
    const out = join(evidence, 'logs', `${id}-warmup`)
    try {
      await run(
        process.execPath,
        [
          drive,
          join(scripts, 'warmup.mjs'),
          '--base-url',
          url,
          '--worktree',
          root,
          '--evidence',
          evidence,
          '--out',
          out,
          '--instance',
          id,
          '--slot',
          String(slot),
          '--head',
          head,
          '--viewport',
          'desktop',
          '--timeout',
          '180',
          ...(stack ? ['--chain', dir] : []),
        ],
        signal,
        { log: join(dir, 'warmup.out') },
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
      console.error(
        `${message(cleanup)}; retry: verify-manager stop --instance ${id}`,
      )
    }
    throw error
  }
}
async function doctor(m: Instance, signal: AbortSignal) {
  const failures: string[] = []
  const check = async (fn: () => unknown) => {
    try {
      await fn()
    } catch (error) {
      failures.push(message(error))
    }
  }
  await check(() => checkServer(server(m)))
  await check(async () => {
    if (!(await home(m.port, signal)).includes(marker))
      throw new Error('Missing SSR marker')
  })
  await check(() => {
    console.log(
      `HEAD ${git('rev-parse', 'HEAD')}, ${git('status', '--porcelain').split('\n').filter(Boolean).length} changed files`,
    )
  })
  if (m.stack)
    await check(() => run(chain, ['status', directory(m.id)], signal))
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
await main(async ([action = 'help', ...args], signal) => {
  if (!state) usage('Set HOME, TMPDIR or VERIFY_MANAGER_STATE_ROOT')
  process.env.VERIFY_MANAGER_STATE_ROOT = state
  if (action === 'help' || action === '--help')
    return console.log(
      `verify-manager launch [--slot 0-9] [--stack] | list | doctor | drive SCRIPT [--wallet] | stop --instance ID\nState root: ${state}. Evidence: ${evidence}`,
    )
  if (action === 'list') return console.table(instances())
  const string = { type: 'string' } as const
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      slot: string,
      mode: string,
      stack: { type: 'boolean' },
      instance: string,
      viewport: string,
      label: string,
      consent: string,
      timeout: string,
      wallet: { type: 'boolean' },
    },
  })
  if (positionals.length !== (action === 'drive' ? 1 : 0))
    usage('Unexpected arguments')
  if (action === 'launch' || action === 'drive' || action === 'stop') {
    for (const folder of ['runs', 'logs'])
      mkdirSync(join(evidence, folder), { recursive: true })
    const ignore = join(root, '.verify/.gitignore')
    if (!existsSync(ignore)) write(ignore, '*\n')
  }
  if (action === 'launch') {
    if (v.mode && v.mode !== 'development')
      usage('Only development mode is supported')
    return launch(v.slot, Boolean(v.stack), signal)
  }
  let id = v.instance || process.env.VERIFY_MANAGER_INSTANCE || ''
  if (!id && action === 'doctor') {
    const local = instances().filter((m) => m.worktree === root)
    if (local.length === 1) id = local[0].id
  }
  if (!/^m\d-[\w.-]+$/.test(id) || !existsSync(meta(id)))
    usage('Specify a valid --instance ID')
  const m = load(id)
  if (m.worktree !== root) usage(`Instance belongs to ${m.worktree}`)
  if (
    m.id !== id ||
    !id.startsWith(`m${m.slot}-`) ||
    m.port !== portOf(m.slot) ||
    (m.url && m.url !== `http://127.0.0.1:${m.port}`)
  )
    usage(m.stack ? 'Invalid stack ownership' : 'Invalid instance metadata')
  if (action === 'stop') return stop(m)
  if (action === 'doctor') return doctor(m, signal)
  if (action !== 'drive') usage('Unknown command')
  const file = realpathSync(resolve(positionals[0]))
  if (!file.endsWith('.mjs') || file.startsWith(`${resolve(scripts, '..')}/`))
    usage('Use an .mjs script outside the skill')
  const head = git('rev-parse', 'HEAD')
  if (!owner(m.slot).split('\n').includes(`instance=${id}`))
    usage('Manager lost its slot')
  if (!isVite(server(m))) usage('Manager is not running on the slot')
  if (!m.stack && (v.wallet || existsSync(join(directory(id), 'chain.json'))))
    usage('--wallet requires launch --stack')
  await run(
    process.execPath,
    [
      ...(v.wallet ? ['--experimental-transform-types'] : []),
      drive,
      file,
      '--base-url',
      m.url,
      '--worktree',
      root,
      '--evidence',
      evidence,
      '--instance',
      id,
      '--slot',
      String(m.slot),
      '--head',
      head,
      ...(m.stack ? ['--chain', directory(id)] : []),
      ...(v.wallet ? ['--wallet', 'true'] : []),
      '--viewport',
      v.viewport ?? 'desktop',
      '--consent',
      v.consent ?? 'denied',
      ...(v.label ? ['--label', v.label] : []),
      ...(v.timeout ? ['--timeout', v.timeout] : []),
    ],
    signal,
  )
})
