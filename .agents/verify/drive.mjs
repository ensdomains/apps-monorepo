// One isolated browser run per viewport, launched by pnpm verify.
import { createHook } from 'node:async_hooks'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  checkStack,
  injectWallet,
  restrictBrowser,
} from '../skills/verify-manager/scripts/stack.mjs'

const harnessError = (message) => {
  process.stderr.write(`drive: ${message}\n`)
  process.exit(2)
}

process.umask(0o077)
const options = { journey: process.argv[2], ...JSON.parse(process.argv[3]) }
const explorer = options.app === 'explorer'
const trace = !explorer || options.trace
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

for (const key of ['journey', 'base-url', 'evidence', 'worktree']) {
  if (!options[key])
    harnessError(`missing ${key === 'journey' ? 'script file' : `--${key}`}`)
}
const viewportName = options.viewport ?? 'desktop'
if (!['desktop', 'mobile'].includes(viewportName)) {
  harnessError('--viewport must be desktop or mobile')
}
const consent = options.consent ?? 'denied'
if (!['denied', 'pending'].includes(consent))
  harnessError('--consent must be denied or pending')
const timeoutSeconds = Number(options.timeout ?? 300)
if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0)
  harnessError('--timeout must be a positive number of seconds')
if (timeoutSeconds > 86_400)
  harnessError('--timeout is in seconds, at most 86400 (one day)')
if (!existsSync(options.journey))
  harnessError(`script ${options.journey} not found`)

const requireFromE2e = createRequire(join(options.worktree, 'e2e/package.json'))
let playwright
try {
  playwright = requireFromE2e('@playwright/test')
} catch (error) {
  harnessError(
    `cannot resolve @playwright/test from e2e/package.json: ${error.message}`,
  )
}
const { chromium } = playwright
const expect = explorer
  ? playwright.expect.configure({ timeout: 30000 })
  : playwright.expect

const journeyPath = resolve(options.journey)
const journeyName = basename(journeyPath).replace(/\.mjs$/, '')
const slug = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)

// Cut query strings and long token-like path segments (RPC API keys) from every URL written.
const redact = (text) =>
  String(text).replace(/(?:https?|wss?):\/\/[^\s"'<>)]+/g, (url) =>
    url
      .replace(/\?.*$/, '?<query>')
      .replace(/\/(?:[\w-]{24,}|[\w-]{20,}(?![\w-]|\.\w))/g, '/<token>'),
  )
const stamp = new Date()
  .toISOString()
  .replace(/[-:]/g, '')
  .replace(/\.\d+Z$/, 'Z')

const claimOutDir = () => {
  if (options.out) {
    mkdirSync(options.out, { recursive: true })
    return resolve(options.out)
  }
  const runs = join(options.evidence, explorer ? 'drives' : 'runs')
  mkdirSync(runs, { recursive: true })
  const base = [
    stamp,
    explorer ? slug(journeyName) : journeyName,
    viewportName,
    !explorer && options.label ? slug(options.label) : null,
    options.slot ? `s${options.slot}` : null,
  ]
    .filter(Boolean)
    .join('-')
  for (let attempt = 1; attempt < 100; attempt++) {
    const candidate = join(runs, attempt === 1 ? base : `${base}-${attempt}`)
    try {
      mkdirSync(candidate)
      return candidate
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  return harnessError('cannot claim an evidence folder')
}

const outDir = claimOutDir()
if (!explorer) mkdirSync(join(outDir, 'steps'), { recursive: true })
const videoTmp = join(outDir, 'video-tmp')
mkdirSync(videoTmp, { recursive: true })
// The script that was run is part of the evidence.
copyFileSync(journeyPath, join(outDir, 'script.mjs'))

const consoleLog = join(outDir, explorer ? 'console.jsonl' : 'console.log')
const networkLog = join(outDir, 'network.jsonl')
writeFileSync(consoleLog, '')
writeFileSync(networkLog, '')
const jsonl = (file, data) =>
  appendFileSync(
    file,
    `${JSON.stringify({ time: new Date().toISOString(), ...data })}\n`,
  )
const log = (message) =>
  explorer
    ? jsonl(consoleLog, { type: 'journey', text: redact(message) })
    : appendFileSync(consoleLog, `[journey] ${redact(message)}\n`)
const viewport =
  viewportName === 'mobile'
    ? { width: 390, height: 844 }
    : explorer
      ? { width: 1280, height: 800 }
      : { width: 1440, height: 900 }
const baseURL = options['base-url']

const report = {
  journey: journeyName,
  journeyFile: journeyPath,
  instance: options.instance ?? null,
  url: baseURL,
  head: options.head ?? null,
  viewport: viewportName,
  viewportSize: viewport,
  consent,
  stack: Boolean(options.chain),
  wallet: Boolean(options.wallet),
  label: options.label ?? null,
  timeoutSeconds,
  startedAt: new Date().toISOString(),
  steps: [],
  notes: [],
  pageErrors: 0,
  blockedRequests: 0,
  path: options.path ?? null,
  thirdPartyBlocked: explorer && !options['allow-third-party'],
  trace: trace ? 'trace.zip' : null,
  verdict: 'error',
  error: null,
  harnessError: null,
}

const writeReports = (videoName) => {
  report.finishedAt = new Date().toISOString()
  report.video = videoName
  if (explorer) {
    Object.assign(report, {
      script: journeyName,
      scriptFile: journeyPath,
      runId: options.instance,
      runMode: options.mode,
      baseURL,
      status: report.verdict === 'pass' ? 'pass' : 'fail',
    })
    console.log(`RESULT=${report.status} ${journeyName} ${viewportName}`)
    if (report.error) console.log(`ERROR=${report.error.split('\n')[0]}`)
    console.log(`EVIDENCE=${outDir}`)
  }
  writeFileSync(
    join(outDir, explorer ? 'result.json' : 'report.json'),
    `${JSON.stringify(report, null, 2)}\n`,
  )
  const lines = [
    `# ${report.journey}: ${report.verdict.toUpperCase()}`,
    '',
    `- instance: ${report.instance ?? 'none'}`,
    `- url: ${report.url}`,
    `- git HEAD: ${report.head ?? 'unknown'}`,
    `- viewport: ${report.viewport} (${viewport.width}x${viewport.height})`,
    ...(explorer
      ? [
          `- Final URL: ${report.finalUrl}`,
          `- Page errors: ${report.pageErrors}; blocked requests: ${report.blockedRequests}`,
          `- Path: ${report.path ?? '-'}; label: ${report.label ?? '-'}`,
        ]
      : [`- consent cookie: ${report.consent}`]),
    `- started: ${report.startedAt}`,
    `- finished: ${report.finishedAt}`,
    `- video: ${report.video ?? 'none'}`,
    ...(report.harnessError ? [`- harness error: ${report.harnessError}`] : []),
    '',
    '## Steps',
    '',
    ...report.steps.map(
      (s) =>
        `${s.n}. ${s.status.toUpperCase()}${s.soft ? ' (soft)' : ''} ${s.name} (${s.ms} ms)${s.error ? `: ${s.error}` : ''}`,
    ),
  ]
  if (report.notes.length)
    lines.push(
      '',
      '## Notes',
      ...report.notes.map((n) => `- step ${n.step}: ${n.text}`),
    )
  if (explorer)
    lines.push(
      '',
      '## Files',
      ...readdirSync(outDir).map((file) => `- ${file}`),
    )
  if (report.error) lines.push('', '## Error', '', '```', report.error, '```')
  writeFileSync(
    join(outDir, explorer ? 'SUMMARY.md' : 'report.md'),
    `${lines.join('\n')}\n`,
  )
}

const within = (promise, ms) =>
  Promise.race([
    Promise.resolve(promise).catch(() => {}),
    new Promise((done) => setTimeout(done, ms)),
  ])

// A script that ends the process itself, for example with process.exit(), gets a report too.
let isReported = false
process.on('exit', () => {
  if (isReported) return
  report.steps = report.steps.map((record) =>
    record.status === 'running'
      ? { ...record, status: 'fail', error: 'did not finish' }
      : record,
  )
  report.verdict = 'error'
  report.error = report.harnessError =
    'the process ended before the run did, for example through process.exit()'
  writeReports(null)
  process.stdout.write(`verdict=error evidence=${outDir}\n`)
  process.exitCode = 2
})

let isOver = false
let resolveInterruption
const interrupted = new Promise((done) => {
  resolveInterruption = done
})

// A promise the script did not await can reject after its step, or when the context closes.
let lateError = null
process.on('unhandledRejection', (error) => {
  lateError ??= `a promise the script did not await was rejected: ${redact(String(error?.stack ?? error))}`
  log(`unhandled rejection: ${String(error?.message ?? error).split('\n')[0]}`)
})
// A throw in an event listener or a timer of the script ends the run as a failure.
process.on('uncaughtException', (error) => {
  lateError ??= `the script threw outside its own flow: ${redact(String(error?.stack ?? error))}`
  log(`uncaught exception: ${String(error?.message ?? error).split('\n')[0]}`)
  resolveInterruption({ kind: 'fail', error: lateError })
})

// What the script starts must be over when it returns. A call that is still running then rejects,
// and Node reports that rejection only if nothing in the script waits for the call.
let endScript
const scriptEnd = new Promise((done) => {
  endScript = done
})
const untilEnd = (name, result) =>
  typeof result?.then === 'function'
    ? Promise.race([
        result,
        scriptEnd.then(() => {
          throw new Error(`${name} was still running when the script returned`)
        }),
      ])
    : result
const awaited =
  (name, call) =>
  (...args) =>
    untilEnd(name, call(...args))

const checkedMatchers = (matchers, isPromise) =>
  new Proxy(
    {},
    {
      get: (_target, name) => {
        const matcher = matchers[name]
        if (typeof matcher === 'object')
          return checkedMatchers(matcher, isPromise && name === 'not')
        if (typeof matcher !== 'function') return matcher
        return (...args) => {
          if (isPromise)
            throw new Error(
              `expect got a promise before ${name}: await the value first`,
            )
          return untilEnd(`expect ${name}`, matcher(...args))
        }
      },
    },
  )
const checkedExpect = (original) =>
  new Proxy(original, {
    apply: (_target, _self, args) =>
      checkedMatchers(original(...args), typeof args[0]?.then === 'function'),
    get: (_target, name) => {
      if (name === 'poll')
        return (...args) => checkedMatchers(original.poll(...args), false)
      if (name === 'soft')
        return (...args) =>
          checkedMatchers(
            original.soft(...args),
            typeof args[0]?.then === 'function',
          )
      if (name === 'configure' || name === 'extend')
        return (...args) => checkedExpect(original[name](...args))
      return original[name]
    },
  })

// Timers and requests that the script starts by itself, not through the runner.
const scriptURL = pathToFileURL(realpathSync(journeyPath)).href
const calledByScript = () => {
  const callers = String(new Error().stack).split('\n').slice(1)
  return (
    callers
      .find(
        (line) =>
          line.includes(import.meta.url) === false &&
          /node:|\(<anonymous>\)/.test(line) === false,
      )
      ?.includes(scriptURL) === true
  )
}
const scriptTimers = new Map()
createHook({
  init: (id, type, _trigger, timer) => {
    if (type === 'Timeout' && calledByScript()) scriptTimers.set(id, timer)
  },
  // A timer is over once it fires, an interval only when it is cleared.
  before: (id) => {
    if (!scriptTimers.get(id)?._repeat) scriptTimers.delete(id)
  },
  destroy: (id) => scriptTimers.delete(id),
}).enable()
const { fetch } = globalThis
globalThis.fetch = (...args) =>
  calledByScript() ? untilEnd('fetch', fetch(...args)) : fetch(...args)

async function snapshot(file) {
  const aria = await page
    .locator('body')
    .ariaSnapshot({ timeout: 5000 })
    .catch((error) => `# aria snapshot failed: ${redact(error.message)}`)
  writeFileSync(join(outDir, file), `${aria}\n`)
}
let browser
let context
let page
const pages = []

// Outcome of the run: { kind: 'pass' | 'fail' | 'timeout' | 'signal' | 'harness', error?, name? }
const work = (async () => {
  try {
    const journeyModule = await import(pathToFileURL(journeyPath).href)
    if (typeof journeyModule.default !== 'function') {
      return {
        kind: 'harness',
        error: 'the script must default-export an async function',
      }
    }

    // This runner finalises on signals itself, so Playwright's own signal handlers are off.
    report.feature = journeyModule.meta?.feature ?? null
    report.title = journeyModule.meta?.title ?? null
    const endpoints = explorer ? null : await checkStack(options)
    browser = await chromium.launch({
      executablePath: explorer
        ? process.env.VERIFY_EXPLORER_CHROMIUM
        : undefined,
      headless: true,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      ...(endpoints
        ? { args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] }
        : {}),
    })
    report.browser = browser.version()
    context = await browser.newContext({
      baseURL,
      ...(endpoints ? { serviceWorkers: 'block' } : {}),
      viewport,
      ...(viewportName === 'mobile' ? { isMobile: true, hasTouch: true } : {}),
      timezoneId: 'UTC',
      locale: 'en-US',
      recordVideo: { dir: videoTmp, size: viewport },
    })
    if (endpoints) await restrictBrowser(context, endpoints)
    if (!explorer && consent === 'denied') {
      await context.addCookies([
        { name: 'ens_analytics_consent', value: '0', url: baseURL },
      ])
    }
    if (trace)
      await context.tracing.start({ screenshots: true, snapshots: true })

    if (report.thirdPartyBlocked)
      await context.route(isThirdParty, (route) => {
        report.blockedRequests++
        const req = route.request()
        jsonl(networkLog, {
          blocked: true,
          method: req.method(),
          url: redact(req.url()),
          resourceType: req.resourceType(),
        })
        return route.abort('blockedbyclient')
      })
    context.on('page', (candidate) => {
      pages.push(candidate)
      candidate.on('console', (message) => {
        const location = message.location()
        const text = redact(message.text())
        const url = redact(location.url ?? '')
        if (explorer)
          jsonl(consoleLog, { type: message.type(), text, location: url })
        else
          appendFileSync(
            consoleLog,
            `[${message.type()}] ${text} (${url}:${location.lineNumber ?? 0})\n`,
          )
      })
      candidate.on('pageerror', (error) => {
        report.pageErrors++
        if (explorer)
          jsonl(consoleLog, {
            type: 'pageerror',
            text: redact(error.message),
            stack: redact(error.stack),
          })
        else
          appendFileSync(consoleLog, `[pageerror] ${redact(error.message)}\n`)
      })
    })
    const recordRequest = (req, status) =>
      jsonl(networkLog, {
        event: status === null ? 'requestfailed' : 'response',
        status,
        error: status >= 400,
        method: req.method(),
        url: redact(req.url()),
        type: req.resourceType(),
        resourceType: req.resourceType(),
        failure: req.failure()?.errorText ?? null,
      })
    context.on('requestfailed', (req) => recordRequest(req, null))
    context.on('response', (response) =>
      recordRequest(response.request(), response.status()),
    )
    page = await context.newPage()
    const setup = {
      page,
      expect,
      options,
      endpoints,
      log,
      dir: outDir,
      report,
    }
    let helpers = {}
    if (explorer) {
      page.setDefaultTimeout(30000)
      page.setDefaultNavigationTimeout(60000)
      const { explorerHelpers } = await import(
        '../skills/verify-explorer/scripts/wallet.mjs'
      )
      helpers = await explorerHelpers(setup)
    } else if (options.wallet) helpers = await injectWallet(setup)

    let stepNumber = 0
    const note = (text) => {
      report.notes.push({ step: stepNumber, text: redact(text) })
      log(text)
    }
    const step = async (name, fn, stepOptions = {}) => {
      if (isOver) throw new Error('the run has ended')
      stepNumber += 1
      const n = String(stepNumber).padStart(2, '0')
      const record = {
        n,
        name,
        status: 'running',
        soft: stepOptions.soft === true,
        ms: 0,
      }
      report.steps.push(record)
      const started = Date.now()
      try {
        const result = await fn()
        if (record.status === 'running') record.status = 'pass'
        return result
      } catch (error) {
        if (record.status === 'running') {
          record.status = 'fail'
          record.error = redact(String(error?.message ?? error).split('\n')[0])
        }
        if (record.soft) return undefined
        throw error
      } finally {
        record.ms = Date.now() - started
        const base = `${n}-${slug(name) || 'step'}${explorer && record.status === 'fail' ? '-failure' : ''}`
        const screenshot = explorer
          ? `${base}.png`
          : join('steps', `${base}.png`)
        await within(page.screenshot({ path: join(outDir, screenshot) }), 8000)
        if (explorer) {
          const aria = `${base}.aria.yml`
          await snapshot(aria)
          Object.assign(record, {
            n: Number(n),
            label: name,
            ok: record.status === 'pass',
            screenshot,
            aria,
          })
        }
      }
    }

    // Waits until React has hydrated the element: React drops text typed into an element before then.
    const hydrated = async (locator, { timeout = 60_000 } = {}) => {
      const handle = await locator.elementHandle({ timeout })
      try {
        await page.waitForFunction(
          (el) => Object.keys(el).some((key) => key.startsWith('__reactProps')),
          handle,
          { timeout },
        )
      } finally {
        await handle.dispose().catch(() => {})
      }
    }

    try {
      const calls = Object.entries({ step, hydrated, ...helpers }).map(
        ([name, value]) => [
          name,
          typeof value === 'function' ? awaited(name, value) : value,
        ],
      )
      await journeyModule.default({
        page,
        context,
        baseURL,
        expect: checkedExpect(expect),
        log,
        note,
        viewport: viewportName,
        path: report.path,
        ...Object.fromEntries(calls),
      })
      if (journeyModule.meta?.failOnPageError && report.pageErrors)
        throw Error(`${report.pageErrors} uncaught page error(s)`)
      // One turn, so that a timer the script has just cleared is gone.
      await new Promise(setImmediate)
      endScript()
      await new Promise(setImmediate)
      // AbortSignal.timeout has a timer that nobody can clear, and Node does not wait for it either.
      const hasTimer = [...scriptTimers.values()].some((timer) =>
        timer.hasRef(),
      )
      if (lateError === null && hasTimer)
        return {
          kind: 'fail',
          error:
            'a timer of the script was still running when it returned: await it or clear it',
        }
      return { kind: 'pass' }
    } catch (error) {
      return { kind: 'fail', error: String(error?.stack ?? error) }
    }
  } catch (error) {
    return { kind: 'harness', error: String(error?.stack ?? error) }
  }
})()

for (const name of ['SIGINT', 'SIGTERM']) {
  process.on(name, () => {
    resolveInterruption({ kind: 'signal', name })
  })
}
let timer
const timedOut = new Promise((done) => {
  timer = setTimeout(() => done({ kind: 'timeout' }), timeoutSeconds * 1000)
})

const outcome = await Promise.race([work, interrupted, timedOut])
clearTimeout(timer)
isOver = true

// Finalise: runs for every outcome, including timeout and signals.
for (const record of report.steps) {
  if (record.status === 'running') {
    record.status = 'fail'
    record.error =
      outcome.kind === 'timeout'
        ? 'still running when the run timed out'
        : outcome.kind === 'signal'
          ? 'still running when the run was interrupted'
          : 'did not finish'
  }
}
let exitCode
if (outcome.kind === 'pass') {
  const missingStep = !explorer && report.steps.length === 0
  const failed =
    missingStep || report.steps.some((record) => record.status === 'fail')
  if (missingStep)
    report.error = 'the script ran no step, so it checked nothing'
  report.verdict = failed ? 'fail' : 'pass'
  exitCode = failed ? 1 : 0
} else if (outcome.kind === 'fail') {
  report.verdict = 'fail'
  report.error = redact(outcome.error)
  exitCode = 1
} else if (outcome.kind === 'timeout') {
  report.verdict = 'timeout'
  report.error = `the run exceeded --timeout ${timeoutSeconds} s`
  exitCode = 1
} else if (outcome.kind === 'signal') {
  report.verdict = 'interrupted'
  report.error = `received ${outcome.name}`
  exitCode = 2
} else {
  report.verdict = 'error'
  report.error = redact(outcome.error ?? 'harness error')
  report.harnessError = report.error.split('\n')[0]
  exitCode = 2
}

if (page) {
  await within(
    page.screenshot({ path: join(outDir, 'final.png'), fullPage: false }),
    8000,
  )
  report.finalUrl = redact(page.url())
  await snapshot('final.aria.yml')
}
const videos = pages.map((candidate) => candidate.video()).filter(Boolean)
if (context) {
  if (trace)
    await within(
      context.tracing.stop({ path: join(outDir, 'trace.zip') }),
      20_000,
    )
  await within(context.close(), 20_000)
}

// Video paths are final only after the context is closed.
let videoName = null
const videoProblems = []
for (const [index, video] of videos.entries()) {
  const source = await Promise.race([
    video.path().catch(() => null),
    new Promise((done) => setTimeout(() => done(null), 10_000)),
  ])
  const target = join(
    outDir,
    index === 0 ? 'video.webm' : `video-${index + 1}.webm`,
  )
  try {
    if (!source) throw new Error('no video path')
    renameSync(source, target)
    if (statSync(target).size === 0) throw new Error('video is empty')
    if (index === 0) videoName = basename(target)
  } catch (error) {
    videoProblems.push(`video ${index + 1}: ${error.message}`)
  }
}
if (videoName === null) {
  videoProblems.unshift('video.webm was not produced')
}
if (videoProblems.length > 0 && videoName === null) {
  report.harnessError = [report.harnessError, ...videoProblems]
    .filter(Boolean)
    .join('; ')
  if (report.verdict === 'pass') report.verdict = 'error'
  exitCode = 2
}

if (browser) await within(browser.close(), 15_000)
if (lateError) {
  report.error ??= lateError
  if (report.verdict === 'pass') {
    report.verdict = 'fail'
    exitCode = 1
  }
}
try {
  if (existsSync(videoTmp) && readdirSync(videoTmp).length === 0)
    rmdirSync(videoTmp)
} catch {
  // a non-empty video-tmp stays as evidence
}
writeReports(videoName)
isReported = true
if (!explorer)
  process.stdout.write(`verdict=${report.verdict} evidence=${outDir}\n`)
process.exit(exitCode)
