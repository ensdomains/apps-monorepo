#!/usr/bin/env node
// Usage: node .agents/skills/verify-explorer/scripts/drive.mjs --run RUN_DIR --script <path>
//          [--viewport desktop|mobile|both] [--path /url/path] [--label text] [--trace] [--allow-third-party] [--wallet]
// Drives one script, written by the agent for the change it checks, in headless Chromium
// against a live run, once per viewport, and writes video, screenshots,
// ARIA snapshots, console and network logs into RUN_DIR/evidence/drives/<time>-<script>-<viewport>/.
// --wallet (stack runs only): the headless wallet of the browser tests, on the run's own Anvil.
// Exit 0: the script passed at every viewport. 1: it failed. 2: harness or run-health error.
import { execFileSync } from 'node:child_process'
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

const harnessError = (message) => {
  console.error(`drive: ${message}`)
  process.exit(2)
}

const USAGE =
  'usage: node .agents/skills/verify-explorer/scripts/drive.mjs --run RUN_DIR --script <path> [--viewport desktop|mobile|both] [--path /url/path] [--label text] [--trace] [--allow-third-party] [--wallet]'
const FLAGS = {
  '--trace': 'trace',
  '--allow-third-party': 'allowThirdParty',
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
const trim = (url) => (url.length > 300 ? `${url.slice(0, 300)}...` : url)

const uniqueDir = (base) => {
  let dir = base
  for (let n = 2; fs.existsSync(dir); n++) dir = `${base}-${n}`
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

const runViewport = async ({
  chromium,
  expect,
  run,
  runDir,
  scriptFile,
  scriptName,
  mod,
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
    feature: mod.meta?.feature ?? null,
    title: mod.meta?.title ?? null,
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
    trace: args.trace ? 'trace.zip' : null,
    stack: stack ? { rpcUrl: stack.rpcUrl, bignameUrl: stack.bignameUrl } : null,
    wallet: walletKit
      ? { accounts: walletKit.addresses, chainId: stack.chainId, approvals: 0 }
      : null,
  }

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
    const outcome = await Promise.race([
      wallet.authorize(kind).then(() => 'approved'),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve('timeout'), timeoutMs)
      }),
    ])
    clearTimeout(timer)
    appendJsonl(walletFile, {
      time: new Date().toISOString(),
      kind,
      outcome,
    })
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
      text: message.text(),
      location: message.location()?.url ? trim(message.location().url) : null,
    })
  })
  page.on('pageerror', (error) => {
    result.pageErrors++
    appendJsonl(consoleFile, {
      time: new Date().toISOString(),
      type: 'pageerror',
      text: error.message,
      stack: error.stack ?? null,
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
  const step = async (label, fn) => {
    stepNumber++
    const base = `${String(stepNumber).padStart(2, '0')}-${slug(label)}`
    const entry = { n: stepNumber, label, ok: false }
    result.steps.push(entry)
    console.log(`  step ${base}`)
    try {
      const value = await fn()
      entry.ok = true
      Object.assign(entry, await capture(base))
      return value
    } catch (error) {
      entry.error = String(error?.message ?? error).split('\n')[0]
      Object.assign(entry, await capture(`${base}-failure`))
      throw error
    }
  }
  const note = (text) => {
    const entry = { step: stepNumber, text: String(text) }
    result.notes.push(entry)
    console.log(`  note ${entry.text}`)
  }

  try {
    await mod.default({
      page,
      expect,
      step,
      note,
      baseURL: run.url,
      viewport: viewportName,
      path: args.path,
      stack,
      wallet,
      accounts: walletKit?.addresses ?? [],
      approve,
      connectWallet,
      switchAccount,
      Web3RequestKind: kinds,
    })
    if (mod.meta?.failOnPageError && result.pageErrors > 0) {
      throw new Error(
        `${result.pageErrors} uncaught page error(s), see console.jsonl`,
      )
    }
    result.status = 'pass'
  } catch (error) {
    result.error = String(error?.stack ?? error)
  }
  result.finalUrl = page.url()
  if (args.trace)
    await context.tracing
      .stop({ path: path.join(dir, 'trace.zip') })
      .catch(() => null)
  const video = page.video()
  await context.close()
  await browser.close()
  if (video) fs.renameSync(await video.path(), path.join(dir, 'video.webm'))
  result.finishedAt = new Date().toISOString()
  if (!fs.existsSync(path.join(dir, 'video.webm'))) result.video = null
  fs.writeFileSync(
    path.join(dir, 'result.json'),
    `${JSON.stringify(result, null, 2)}\n`,
  )
  writeSummary(dir, result)
  console.log(`RESULT=${result.status} ${scriptName} ${viewportName}`)
  if (result.status !== 'pass')
    console.log(`ERROR=${String(result.error).split('\n')[0]}`)
  console.log(`EVIDENCE=${dir}`)
  return result.status === 'pass'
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
  const mod = await import(pathToFileURL(scriptFile).href)
  if (typeof mod.default !== 'function')
    harnessError(`${scriptFile} has no default export function`)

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
      mod,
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
