import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { docker, requireBignameImage } from '../../e2e/infra/runtime/docker.ts'
import { manageFork, readReadyFork } from '../../e2e/infra/runtime/fork.ts'
import { forkClients } from '../../e2e/infra/runtime/seed.ts'
import { chainCommand, probe } from './inspect.ts'
import {
  alive,
  checkServer,
  git,
  hash,
  home,
  listeners,
  locked,
  message,
  read,
  ready,
  root,
  run,
  scenario,
  startVite,
  stopVite,
  type Target,
  timestamp,
  usage,
  write,
} from './session.ts'

const scripts = join(root, '.agents/skills/verify-explorer/scripts')
const app = join(root, 'apps/portal')
const config = join(scripts, 'vite.verify.config.mjs')
const title = '<title>ENS Explorer App</title>'
const WALLETS = [
  '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
  '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
  '0x90F79bf6EB2c4f870365E785982E1f101E93b906',
]
const state = resolve(
  process.env.VERIFY_EXPLORER_HOME || '/tmp/verify-explorer',
)
const runs = join(state, 'runs')
const slot = (port: number) => join(state, 'slots', String(port))
const claim = (port: number) => join(slot(port), 'claim')
type Session = {
  readonly id: string
  readonly checkout: string
  readonly mode: 'dev' | 'preview' | 'stack'
  readonly port: number
  readonly claims: readonly number[]
  readonly url: string
  readonly status: 'reserving' | 'starting' | 'running' | 'stopped'
  readonly launcherPid: number
  readonly pid?: number
  readonly noApp: boolean // Persisted run.json key shared with existing sessions.
  readonly head: string
  readonly fingerprint: string
  readonly startedAt: string
  readonly readyAt?: string
  readonly readyMs?: number
  readonly failure?: string
}
const directory = (s: Session) => join(runs, s.id)
function save(s: Session & { readonly stack?: unknown }) {
  const { stack: _legacy, ...session } = s
  write(join(directory(s), 'run.json'), JSON.stringify(session, null, 2))
}
const server = (s: Session) => ({ pid: s.pid ?? 0, port: s.port, config })
const launching = (s: Session) => !s.readyAt && alive(s.launcherPid)
const live = (s: Session) => launching(s) || (s.pid && alive(s.pid))
function load(dir: string): Session {
  const file = join(dir, 'run.json')
  if (!existsSync(file)) usage(`no run.json in ${dir}`)
  const s: Session = JSON.parse(read(file))
  if (
    !/^\d{8}T\d{6}Z-(dev|preview|stack)-\d+-\d+$/.test(s.id) ||
    s.id !== basename(dir) ||
    dirname(realpathSync(dir)) !== realpathSync(runs) ||
    s.checkout !== root
  )
    usage('Run belongs to another checkout or state directory')
  if (
    !s.id.endsWith(`-${s.mode}-${s.port}-${s.launcherPid}`) ||
    s.claims.length !== (s.mode === 'stack' ? 3 : 1) ||
    !s.claims.every((p) => Number.isInteger(p) && p >= 1024 && p <= 65535) ||
    s.claims[0] !== s.port ||
    (!s.noApp && s.url !== `http://localhost:${s.port}`)
  )
    usage('Invalid run ports')
  return s
}
function fingerprint() {
  const paths = [
    '--',
    '.',
    ':(exclude).agents/skills/verify-explorer',
    ':(exclude).claude/skills/verify-explorer',
  ]
  const files = git(
    'ls-files',
    '--others',
    '--exclude-standard',
    '-z',
    ...paths,
  )
    .split('\0')
    .filter(Boolean)
  return hash(
    git('diff', 'HEAD', ...paths) +
      files.map((file) => file + hash(read(join(root, file)))).join(),
  )
}
function prerequisites() {
  const [major = 0, minor = 0, patch = 0] = docker(
    ['compose', 'version', '--short'],
    'Docker Compose is required',
  )
    .replace(/^v/, '')
    .split('.')
    .map(Number)
  if (major < 2 || (major === 2 && (minor < 24 || (minor === 24 && patch < 4))))
    usage('Docker Compose is older than 2.24.4')
  requireBignameImage()
}
function forkIdentity(s: Session) {
  const [, anvilPort, apiPort] = s.claims
  if (anvilPort === undefined || apiPort === undefined)
    usage('Invalid run ports')
  return {
    id: s.id,
    project: `verify-explorer-${s.id.toLowerCase()}`,
    anvilPort,
    apiPort,
    chainId: 11155111,
  } as const
}

async function fork(
  s: Session,
  action: 'up' | 'down' | 'status',
  signal: AbortSignal,
  indexerTimeoutSeconds?: number,
) {
  const dir = directory(s)
  const path = join(dir, 'chain.json')
  const evidence = join(dir, 'evidence/stack')
  mkdirSync(evidence, { recursive: true })
  await manageFork(action, {
    path,
    identity: forkIdentity(s),
    indexerTimeoutSeconds,
    signal,
    accountCount: WALLETS,
    onPrepared: () => save({ ...s, status: 'starting' }),
    onSeeded: ({ accounts, usdcBalance }) => {
      write(
        join(evidence, 'wallet-accounts.txt'),
        [
          ...accounts.map((a) => `10000 ETH: ${a}`),
          `Minted 10000 USDC and 10000 DAI to ${accounts[0]}`,
          `USDC balance: ${usdcBalance}`,
        ].join('\n'),
      )
    },
  })
}
function portRange() {
  const range = process.env.VERIFY_EXPLORER_PORTS || '26600-26649'
  const [lo, hi] = range.split('-').map(Number)
  if (
    lo === undefined ||
    hi === undefined ||
    !/^\d+-\d+$/.test(range) ||
    lo < 1024 ||
    hi > 65535 ||
    lo > hi
  )
    usage('Invalid VERIFY_EXPLORER_PORTS')
  return { lo, hi, range }
}
async function reserve(
  mode: Session['mode'],
  isChainOnly: boolean,
  signal: AbortSignal,
) {
  const { lo, hi, range } = portRange()
  mkdirSync(runs, { recursive: true })
  mkdirSync(join(state, 'slots'), { recursive: true })
  mkdirSync(join(state, 'locks'), { recursive: true })
  return locked(join(state, 'locks', 'claim'), signal, async () => {
    const claims: number[] = []
    const need = mode === 'stack' ? 3 : 1
    for (let p = lo; p <= hi && claims.length < need; p++) {
      const previous = read(claim(p)).trim()
      if (previous && existsSync(join(previous, 'run.json'))) {
        const old: Session = JSON.parse(read(join(previous, 'run.json')))
        if (old.status !== 'stopped' && (live(old) || old.mode === 'stack'))
          continue
      }
      if (!listeners(p).length) claims.push(p)
    }
    const [port] = claims
    if (port === undefined || claims.length < need)
      usage(`no ${need} free port(s) left in ${range}`)
    const id = `${timestamp()}-${mode}-${port}-${process.pid}`
    const s: Session = {
      id,
      mode,
      port,
      claims,
      checkout: root,
      launcherPid: process.pid,
      status: mode === 'stack' ? 'reserving' : 'starting',
      startedAt: new Date().toISOString(),
      head: git('rev-parse', 'HEAD'),
      fingerprint: fingerprint(),
      url: isChainOnly ? '' : `http://localhost:${port}`,
      noApp: isChainOnly,
    }
    mkdirSync(join(directory(s), 'evidence'), { recursive: true })
    save(s)
    for (const p of claims) {
      mkdirSync(slot(p), { recursive: true })
      write(claim(p), directory(s))
    }
    return s
  })
}
async function preview(
  s: Session,
  env: Readonly<NodeJS.ProcessEnv>,
  signal: AbortSignal,
) {
  const cache = slot(s.port)
  const wrangler = join(app, '.wrangler')
  const deploy = join(wrangler, 'deploy')
  const file = join(deploy, 'config.json')
  // Vite writes a shared deploy config. Serialize builds and restore it even on failure.
  await locked(
    join(state, 'locks', `build-${hash(root)}`),
    signal,
    async () => {
      const before = existsSync(file) ? read(file) : undefined
      const created = [deploy, wrangler].filter((path) => !existsSync(path))
      try {
        await run(
          process.execPath,
          [
            join(app, 'node_modules/vite/bin/vite.js'),
            'build',
            '--config',
            config,
            '--outDir',
            join(cache, 'dist'),
            '--emptyOutDir',
          ],
          signal,
          { cwd: app, env, log: join(directory(s), 'build.log') },
        )
      } finally {
        if (before === undefined) rmSync(file, { force: true })
        else write(file, before)
        for (const path of created)
          if (existsSync(path) && !readdirSync(path).length) rmdirSync(path)
      }
    },
  )
  const previewRoot = join(cache, 'root')
  mkdirSync(join(previewRoot, '.wrangler/deploy'), { recursive: true })
  write(
    join(previewRoot, '.wrangler/deploy/config.json'),
    JSON.stringify({
      configPath: '../../../dist/portal_app/wrangler.json',
      auxiliaryWorkers: [],
    }),
  )
  return ['preview', previewRoot]
}
async function startApp(s: Session, signal: AbortSignal) {
  const cache = slot(s.port)
  const dir = directory(s)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VITE_ENS_NETWORK: 'sepolia',
    HOME: join(cache, 'home'),
    VERIFY_EXPLORER_CACHE_DIR: join(cache, 'vite-cache'),
    WRANGLER_LOG_PATH: join(dir, 'wrangler-logs'),
    WRANGLER_SEND_METRICS: 'false',
    MINIFLARE_REGISTRY_PATH: '',
  }
  for (const key of ['config', 'cache', 'data', 'state'])
    env[`XDG_${key.toUpperCase()}_HOME`] = join(cache, 'xdg', key)
  for (const path of [
    'home',
    'vite-cache',
    'xdg/config',
    'xdg/cache',
    'xdg/data',
    'xdg/state',
  ])
    mkdirSync(join(cache, path), { recursive: true })
  if (s.mode === 'stack') {
    const { anvilPort, apiPort } = forkIdentity(s)
    const rpc = `http://127.0.0.1:${anvilPort}`
    Object.assign(env, {
      VITE_RPC_URL: rpc,
      VITE_RPC_URL_SERVER: rpc,
      ANVIL_RPC_URL: rpc,
      VITE_BIGNAME_API_URL: `http://127.0.0.1:${apiPort}`,
      E2E_BUNDLER_URL: 'http://127.0.0.1:9',
      E2E_PAYMASTER_URL: 'http://127.0.0.1:9',
      E2E_ORCHESTRATOR_URL: 'http://127.0.0.1:9',
    })
  }
  const args = s.mode === 'preview' ? await preview(s, env, signal) : []
  signal.throwIfAborted()
  return startVite(app, env, join(dir, 'server.log'), config, s.port, args)
}
const ownsPorts = (s: Session) =>
  s.status === 'running' &&
  s.claims.every((p) => read(claim(p)).trim() === directory(s))

async function doctor(s: Session, signal: AbortSignal, isQuick: boolean) {
  const dir = directory(s)
  mkdirSync(join(dir, 'evidence'), { recursive: true })
  const checks: string[] = []
  try {
    if (!ownsPorts(s)) throw new Error('Session is stopped or lost its ports')
    if (s.mode === 'stack') {
      await fork(s, 'status', signal)
      checks.push(pass('private Sepolia fork and bigname at chain head'))
    }
    if (!s.noApp) {
      checkServer(server(s))
      const html = await home(s.port, signal)
      if (!html.includes(title)) throw new Error('Missing Explorer title')
      checks.push(pass('Explorer home page'))
      if (s.mode === 'preview') {
        if (
          s.head !== git('rev-parse', 'HEAD') ||
          s.fingerprint !== fingerprint()
        )
          throw new Error('STALE: rebuild the preview')
        const image = await fetch(`${s.url}/og/default.png`, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        })
        if (
          !image.ok ||
          !image.headers.get('content-type')?.startsWith('image/png') ||
          !html.includes('og:image')
        )
          throw new Error('Worker preview failed Open Graph checks')
        await image.body?.cancel()
        checks.push(pass('Worker Open Graph image and metadata'))
      }
      if (!isQuick) {
        await scenario(target(s), join(scripts, 'doctorSmoke.mjs'), signal, {
          label: 'doctor',
        })
        checks.push(pass('browser smoke'))
      }
    }
    console.log('DOCTOR OK')
  } catch (error) {
    checks.push(`FAIL ${message(error)}`)
    throw error
  } finally {
    saveDoctorLog(dir, checks)
  }
}

function pass(text: string) {
  const line = `PASS ${text}`
  console.log(line)
  return line
}

function saveDoctorLog(dir: string, checks: readonly string[]) {
  const base = join(dir, 'evidence', `doctor-${timestamp()}`)
  for (let n = 1; ; n++) {
    const log = `${base}${n === 1 ? '' : `-${n}`}.txt`
    try {
      writeFileSync(log, `${checks.join('\n')}\n`, {
        flag: 'wx',
        mode: 0o600,
      })
      console.log(`DOCTOR_LOG=${log}`)
      break
    } catch (error) {
      if (
        !(error instanceof Error && 'code' in error && error.code === 'EEXIST')
      )
        throw error
    }
  }
}
async function stop(s: Session, isFromLauncher = false) {
  if (s.status === 'stopped') return
  if (!isFromLauncher && launching(s))
    throw new Error('Launch still in progress')
  const hasManifest = existsSync(join(directory(s), 'chain.json'))
  const isReservationOnly =
    s.mode === 'stack' &&
    s.status === 'reserving' &&
    !s.pid &&
    !s.readyAt &&
    !hasManifest &&
    !('stack' in s)
  if (
    !isReservationOnly &&
    s.claims.some((p) => read(claim(p)).trim() !== directory(s))
  )
    throw new Error('Run lost port ownership; refusing cleanup')
  if (s.mode === 'stack' && !isReservationOnly && !hasManifest)
    throw new Error(
      'Missing chain.json for an existing fork; keeping port claims',
    )
  if (s.pid) await stopVite(server(s))
  if (s.mode === 'stack' && !isReservationOnly)
    await fork(s, 'down', new AbortController().signal)
  mkdirSync(join(state, 'locks'), { recursive: true })
  await locked(
    join(state, 'locks', 'claim'),
    new AbortController().signal,
    async () => {
      save({ ...s, status: 'stopped' })
      for (const p of s.claims)
        if (read(claim(p)).trim() === directory(s)) rmSync(claim(p))
    },
  )
  console.log(`Stopped ${s.id}. Evidence: ${directory(s)}/evidence`)
}
export async function inspectExplorer(
  id: string,
  action: 'probe' | 'cast' | 'api',
  args: readonly string[],
  signal: AbortSignal,
) {
  const s = load(join(runs, id))
  const dir = directory(s)
  if (!ownsPorts(s)) usage('Session is stopped or lost its ports')
  if (action === 'probe') {
    const { lo, hi } = portRange()
    if (s.noApp || s.port < lo || s.port > hi)
      usage('Expected an app server in the configured port range')
    try {
      checkServer(server(s))
      await probe(join(dir, 'evidence'), s, args, signal)
      return
    } catch (error) {
      usage(message(error))
    }
  }
  if (s.mode !== 'stack') usage('Expected a private Explorer fork')
  const path = join(dir, 'chain.json')
  let run: ReturnType<typeof readReadyFork>
  try {
    run = readReadyFork(path, forkIdentity(s))
  } catch (error) {
    usage(message(error))
  }
  return chainCommand(dir, run, action, args, signal)
}

export async function explorerStack(
  id: string,
  check: 'manifest' | 'health' = 'health',
  signal?: AbortSignal,
) {
  const s = load(join(runs, id))
  if (s.mode !== 'stack' || !ownsPorts(s))
    throw new Error('Expected an owned, running stack')
  const identity = forkIdentity(s)
  if (check === 'manifest')
    readReadyFork(join(directory(s), 'chain.json'), identity)
  else {
    const timeout = AbortSignal.timeout(45000)
    await fork(
      s,
      'status',
      signal ? AbortSignal.any([signal, timeout]) : timeout,
    )
  }
  const { anvilPort, apiPort, chainId, project } = identity
  return {
    rpcUrl: `http://127.0.0.1:${anvilPort}`,
    bignameUrl: `http://127.0.0.1:${apiPort}`,
    chainId,
    project,
  }
}
function target(s: Session): Target {
  return {
    app: 'explorer',
    id: s.id,
    mode: s.mode,
    url: s.url,
    head: git('rev-parse', 'HEAD'),
    evidence: join(directory(s), 'evidence'),
    chain: s.mode === 'stack' ? directory(s) : undefined,
  }
}
export async function explorerSession(
  id: string,
  action: string,
  signal: AbortSignal,
  isQuick = false,
) {
  const s = load(join(runs, id))
  if (action === 'stop') return stop(s)
  if (action === 'status') {
    await explorerStack(id, 'health', signal)
    return
  }
  if (action === 'doctor') return doctor(s, signal, isQuick)
  if (s.noApp)
    usage('This session has no app server. Relaunch without --no-app.')
  await doctor(s, signal, true)
  return target(s)
}
export async function explorer(
  action: string,
  args: readonly string[],
  signal: AbortSignal,
) {
  if (action === 'cleanup' && !args.length) {
    if (!existsSync(runs)) return
    for (const id of readdirSync(runs)) {
      const dir = join(runs, id)
      if (
        !existsSync(join(dir, 'run.json')) ||
        JSON.parse(read(join(dir, 'run.json'))).checkout !== root
      )
        continue
      const s = load(dir)
      if (s.status === 'stopped' || live(s)) continue
      try {
        if (
          s.noApp &&
          s.mode === 'stack' &&
          s.status === 'running' &&
          ownsPorts(s)
        ) {
          const probe = AbortSignal.any([signal, AbortSignal.timeout(3000)])
          const { anvilPort } = forkIdentity(s)
          const { publicClient } = forkClients(anvilPort, probe)
          // A failed probe still needs a listener check before we can reclaim the fork.
          const chain = await publicClient.getChainId().catch(() => undefined)
          signal.throwIfAborted()
          if (chain !== undefined || listeners(anvilPort).length) continue
        }
        if (s.mode !== 'stack' && read(claim(s.port)).trim() !== dir) {
          // A replacement may already own the port. Only retire the old metadata.
          save({ ...s, status: 'stopped' })
          continue
        }
        await stop(s)
      } catch (error) {
        console.error(message(error))
        process.exitCode = 1
      }
    }
    return
  }
  const { values } = parseArgs({
    args,
    options: {
      fork: { type: 'boolean' },
      preview: { type: 'boolean' },
      'no-app': { type: 'boolean' },
    },
  })
  if (
    action !== 'start' ||
    (values.fork && values.preview) ||
    (values['no-app'] && !values.fork)
  )
    usage('Expected explorer start [--preview | --fork [--no-app]]')
  let arg: Session['mode'] = 'dev'
  if (values.fork) arg = 'stack'
  if (values.preview) arg = 'preview'
  const indexerTimeoutSeconds = Number(
    process.env.VERIFY_EXPLORER_STACK_TIMEOUT || 900,
  )
  if (arg === 'stack') {
    if (
      !Number.isSafeInteger(indexerTimeoutSeconds) ||
      indexerTimeoutSeconds <= 0 ||
      indexerTimeoutSeconds * 1000 > 2147483647
    )
      usage(
        'VERIFY_EXPLORER_STACK_TIMEOUT must be a positive number of seconds',
      )
    try {
      prerequisites()
    } catch (error) {
      usage(message(error))
    }
  }
  let s = await reserve(arg, Boolean(values['no-app']), signal)
  console.log(`RUN_DIR=${directory(s)}`)
  try {
    if (s.mode === 'stack') {
      await fork(s, 'up', signal, indexerTimeoutSeconds)
      s = { ...s, status: 'starting' }
    }
    if (!s.noApp) {
      s = { ...s, pid: await startApp(s, signal) }
      save(s)
      await ready(server(s), signal, title, 120)
    }
    s = { ...s, status: 'running' }
    save(s)
    await doctor(s, signal, false)
    signal.throwIfAborted()
    if (!ownsPorts(load(directory(s))))
      throw new Error('Session stopped during launch')
    const readyAt = new Date().toISOString()
    save({
      ...s,
      readyAt,
      readyMs: Date.parse(readyAt) - Date.parse(s.startedAt),
    })
    console.log(
      s.noApp
        ? `ANVIL=http://localhost:${s.claims[1]}\nBIGNAME=http://localhost:${s.claims[2]}`
        : `URL=${s.url}`,
    )
    console.log(`Session: ${s.id}`)
  } catch (error) {
    try {
      const current = s.status === 'reserving' ? load(directory(s)) : s
      await stop({ ...current, failure: message(error) }, true)
    } catch (cleanup) {
      console.error(`Retry pnpm verify stop ${s.id}: ${message(cleanup)}`)
    }
    throw error
  }
}
