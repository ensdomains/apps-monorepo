#!/usr/bin/env node
// Playwright runner for verify-manager. Run through `verify-manager drive`.
//
//   node drive.mjs <script.mjs> --base-url URL --evidence DIR --worktree DIR
//        [--instance ID] [--slot K] [--head SHA] [--viewport desktop|mobile]
//        [--label TEXT] [--consent denied|pending] [--out DIR] [--timeout SECONDS]
//        [--gif auto|off]
//
// The script (the agent's own, written for its change) default-exports
//   async ({ page, context, baseURL, step, expect, log, hydrated }) => void.
// Verdicts: pass, fail, timeout, interrupted, error. The GIF never changes a verdict.
// Exit codes: 0 pass, 1 script failed or timed out, 2 harness error or signal.
import { spawnSync } from 'node:child_process'
import { createHook } from 'node:async_hooks'
import { createRequire } from 'node:module'
import {
  accessSync,
  appendFileSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, delimiter, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkStack, injectWallet, restrictBrowser } from './stack.mjs'

const harnessError = (message) => {
  process.stderr.write(`drive: ${message}\n`)
  process.exit(2)
}

const parseArgs = (argv) => {
  const [journey, ...rest] = argv
  const options = { journey }
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i]?.startsWith('--')) harnessError(`unexpected argument ${rest[i]}`)
    if (rest[i + 1] === undefined) harnessError(`option ${rest[i]} needs a value`)
    options[rest[i].slice(2)] = rest[i + 1]
  }
  return options
}

const options = parseArgs(process.argv.slice(2))
for (const key of ['journey', 'base-url', 'evidence', 'worktree']) {
  if (!options[key]) harnessError(`missing ${key === 'journey' ? 'script file' : `--${key}`}`)
}
const viewportName = options.viewport ?? 'desktop'
if (!['desktop', 'mobile'].includes(viewportName)) {
  harnessError('--viewport must be desktop or mobile')
}
const consent = options.consent ?? 'denied'
if (!['denied', 'pending'].includes(consent)) harnessError('--consent must be denied or pending')
const timeoutSeconds = Number(options.timeout ?? 300)
if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) harnessError('--timeout must be a positive number of seconds')
if (timeoutSeconds > 86_400) harnessError('--timeout is in seconds, at most 86400 (one day)')
const gifMode = options.gif ?? 'auto'
if (!['auto', 'off'].includes(gifMode)) harnessError('--gif must be auto or off')
if (!existsSync(options.journey)) harnessError(`script ${options.journey} not found`)

const requireFromE2e = createRequire(join(options.worktree, 'e2e/package.json'))
let playwright
try {
  playwright = requireFromE2e('@playwright/test')
} catch (error) {
  harnessError(`cannot resolve @playwright/test from e2e/package.json: ${error.message}`)
}
const { chromium, expect } = playwright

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
    url.replace(/\?.*$/, '?<query>').replace(/\/(?:[\w-]{24,}|[\w-]{20,}(?![\w-]|\.\w))/g, '/<token>'),
  )
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')

const claimOutDir = () => {
  if (options.out) {
    mkdirSync(options.out, { recursive: true })
    return resolve(options.out)
  }
  const runs = join(options.evidence, 'runs')
  mkdirSync(runs, { recursive: true })
  const base = [stamp, journeyName, viewportName, options.label ? slug(options.label) : null, options.slot ? `s${options.slot}` : null]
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
mkdirSync(join(outDir, 'steps'), { recursive: true })
const videoTmp = join(outDir, 'video-tmp')
mkdirSync(videoTmp, { recursive: true })
// The script that was run is part of the evidence.
copyFileSync(journeyPath, join(outDir, 'script.mjs'))

const consoleLog = join(outDir, 'console.log')
const networkLog = join(outDir, 'network.jsonl')
writeFileSync(consoleLog, '')
writeFileSync(networkLog, '')
const log = (message) => appendFileSync(consoleLog, `[journey] ${redact(message)}\n`)

const viewport = viewportName === 'mobile' ? { width: 390, height: 844 } : { width: 1440, height: 900 }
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
  verdict: 'error',
  error: null,
  harnessError: null,
  gif: null,
}

// ------------------------------------------------------------------ GIF
// A GIF of the run beside video.webm, for a pull request. Needs a full ffmpeg on
// PATH; the ffmpeg that comes with Playwright cannot write a GIF. The GIF never
// changes the verdict.
const GIF_LIMIT_BYTES = 10_000_000 // GitHub takes a GIF of up to 10 MB in a pull request
const GIF_TIME_LIMIT_MS = 120_000 // the whole conversion, every attempt included
const GIF_ATTEMPTS = [
  { fps: 8, maxWidth: 960 },
  { fps: 6, maxWidth: 720 },
  { fps: 5, maxWidth: 540 },
]

const findOnPath = (name) => {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, name)
    try {
      accessSync(candidate, fsConstants.X_OK)
      return candidate
    } catch {
      // not in this folder
    }
  }
  return null
}

// Runs one ffmpeg child. When the time limit passes, spawnSync ends that child,
// and only that child, through its own handle with SIGKILL.
const runFfmpeg = (ffmpeg, args, ms) =>
  spawnSync(ffmpeg, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: Math.max(1, ms),
    killSignal: 'SIGKILL',
    maxBuffer: 4 * 1024 * 1024,
  })

const lastLine = (text) => redact(String(text ?? '').trim().split('\n').pop() ?? '')

const removeOwnGif = (gifFile) => {
  try {
    unlinkSync(gifFile)
  } catch {
    // nothing was written
  }
}

const makeGif = (videoFile) => {
  const gifFile = join(outDir, 'video.gif')
  const paletteFile = join(outDir, 'palette.png')
  const ffmpeg = findOnPath('ffmpeg')
  if (!ffmpeg) {
    return { file: null, note: 'no ffmpeg on PATH, so no GIF was made (the ffmpeg that comes with Playwright cannot write one)' }
  }
  const deadline = Date.now() + GIF_TIME_LIMIT_MS
  const probe = runFfmpeg(ffmpeg, ['-hide_banner', '-encoders'], Math.min(15_000, GIF_TIME_LIMIT_MS))
  if (probe.status !== 0 || !/^\s*V\S*\s+gif\s/m.test(probe.stdout ?? '')) {
    return { file: null, ffmpeg, note: `${ffmpeg} has no GIF encoder, so no GIF was made` }
  }
  for (const [index, attempt] of GIF_ATTEMPTS.entries()) {
    const left = deadline - Date.now()
    if (left <= 0) {
      removeOwnGif(gifFile)
      return { file: null, ffmpeg, note: `the GIF conversion reached its time limit of ${GIF_TIME_LIMIT_MS / 1000} s, so no GIF was made` }
    }
    const scale = `fps=${attempt.fps},scale='min(${attempt.maxWidth},iw)':-1:flags=lanczos`
    const convert = (input, output) => runFfmpeg(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', videoFile, ...input, output], deadline - Date.now())
    // Two calls: one call for the palette and the GIF keeps every picture in memory.
    const palette = convert(['-vf', `${scale},palettegen=stats_mode=diff`], paletteFile)
    const result = palette.status === 0
      ? convert(['-i', paletteFile, '-lavfi', `${scale}[v];[v][1:v]paletteuse=dither=bayer:bayer_scale=4`, '-loop', '0'], gifFile)
      : palette
    rmSync(paletteFile, { force: true })
    if (result.error?.code === 'ETIMEDOUT') {
      removeOwnGif(gifFile)
      return { file: null, ffmpeg, note: `the GIF conversion passed its time limit of ${GIF_TIME_LIMIT_MS / 1000} s and its ffmpeg was ended, so no GIF was made` }
    }
    if (result.signal) {
      removeOwnGif(gifFile)
      return { file: null, ffmpeg, note: `ffmpeg ended with ${result.signal}, so no GIF was made` }
    }
    if (result.status !== 0 || !existsSync(gifFile)) {
      removeOwnGif(gifFile)
      return { file: null, ffmpeg, note: `ffmpeg could not write the GIF (exit ${result.status}): ${lastLine(result.stderr || result.error?.message)}` }
    }
    const bytes = statSync(gifFile).size
    const made = { file: basename(gifFile), bytes, fps: attempt.fps, maxWidth: attempt.maxWidth, reduced: index > 0, ffmpeg }
    if (bytes <= GIF_LIMIT_BYTES) {
      return {
        ...made,
        note: index > 0 ? `made smaller to stay within GitHub's 10 MB limit: ${attempt.fps} pictures a second, at most ${attempt.maxWidth} px wide` : null,
      }
    }
    if (index === GIF_ATTEMPTS.length - 1) {
      return { ...made, note: `still over GitHub's 10 MB limit at ${attempt.fps} pictures a second and ${attempt.maxWidth} px; trim the video before attaching it` }
    }
  }
  return { file: null, ffmpeg, note: 'no GIF was made' }
}

const writeReports = (videoName) => {
  report.finishedAt = new Date().toISOString()
  report.video = videoName
  writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  const lines = [
    `# ${report.journey}: ${report.verdict.toUpperCase()}`,
    '',
    `- instance: ${report.instance ?? 'none'}`,
    `- url: ${report.url}`,
    `- git HEAD: ${report.head ?? 'unknown'}`,
    `- viewport: ${report.viewport} (${viewport.width}x${viewport.height})`,
    `- consent cookie: ${report.consent}`,
    `- started: ${report.startedAt}`,
    `- finished: ${report.finishedAt}`,
    `- video: ${report.video ?? 'none'}`,
    `- gif: ${report.gif?.file ? `${report.gif.file} (${(report.gif.bytes / 1_000_000).toFixed(2)} MB, ${report.gif.fps} pictures a second, at most ${report.gif.maxWidth} px wide)` : 'none'}${report.gif?.note ? `; ${report.gif.note}` : ''}`,
    ...(report.harnessError ? [`- harness error: ${report.harnessError}`] : []),
    '',
    '## Steps',
    '',
    ...report.steps.map((s) => `${s.n}. ${s.status.toUpperCase()}${s.soft ? ' (soft)' : ''} ${s.name} (${s.ms} ms)${s.error ? `: ${s.error}` : ''}`),
  ]
  if (report.error) lines.push('', '## Error', '', '```', report.error, '```')
  writeFileSync(join(outDir, 'report.md'), `${lines.join('\n')}\n`)
}

const within = (promise, ms) =>
  Promise.race([Promise.resolve(promise).catch(() => {}), new Promise((done) => setTimeout(done, ms))])

// A script that ends the process itself, for example with process.exit(), gets a report too.
let isReported = false
process.on('exit', () => {
  if (isReported) return
  report.steps = report.steps.map((record) => (record.status === 'running' ? { ...record, status: 'fail', error: 'did not finish' } : record))
  report.verdict = 'error'
  report.error = report.harnessError = 'the process ended before the run did, for example through process.exit()'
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

// Timers and requests that the script starts by itself, not through the runner.
const scriptURL = pathToFileURL(realpathSync(journeyPath)).href
const calledByScript = () => {
  const callers = String(new Error().stack).split('\n').slice(1)
  return callers.find((line) => line.includes(import.meta.url) === false && /node:|\(<anonymous>\)/.test(line) === false)?.includes(scriptURL) === true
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
globalThis.fetch = (...args) => (calledByScript() ? untilEnd('fetch', fetch(...args)) : fetch(...args))

let browser
let context
let page
const pages = []

// Outcome of the run: { kind: 'pass' | 'fail' | 'timeout' | 'signal' | 'harness', error?, name? }
const work = (async () => {
  try {
    const journeyModule = await import(pathToFileURL(journeyPath).href)
    if (typeof journeyModule.default !== 'function') {
      return { kind: 'harness', error: 'the script must default-export an async function' }
    }

    // This runner finalises on signals itself, so Playwright's own signal handlers are off.
    const endpoints = checkStack(options)
    browser = await chromium.launch({
      headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
      ...(endpoints ? { args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] } : {}),
    })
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
    if (consent === 'denied') {
      await context.addCookies([{ name: 'ens_analytics_consent', value: '0', url: baseURL }])
    }
    await context.tracing.start({ screenshots: true, snapshots: true })

    const attach = (candidate) => {
      pages.push(candidate)
      candidate.on('console', (message) => {
        const where = message.location()
        appendFileSync(consoleLog, `[${message.type()}] ${redact(message.text())} (${redact(where.url ?? '')}:${where.lineNumber ?? 0})\n`)
      })
      candidate.on('pageerror', (error) => appendFileSync(consoleLog, `[pageerror] ${redact(error.message)}\n`))
      candidate.on('requestfailed', (request) =>
        appendFileSync(
          networkLog,
          `${JSON.stringify({ event: 'requestfailed', method: request.method(), url: redact(request.url()), failure: request.failure()?.errorText ?? null })}\n`,
        ),
      )
      candidate.on('response', (response) =>
        appendFileSync(
          networkLog,
          `${JSON.stringify({ event: 'response', status: response.status(), error: response.status() >= 400, method: response.request().method(), type: response.request().resourceType(), url: redact(response.url()) })}\n`,
        ),
      )
    }
    context.on('page', attach)
    page = await context.newPage()
    const helpers = options.wallet
      ? await injectWallet({ page, expect, options, endpoints, requireFromE2e, log })
      : {}

    let stepNumber = 0
    const step = async (name, fn, stepOptions = {}) => {
      if (isOver) throw new Error('the run has ended')
      stepNumber += 1
      const n = String(stepNumber).padStart(2, '0')
      const record = { n, name, status: 'running', soft: stepOptions.soft === true, ms: 0 }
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
        await within(page.screenshot({ path: join(outDir, 'steps', `${n}-${slug(name) || 'step'}.png`) }), 8000)
      }
    }

    // Waits until React has hydrated the element: React drops text typed into an element before then.
    const hydrated = async (locator, { timeout = 60_000 } = {}) => {
      const handle = await locator.elementHandle({ timeout })
      try {
        await page.waitForFunction((el) => Object.keys(el).some((key) => key.startsWith('__reactProps')), handle, { timeout })
      } finally {
        await handle.dispose().catch(() => {})
      }
    }

    try {
      const calls = Object.entries({ step, hydrated, ...helpers }).map(([name, value]) => [name, typeof value === 'function' ? awaited(name, value) : value])
      await journeyModule.default({ page, context, baseURL, expect: checkedExpect(expect), log, ...Object.fromEntries(calls) })
      // One turn, so that a timer the script has just cleared is gone.
      await new Promise(setImmediate)
      endScript()
      await new Promise(setImmediate)
      // AbortSignal.timeout has a timer that nobody can clear, and Node does not wait for it either.
      const hasTimer = [...scriptTimers.values()].some((timer) => timer.hasRef())
      if (lateError === null && hasTimer) return { kind: 'fail', error: 'a timer of the script was still running when it returned: await it or clear it' }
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
    record.error = outcome.kind === 'timeout' ? 'still running when the run timed out' : outcome.kind === 'signal' ? 'still running when the run was interrupted' : 'did not finish'
  }
}
let exitCode
if (outcome.kind === 'pass') {
  const failed = report.steps.length === 0 || report.steps.some((record) => record.status === 'fail')
  if (report.steps.length === 0) report.error = 'the script ran no step, so it checked nothing'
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
  await within(page.screenshot({ path: join(outDir, 'final.png'), fullPage: false }), 8000)
  const aria = await Promise.race([
    page.locator('body').ariaSnapshot({ timeout: 5000 }).catch((error) => `# aria snapshot failed: ${error.message}`),
    new Promise((done) => setTimeout(() => done('# aria snapshot timed out'), 8000)),
  ])
  writeFileSync(join(outDir, 'final.aria.yml'), `${aria}\n`)
}
const videos = pages.map((candidate) => candidate.video()).filter(Boolean)
if (context) {
  await within(context.tracing.stop({ path: join(outDir, 'trace.zip') }), 20_000)
  await within(context.close(), 20_000)
}

// Video paths are final only after the context is closed.
let videoName = null
const videoProblems = []
for (const [index, video] of videos.entries()) {
  const source = await Promise.race([video.path().catch(() => null), new Promise((done) => setTimeout(() => done(null), 10_000))])
  const target = join(outDir, index === 0 ? 'video.webm' : `video-${index + 1}.webm`)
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
  report.harnessError = [report.harnessError, ...videoProblems].filter(Boolean).join('; ')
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
  if (existsSync(videoTmp) && readdirSync(videoTmp).length === 0) rmdirSync(videoTmp)
} catch {
  // a non-empty video-tmp stays as evidence
}
if (gifMode === 'off') {
  report.gif = null
} else if (videoName === null) {
  report.gif = { file: null, note: 'no video was written, so no GIF was made' }
} else if (outcome.kind === 'signal') {
  report.gif = { file: null, note: `the run was interrupted (${outcome.name}), so no GIF was made` }
} else {
  report.gif = makeGif(join(outDir, videoName))
}
writeReports(videoName)
isReported = true
process.stdout.write(`verdict=${report.verdict} evidence=${outDir}\n`)
if (report.gif) {
  process.stdout.write(
    report.gif.file
      ? `gif=${join(outDir, report.gif.file)} bytes=${report.gif.bytes}${report.gif.note ? ` note=${report.gif.note}` : ''}\n`
      : `gif=none note=${report.gif.note}\n`,
  )
}
process.exit(exitCode)
