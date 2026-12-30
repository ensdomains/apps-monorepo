#!/usr/bin/env node
// Usage: node .agents/skills/verify-explorer/scripts/drive.mjs --run RUN_DIR --script <path>
//          [--viewport desktop|mobile|both] [--path /url/path] [--label text] [--trace] [--allow-third-party] [--no-gif] [--wallet]
// Drives one script, written by the agent for the change it checks, in headless Chromium
// against a live run, once per viewport, and writes video, a GIF of the video, screenshots,
// ARIA snapshots, console and network logs into RUN_DIR/evidence/drives/<time>-<script>-<viewport>/.
// --wallet (stack runs only): the headless wallet of the browser tests, on the run's own Anvil.
// Exit 0: the script passed at every viewport. 1: it failed. 2: harness or run-health error.
import { execFileSync, spawn } from 'node:child_process'
import { createHook } from 'node:async_hooks'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Evidence is readable by its owner only, as everything else in a run folder.
process.umask(0o077)
const SCRIPTS = path.dirname(fileURLToPath(import.meta.url))
const SKILL = path.dirname(SCRIPTS)
const CHECKOUT = path.resolve(SKILL, '../../..')

const VIEWPORTS = {
  desktop: { viewport: { width: 1280, height: 800 } },
  mobile: {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
}

// Analytics and support hosts. Blocked unless --allow-third-party. edge.ens.domains is the
// PostHog host in apps/portal/.env; pulse.walletconnect.org/e takes WalletConnect usage events.
const THIRD_PARTY_HOSTS = [
  'edge.ens.domains',
  'posthog.com',
  'pulse.walletconnect.org',
  'intercom.io',
  'intercomcdn.com',
  'intercomassets.com',
  'intercom-attachments.com',
]
const isThirdParty = (url) => {
  const host = url.hostname
  return THIRD_PARTY_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
}

let isHarnessError = false
const harnessError = (message) => {
  isHarnessError = true
  console.error(`drive: ${message}`)
  process.exit(2)
}

const USAGE =
  'usage: node .agents/skills/verify-explorer/scripts/drive.mjs --run RUN_DIR --script <path> [--viewport desktop|mobile|both] [--path /url/path] [--label text] [--trace] [--allow-third-party] [--no-gif] [--wallet]'
const FLAGS = {
  '--trace': 'trace',
  '--allow-third-party': 'allowThirdParty',
  '--no-gif': 'noGif',
  '--wallet': 'wallet',
}

// Anvil's public test mnemonic, as e2e/fixtures/playwright.portal.fixture.ts uses it: accounts 0 to 3
// (the fixture's user, user2, user3 and user4). Public keys for a local chain only.
const TEST_MNEMONIC = 'test test test test test test test test test test test junk'
const WALLET_ACCOUNTS = 4
const OPTIONS = {
  '--run': 'run',
  '--script': 'script',
  '--viewport': 'viewport',
  '--path': 'path',
  '--label': 'label',
}

const parseArgs = (argv) => {
  const args = {
    viewport: 'both',
    path: null,
    label: '',
    trace: false,
    allowThirdParty: false,
    noGif: false,
    wallet: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (Object.hasOwn(FLAGS, a)) args[FLAGS[a]] = true
    else if (Object.hasOwn(OPTIONS, a) && argv[i + 1] !== undefined)
      args[OPTIONS[a]] = argv[++i]
    else harnessError(`bad argument ${a}\n${USAGE}`)
  }
  if (!args.run || !args.script) harnessError(USAGE)
  if (!Object.hasOwn(VIEWPORTS, args.viewport) && args.viewport !== 'both') {
    harnessError('--viewport must be desktop, mobile or both')
  }
  if (args.path !== null && !args.path.startsWith('/')) {
    harnessError('--path must be a URL path starting with /, such as /tld/eth')
  }
  return args
}

const pidAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const portOwners = (port) => {
  try {
    return execFileSync(
      'lsof',
      ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'],
      { encoding: 'utf8' },
    )
      .split('\n')
      .filter(Boolean)
      .map(Number)
  } catch {
    return []
  }
}

const readRun = (runDir) => {
  const file = path.join(runDir, 'run.json')
  if (!fs.existsSync(file)) harnessError(`no run.json in ${runDir}`)
  const run = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (run.status !== 'running' && run.status !== 'starting')
    harnessError(`run ${run.id} is ${run.status}`)
  if (run.noApp)
    harnessError(
      `run ${run.id} has no app server. Relaunch the stack without --no-app to drive pages.`,
    )
  if (!pidAlive(run.pid))
    harnessError(`run ${run.id}: server pid ${run.pid} is not alive; relaunch`)
  if (!portOwners(run.port).includes(run.pid)) {
    harnessError(
      `run ${run.id}: port ${run.port} is not held by pid ${run.pid}; relaunch`,
    )
  }
  return run
}

// The run's own chain and indexer (stack runs), or null.
const stackOf = (run) =>
  run.mode === 'stack' && run.stack?.anvilPort && run.stack?.apiPort
    ? {
        rpcUrl: `http://127.0.0.1:${run.stack.anvilPort}`,
        bignameUrl: `http://127.0.0.1:${run.stack.apiPort}`,
        chainId: 11155111,
        project: run.stack.project,
      }
    : null

// The headless wallet package and the test accounts, from the e2e workspace (as the browser tests load them).
const loadWallet = async (require, stack) => {
  const load = async (name) => import(pathToFileURL(require.resolve(name)).href)
  const provider = await load('@ensdomains/headless-web3-provider')
  const { mnemonicToAccount } = await load('viem/accounts')
  const { sepolia } = await load('viem/chains')
  const toHex = (bytes) =>
    `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
  const accounts = Array.from({ length: WALLET_ACCOUNTS }, (_, addressIndex) =>
    mnemonicToAccount(TEST_MNEMONIC, { addressIndex }),
  )
  return {
    inject: provider.injectHeadlessWeb3Provider,
    Web3RequestKind: provider.Web3RequestKind,
    addresses: accounts.map((account) => account.address),
    privateKeys: accounts.map((account) => toHex(account.getHdKey().privateKey)),
    chain: { ...sepolia, rpcUrls: { default: { http: [stack.rpcUrl] } } },
  }
}

// The only scripts that may sit in the skill folder: the doctor's own check and the snapshot tool.
const SKILL_TOOLS = ['doctor-smoke.mjs', 'snapshot.mjs'].map((f) =>
  path.join(SCRIPTS, f),
)

const resolveScript = (value) => {
  const file = path.resolve(value)
  if (!fs.existsSync(file)) harnessError(`script not found: ${file}`)
  const real = fs.realpathSync(file)
  if (real.startsWith(`${SKILL}${path.sep}`) && !SKILL_TOOLS.includes(real)) {
    harnessError(
      `${real} is inside the skill folder; write your script in RUN_DIR/evidence/scripts/ or a temporary folder`,
    )
  }
  return real
}

// GIF of each drive's video, made with a full ffmpeg on PATH. Playwright's own ffmpeg
// cannot write a GIF. GitHub takes a GIF of up to 10 MB in a pull request, so a larger
// one is made again with fewer pictures a second and a smaller width.
const GIF_MAX_BYTES = 10 * 1024 * 1024
const GIF_TIME_LIMIT_MS = 120_000
const GIF_ATTEMPTS = [
  { fps: 8, maxWidth: 960 },
  { fps: 6, maxWidth: 640 },
  { fps: 5, maxWidth: 480 },
]

let ffmpegLookup
// The first ffmpeg on PATH, when it has the gif encoder; otherwise null.
const fullFfmpeg = () => {
  if (ffmpegLookup !== undefined) return ffmpegLookup
  ffmpegLookup = null
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue
    const file = path.join(dir, 'ffmpeg')
    try {
      fs.accessSync(file, fs.constants.X_OK)
    } catch {
      continue
    }
    try {
      const encoders = execFileSync(file, ['-hide_banner', '-encoders'], {
        encoding: 'utf8',
        timeout: 15_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      if (/^\s*V\S*\s+gif\s/m.test(encoders)) ffmpegLookup = file
    } catch {}
    break
  }
  return ffmpegLookup
}

// One conversion, ended through its own child handle when its time limit passes.
const runFfmpeg = (ffmpeg, args, limitMs) =>
  new Promise((resolve) => {
    const child = spawn(
      ffmpeg,
      ['-hide_banner', '-loglevel', 'error', '-y', ...args],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    )
    let stderr = ''
    let timedOut = false
    child.stderr.on('data', (data) => {
      stderr = (stderr + data).slice(-2000)
    })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, limitMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ ok: false, reason: `ffmpeg did not start: ${error.message}` })
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      if (timedOut)
        resolve({
          ok: false,
          timedOut: true,
          reason: `the conversion passed its time limit of ${Math.round(limitMs / 1000)} s and was ended`,
        })
      else if (code === 0) resolve({ ok: true })
      else
        resolve({
          ok: false,
          reason: `ffmpeg exited ${code ?? signal}: ${stderr.trim().split('\n').at(-1) ?? ''}`,
        })
    })
  })

// Two calls, first the palette: one call for both keeps every picture in memory.
const convertToGif = async (ffmpeg, input, output, { fps, width }, limitMs) => {
  const deadline = Date.now() + limitMs
  const palette = `${output}.palette.png`
  const scale = `fps=${fps},scale=${width}:-2:flags=lanczos`
  const first = await runFfmpeg(ffmpeg, ['-i', input, '-vf', `${scale},palettegen=stats_mode=diff`, palette], limitMs)
  const outcome = first.ok
    ? await runFfmpeg(ffmpeg, ['-i', input, '-i', palette, '-lavfi', `${scale}[v];[v][1:v]paletteuse=dither=bayer:bayer_scale=5`, '-loop', '0', output], deadline - Date.now())
    : first
  fs.rmSync(palette, { force: true })
  return outcome
}

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

const makeGif = async (dir, viewportWidth) => {
  const ffmpeg = fullFfmpeg()
  if (!ffmpeg)
    return {
      status: 'none',
      reason:
        'no ffmpeg with a GIF encoder on PATH (the ffmpeg that comes with Playwright cannot write a GIF)',
    }
  const input = path.join(dir, 'video.webm')
  const output = path.join(dir, 'video.gif')
  const deadline = Date.now() + GIF_TIME_LIMIT_MS
  const tried = []
  for (const attempt of GIF_ATTEMPTS) {
    const settings = {
      fps: attempt.fps,
      width: Math.min(attempt.maxWidth, viewportWidth),
    }
    const left = deadline - Date.now()
    if (left <= 0) break
    const started = Date.now()
    const outcome = await convertToGif(ffmpeg, input, output, settings, left)
    if (!outcome.ok) {
      fs.rmSync(output, { force: true })
      return {
        status: outcome.timedOut ? 'timeout' : 'failed',
        reason: outcome.reason,
        tried,
      }
    }
    const bytes = fs.statSync(output).size
    tried.push({ ...settings, bytes, ms: Date.now() - started })
    if (bytes <= GIF_MAX_BYTES) {
      return {
        status: 'made',
        file: 'video.gif',
        bytes,
        ...settings,
        reduced: tried.length > 1,
        reason:
          tried.length > 1
            ? `made smaller: the first GIF (${tried[0].fps} fps, ${tried[0].width} px) was ${mb(tried[0].bytes)}, over the 10 MB GitHub takes`
            : null,
        tried,
      }
    }
  }
  const last = tried.at(-1)
  return {
    status: 'over-limit',
    file: 'video.gif',
    bytes: last.bytes,
    fps: last.fps,
    width: last.width,
    reduced: tried.length > 1,
    reason: `still ${mb(last.bytes)} after ${tried.length} attempts, over the 10 MB GitHub takes; attach the video instead`,
    tried,
  }
}

const gifLine = (dir, gif) =>
  gif.file
    ? `GIF=${path.join(dir, gif.file)} ${gif.bytes} bytes (${mb(gif.bytes)}), ${gif.fps} fps, ${gif.width} px wide${gif.reason ? `; ${gif.reason}` : ''}`
    : `GIF=none ${gif.status}: ${gif.reason}`

const stamp = () =>
  new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')
const slug = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'step'
const rel = (dir, file) => path.relative(dir, file)
const appendJsonl = (file, entry) =>
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`)
// Cuts key-like values (20 or more letters and digits, such as an RPC key) and user:key@ from every URL.
// Names, file names, addresses and hashes stay, since they are evidence.
const cutKeys = (text) =>
  String(text).replace(/(?:https?|wss?):\/\/[^\s"'<>)]+/g, (url) =>
    url.replace(/^(\w+:\/\/)[^/?#]*@/, '$1<key>@').replace(/([/=])(?!0x[\da-fA-F]+(?![\w-]|\.\w))[\w-]{20,}(?![\w-]|\.\w)/g, '$1<key>'),
  )
const trim = (address) => {
  const url = cutKeys(address)
  return url.length > 300 ? `${url.slice(0, 300)}...` : url
}

const uniqueDir = (base) => {
  let dir = base
  for (let n = 2; fs.existsSync(dir); n++) dir = `${base}-${n}`
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

// What the script starts must be over when it returns. A call that is still running then rejects,
// and Node reports that rejection only if nothing in the script waits for the call.
const watchScript = () => {
  let endScript
  const scriptEnd = new Promise((done) => {
    endScript = done
  })
  const untilEnd = (name, result) =>
    typeof result?.then === 'function'
      ? Promise.race([result, scriptEnd.then(() => { throw new Error(`${name} was still running when the script returned`) })])
      : result
  const awaited = (name, call) => (...args) => untilEnd(name, call(...args))

  const checkedMatchers = (matchers, isPromise) => new Proxy({}, {
    get: (_target, name) => {
      const matcher = matchers[name]
      if (typeof matcher === 'object') return checkedMatchers(matcher, isPromise && name === 'not')
      if (typeof matcher !== 'function') return matcher
      return (...args) => {
        if (isPromise) throw new Error(`expect got a promise before ${name}: await the value first`)
        return untilEnd(`expect ${name}`, matcher(...args))
      }
    },
  })
  const checkedExpect = (original) => new Proxy(original, {
    apply: (_target, _self, args) => checkedMatchers(original(...args), typeof args[0]?.then === 'function'),
    get: (_target, name) => {
      if (name === 'poll') return (...args) => checkedMatchers(original.poll(...args), false)
      if (name === 'soft') return (...args) => checkedMatchers(original.soft(...args), typeof args[0]?.then === 'function')
      if (name === 'configure' || name === 'extend') return (...args) => checkedExpect(original[name](...args))
      return original[name]
    },
  })

  // Timers and requests that the script or a module of its own starts, not the runner or a package.
  const calledByScript = () => {
    const callers = String(new Error().stack).split('\n').slice(1)
    return callers.find((line) => line.includes(import.meta.url) === false && /node:|\(<anonymous>\)/.test(line) === false)?.includes('/node_modules/') === false
  }
  const timers = new Map()
  const hook = createHook({
    init: (id, type, _trigger, timer) => {
      if (type === 'Timeout' && calledByScript()) timers.set(id, timer)
    },
    // A timer is over once it fires, an interval only when it is cleared.
    before: (id) => {
      if (!timers.get(id)?._repeat) timers.delete(id)
    },
    destroy: (id) => timers.delete(id),
  }).enable()
  const { fetch } = globalThis
  globalThis.fetch = (...args) => (calledByScript() ? untilEnd('fetch', fetch(...args)) : fetch(...args))

  return {
    awaited,
    checkedExpect,
    // Ends the script's calls. True when a timer of the script is still running.
    finish: async () => {
      // One turn, so that a timer the script has just cleared is gone.
      await new Promise(setImmediate)
      endScript()
      await new Promise(setImmediate)
      // AbortSignal.timeout has a timer that nobody can clear, and Node does not wait for it either.
      return [...timers.values()].some((timer) => timer.hasRef())
    },
    stop: () => {
      hook.disable()
      globalThis.fetch = fetch
    },
  }
}

const runViewport = async ({
  chromium,
  expect,
  run,
  runDir,
  scriptFile,
  scriptName,
  viewportName,
  args,
  stack,
  walletKit,
}) => {
  const dir = uniqueDir(
    path.join(
      runDir,
      'evidence',
      'drives',
      `${stamp()}-${scriptName}-${viewportName}`,
    ),
  )
  const consoleFile = path.join(dir, 'console.jsonl')
  const networkFile = path.join(dir, 'network.jsonl')
  fs.writeFileSync(consoleFile, '')
  fs.writeFileSync(networkFile, '')
  fs.copyFileSync(scriptFile, path.join(dir, 'script.mjs'))
  fs.chmodSync(path.join(dir, 'script.mjs'), 0o600)
  const head = execFileSync('git', ['-C', CHECKOUT, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim()
  const options = VIEWPORTS[viewportName]
  const result = {
    script: scriptName,
    scriptFile,
    feature: null,
    title: null,
    viewport: viewportName,
    viewportSize: options.viewport,
    label: args.label || null,
    path: args.path,
    status: 'fail',
    error: null,
    steps: [],
    notes: [],
    finalUrl: null,
    runId: run.id,
    runMode: run.mode,
    baseURL: run.url,
    head,
    thirdPartyBlocked: !args.allowThirdParty,
    blockedRequests: 0,
    pageErrors: 0,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    video: 'video.webm',
    gif: null,
    trace: args.trace ? 'trace.zip' : null,
    stack: stack ? { rpcUrl: stack.rpcUrl, bignameUrl: stack.bignameUrl } : null,
    wallet: walletKit
      ? { accounts: walletKit.addresses, chainId: stack.chainId, approvals: 0 }
      : null,
  }

  // A promise the script did not await can reject after its step, or when the context closes.
  let lateError = null
  const keepLateError = (error) => {
    lateError ??= `a promise the script did not await was rejected: ${String(error?.stack ?? error)}`
  }
  process.on('unhandledRejection', keepLateError)
  // A throw in an event listener or a timer of the script ends the script as a failure.
  let interrupt
  const interrupted = new Promise((_done, reject) => {
    interrupt = reject
  })
  interrupted.catch(() => {})
  const keepThrow = (error) => {
    lateError ??= `the script threw outside its own flow: ${String(error?.stack ?? error)}`
    interrupt(lateError)
  }
  process.on('uncaughtException', keepThrow)
  // A script that ends the process itself, for example with process.exit(), gets a report too.
  const reportExit = () => {
    if (isHarnessError) return
    result.status = 'fail'
    result.error = 'the process ended before the run did, for example through process.exit()'
    result.video = null
    result.gif = { status: 'none', reason: 'the process ended before the run did' }
    for (const entry of result.steps) {
      if (!entry.ok) entry.error ??= 'did not finish'
    }
    fs.writeFileSync(path.join(dir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`)
    writeSummary(dir, result)
    printResult(dir, result)
    process.exitCode = 1
  }
  process.on('exit', reportExit)

  // Imported only now, since the script can end the process or throw at its top level too.
  const mod = await Promise.race([interrupted, import(pathToFileURL(scriptFile).href)])
  if (typeof mod.default !== 'function')
    harnessError(`${scriptFile} has no default export function`)
  result.feature = mod.meta?.feature ?? null
  result.title = mod.meta?.title ?? null

  // VERIFY_EXPLORER_CHROMIUM: a Chromium executable to use instead of the build the pinned Playwright expects.
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.VERIFY_EXPLORER_CHROMIUM && {
      executablePath: process.env.VERIFY_EXPLORER_CHROMIUM,
    }),
  })
  result.browser = browser.version()
  const context = await browser.newContext({
    ...options,
    locale: 'en-US',
    timezoneId: 'UTC',
    recordVideo: { dir, size: options.viewport },
  })
  if (args.trace)
    await context.tracing.start({ screenshots: true, snapshots: true })
  if (!args.allowThirdParty) {
    await context.route(isThirdParty, (route) => {
      const request = route.request()
      result.blockedRequests++
      appendJsonl(networkFile, {
        time: new Date().toISOString(),
        blocked: true,
        method: request.method(),
        url: trim(request.url()),
        resourceType: request.resourceType(),
      })
      return route.abort('blockedbyclient')
    })
  }
  context.on('requestfinished', async (request) => {
    const response = await request.response().catch(() => null)
    appendJsonl(networkFile, {
      time: new Date().toISOString(),
      method: request.method(),
      url: trim(request.url()),
      status: response ? response.status() : null,
      resourceType: request.resourceType(),
    })
  })
  context.on('requestfailed', (request) => {
    appendJsonl(networkFile, {
      time: new Date().toISOString(),
      method: request.method(),
      url: trim(request.url()),
      status: null,
      resourceType: request.resourceType(),
      failure: request.failure()?.errorText ?? 'failed',
    })
  })

  const page = await context.newPage()
  page.setDefaultTimeout(30_000)
  page.setDefaultNavigationTimeout(60_000)

  // The wallet goes in before the first navigation; the script connects it through the app.
  const wallet = walletKit
    ? await walletKit.inject({
        page,
        privateKeys: walletKit.privateKeys,
        chains: [walletKit.chain],
      })
    : null
  const walletFile = path.join(dir, 'wallet.jsonl')
  if (wallet) fs.writeFileSync(walletFile, '')
  const kinds = walletKit?.Web3RequestKind ?? null
  // approve(kind, timeoutMs): authorize the next wallet request of that kind, as a user confirming it.
  const approve = async (
    kind = kinds?.SendTransaction,
    timeoutMs = 60_000,
  ) => {
    if (!wallet) throw new Error('approve() needs --wallet on a stack run')
    let timer
    // The wallet library only prints a transaction that fails, and its authorize then never returns.
    const print = console.error
    const failure = new Promise((resolve) => {
      console.error = (...details) => {
        print(...details)
        if (details[0] === 'Error submitting transaction')
          resolve(`failed: ${details[1]?.shortMessage ?? details[1]}`)
      }
    })
    const outcome = await Promise.race([
      wallet.authorize(kind).then(() => 'approved'),
      failure,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve('timeout'), timeoutMs)
      }),
    ]).finally(() => {
      console.error = print
    })
    clearTimeout(timer)
    appendJsonl(walletFile, {
      time: new Date().toISOString(),
      kind,
      outcome: cutKeys(outcome),
    })
    if (outcome.startsWith('failed'))
      throw new Error(`the approved ${kind} ${outcome}`)
    if (outcome !== 'approved')
      throw new Error(`no ${kind} request reached the wallet and was sent within ${timeoutMs / 1000} s`)
    result.wallet.approvals++
  }
  // switchAccount(index): makes account `index` the wallet's first account; call it after the first page load, before connectWallet().
  const switchAccount = async (index) => {
    if (!wallet) throw new Error('switchAccount() needs --wallet on a stack run')
    if (page.url() === 'about:blank') throw new Error('switchAccount() needs a loaded page: call it after the first page.goto(), before connectWallet()')
    const keys = walletKit.privateKeys
    await wallet.changeAccounts([keys[index], ...keys.filter((_, i) => i !== index)])
  }
  // connectWallet(): the app's connect button, the wallet named "Headless Web3 Provider", then
  // the two requests the wallet is asked to confirm (as helpers/portal-auth.ts does).
  const connectWallet = async () => {
    if (!wallet) throw new Error('connectWallet() needs --wallet on a stack run')
    const connect = page.getByRole('button', { name: /^Connect( wallet)?$/ })
    await connect.click()
    await page.getByText('Headless Web3 Provider').click()
    await approve(kinds.RequestPermissions, 15_000)
    await approve(kinds.RequestAccounts, 15_000)
    await expect(connect).not.toBeVisible({ timeout: 15_000 })
  }
  page.on('console', (message) => {
    appendJsonl(consoleFile, {
      time: new Date().toISOString(),
      type: message.type(),
      text: cutKeys(message.text()),
      location: message.location()?.url ? trim(message.location().url) : null,
    })
  })
  page.on('pageerror', (error) => {
    result.pageErrors++
    appendJsonl(consoleFile, {
      time: new Date().toISOString(),
      type: 'pageerror',
      text: cutKeys(error.message),
      stack: error.stack ? cutKeys(error.stack) : null,
    })
  })

  const capture = async (base) => {
    const shot = path.join(dir, `${base}.png`)
    const aria = path.join(dir, `${base}.aria.yml`)
    await page.screenshot({ path: shot }).catch(() => null)
    const snapshot = await page
      .locator('body')
      .ariaSnapshot({ timeout: 10_000 })
      .catch((e) => `# aria snapshot failed: ${e.message}`)
    fs.writeFileSync(aria, `${snapshot}\n`)
    return { screenshot: rel(dir, shot), aria: rel(dir, aria) }
  }

  let stepNumber = 0
  let isOver = false
  const step = async (label, fn) => {
    if (isOver) throw new Error('the run has ended')
    stepNumber++
    const base = `${String(stepNumber).padStart(2, '0')}-${slug(label)}`
    const entry = { n: stepNumber, label, ok: false }
    result.steps.push(entry)
    console.log(`  step ${base}`)
    try {
      const value = await fn()
      if (!isOver) entry.ok = true
      Object.assign(entry, await capture(base))
      return value
    } catch (error) {
      entry.error = cutKeys(error?.message ?? error).split('\n')[0]
      Object.assign(entry, await capture(`${base}-failure`))
      throw error
    }
  }
  const note = (text) => {
    const entry = { step: stepNumber, text: String(text) }
    result.notes.push(entry)
    console.log(`  note ${entry.text}`)
  }

  const watch = watchScript()
  try {
    await Promise.race([interrupted, mod.default({
      page,
      expect: watch.checkedExpect(expect),
      step: watch.awaited('step', step),
      note,
      baseURL: run.url,
      viewport: viewportName,
      path: args.path,
      stack,
      wallet,
      accounts: walletKit?.addresses ?? [],
      approve: watch.awaited('approve', approve),
      connectWallet: watch.awaited('connectWallet', connectWallet),
      switchAccount: watch.awaited('switchAccount', switchAccount),
      Web3RequestKind: kinds,
    })])
    const hasTimer = await watch.finish()
    if (lateError === null && hasTimer)
      throw new Error('a timer of the script was still running when it returned: await it or clear it')
    if (mod.meta?.failOnPageError && result.pageErrors > 0) {
      throw new Error(
        `${result.pageErrors} uncaught page error(s), see console.jsonl`,
      )
    }
    if (result.steps.length === 0)
      throw new Error('the script ran no step, so it checked nothing')
    result.status = 'pass'
  } catch (error) {
    result.error = String(error?.stack ?? error)
  }
  isOver = true
  watch.stop()
  for (const entry of result.steps) {
    if (!entry.ok) entry.error ??= 'did not finish'
  }
  result.finalUrl = cutKeys(page.url())
  if (args.trace)
    await context.tracing
      .stop({ path: path.join(dir, 'trace.zip') })
      .catch(() => null)
  const video = page.video()
  await context.close()
  await browser.close()
  // Playwright throws here when a very short run recorded no picture.
  const recording = await video?.path().catch(() => null)
  if (recording && fs.existsSync(recording)) fs.renameSync(recording, path.join(dir, 'video.webm'))
  if (lateError) {
    result.status = 'fail'
    result.error ??= lateError
  }
  // A failed step fails the run, also when the script caught its error.
  const failed = result.steps.find((entry) => entry.error !== undefined)
  if (failed) {
    result.status = 'fail'
    result.error ??= `step ${failed.n} failed: ${failed.error}`
  }
  if (result.error) result.error = cutKeys(result.error)
  result.finishedAt = new Date().toISOString()
  // The GIF never changes the verdict.
  if (!fs.existsSync(path.join(dir, 'video.webm'))) {
    result.video = null
    result.status = 'fail'
    result.error ??= 'no video was written'
    result.gif = { status: 'none', reason: 'no video was written' }
  } else if (args.noGif) {
    result.gif = { status: 'skipped', reason: '--no-gif' }
  } else {
    result.gif = await makeGif(dir, options.viewport.width).catch((error) => ({
      status: 'failed',
      reason: String(error?.message ?? error).split('\n')[0],
    }))
  }
  fs.writeFileSync(
    path.join(dir, 'result.json'),
    `${JSON.stringify(result, null, 2)}\n`,
  )
  writeSummary(dir, result)
  // Until here, since a timer of the script can throw while the GIF is made.
  process.off('unhandledRejection', keepLateError)
  process.off('uncaughtException', keepThrow)
  process.off('exit', reportExit)
  printResult(dir, result)
  return result.status === 'pass'
}

const printResult = (dir, result) => {
  console.log(`RESULT=${result.status} ${result.script} ${result.viewport}`)
  if (result.status !== 'pass')
    console.log(`ERROR=${String(result.error).split('\n')[0]}`)
  console.log(gifLine(dir, result.gif))
  console.log(`EVIDENCE=${dir}`)
}

const writeSummary = (dir, result) => {
  const files = fs.readdirSync(dir).sort()
  const lines = [
    `# ${result.script} (${result.viewport}): ${result.status.toUpperCase()}`,
    '',
    `- Script: ${result.scriptFile}`,
    `- Feature: ${result.feature ?? 'none'}; title: ${result.title ?? 'none'}${result.label ? `; label: ${result.label}` : ''}`,
    `- Run ${result.runId} (${result.runMode}) at ${result.baseURL}, HEAD ${result.head}`,
    ...(result.path ? [`- Path (--path): ${result.path}`] : []),
    `- Final URL: ${result.finalUrl}`,
    `- Third-party hosts ${result.thirdPartyBlocked ? `blocked (${result.blockedRequests} requests)` : 'allowed'}; uncaught page errors: ${result.pageErrors}`,
    ...(result.stack
      ? [
          `- Stack: Anvil ${result.stack.rpcUrl}, bigname ${result.stack.bignameUrl}`,
        ]
      : []),
    ...(result.wallet
      ? [
          `- Wallet: headless, chain ${result.wallet.chainId}, accounts ${result.wallet.accounts.join(', ')}; ${result.wallet.approvals} request(s) approved (wallet.jsonl)`,
        ]
      : []),
    ...(result.error
      ? [`- Error: ${String(result.error).split('\n')[0]}`]
      : []),
    `- Video: ${result.video ?? 'none'}`,
    `- GIF: ${
      result.gif?.file
        ? `${result.gif.file}, ${mb(result.gif.bytes)}, ${result.gif.fps} fps, ${result.gif.width} px wide${result.gif.reason ? `; ${result.gif.reason}` : ''}`
        : `none (${result.gif?.status}: ${result.gif?.reason})`
    }`,
    '',
    '## Steps',
    '',
    ...result.steps.map(
      (s) =>
        `- ${s.ok ? 'ok' : 'FAILED'} ${String(s.n).padStart(2, '0')} ${s.label}: ${s.screenshot ?? '-'}, ${s.aria ?? '-'}${s.error ? ` (${s.error})` : ''}`,
    ),
    '',
    '## Notes',
    '',
    ...(result.notes.length
      ? result.notes.map((n) => `- step ${n.step}: ${n.text}`)
      : ['- none']),
    '',
    '## Files',
    '',
    ...files.map((f) => `- ${f}`),
    '',
  ]
  fs.writeFileSync(path.join(dir, 'SUMMARY.md'), lines.join('\n'))
}

const main = async () => {
  const args = parseArgs(process.argv.slice(2))
  const runDir = path.resolve(args.run)
  const run = readRun(runDir)
  const scriptFile = resolveScript(args.script)
  const scriptName = slug(path.basename(scriptFile).replace(/\.m?js$/, ''))

  const require = createRequire(path.join(CHECKOUT, 'e2e', 'package.json'))
  const { chromium, expect: baseExpect } = require('@playwright/test')
  const expect = baseExpect.configure({ timeout: 30_000 })
  const stack = stackOf(run)
  // The wallet's keys are public test keys: they sign only on a run's own Anvil, never on Sepolia.
  if (args.wallet && !stack)
    harnessError(
      `--wallet needs a stack run (launch.sh stack); run ${run.id} is ${run.mode} and reads live Sepolia`,
    )
  const walletKit = args.wallet ? await loadWallet(require, stack) : null

  const viewports =
    args.viewport === 'both' ? ['desktop', 'mobile'] : [args.viewport]
  let allPassed = true
  for (const viewportName of viewports) {
    console.log(`drive ${scriptName} ${viewportName} on ${run.url}`)
    const passed = await runViewport({
      chromium,
      expect,
      run,
      runDir,
      scriptFile,
      scriptName,
      viewportName,
      args,
      stack,
      walletKit,
    })
    allPassed &&= passed
  }
  process.exit(allPassed ? 0 : 1)
}

main().catch((error) => harnessError(error?.stack ?? String(error)))
