#!/usr/bin/env node
// Node helpers for the verify-manager bash CLI. Subcommands:
//   hash <text>                      short sha256 (10 hex)
//   json-write <file> k=v|k:=json... write a JSON object ("k:=" takes JSON, "k=" a string)
//   json-get <file> <key>            print one top-level value (strings raw, others as JSON)
//   spawn --cwd D --log F [--pidfile F] --env K=V... -- cmd args...
//                                    start detached in its own process group, print pid
//                                    ("@node" as cmd means this node binary)
//   killgroup <pgid> <TERM|KILL>     signal a whole process group (pgid must pass parseGroupId)
//   http-check <url> [marker]        exit 0 when GET answers 200 (and the body holds marker)
//   check-vite-config <file>         exit 1 with a message when the cloudflare(...) options drifted
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** A process group id the CLI may signal: a decimal integer above 1, nothing else. */
export const parseGroupId = (text) => {
  if (typeof text !== 'string' || !/^[1-9][0-9]*$/.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) && value > 1 ? value : null
}

/** The options the wrapper config reproduces for cloudflare(...), whitespace removed. */
export const EXPECTED_CLOUDFLARE_OPTIONS = "{viteEnvironment:{name:'ssr'}}"

const normalise = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
    .replace(/\s+/g, '')
    .replace(/"/g, "'")
    .replace(/,([}\])])/g, '$1')

/** The normalised argument text of the single cloudflare(...) call in a config source, or null. */
export const extractCloudflareOptions = (source) => {
  const calls = [...source.matchAll(/\bcloudflare\(/g)]
  if (calls.length !== 1) return null
  const open = calls[0].index + calls[0][0].length - 1
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '(') depth += 1
    else if (source[i] === ')') {
      depth -= 1
      if (depth === 0) return normalise(source.slice(open + 1, i))
    }
  }
  return null
}

/** Null when the base config still matches the wrapper, else a message for the operator. */
export const cloudflareDrift = (source) => {
  const found = extractCloudflareOptions(source)
  if (found === EXPECTED_CLOUDFLARE_OPTIONS) return null
  return `apps/manager/vite.config.ts calls cloudflare(${found ?? '<not exactly one call found>'}) but scripts/vite.verify.config.mjs reproduces cloudflare(${EXPECTED_CLOUDFLARE_OPTIONS}); update the wrapper and EXPECTED_CLOUDFLARE_OPTIONS in scripts/util.mjs`
}

// Environment variables a launched app may inherit from the caller.
const ENV_ALLOW = [
  'PATH',
  'TMPDIR',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'TERM',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
]

const fail = (message, code = 2) => {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}

const commands = (args) => ({
  hash: () => {
    process.stdout.write(
      `${createHash('sha256')
        .update(args[0] ?? '')
        .digest('hex')
        .slice(0, 10)}\n`,
    )
  },

  'json-write': () => {
    const [file, ...pairs] = args
    const object = {}
    for (const pair of pairs) {
      const typed = pair.indexOf(':=')
      const plain = pair.indexOf('=')
      if (typed !== -1 && typed < plain) {
        object[pair.slice(0, typed)] = JSON.parse(pair.slice(typed + 2))
      } else {
        object[pair.slice(0, plain)] = pair.slice(plain + 1)
      }
    }
    writeFileSync(file, `${JSON.stringify(object, null, 2)}\n`)
  },

  'json-get': () => {
    const [file, key] = args
    let value
    try {
      value = JSON.parse(readFileSync(file, 'utf8'))[key]
    } catch {
      process.exit(1)
    }
    if (value === undefined) process.exit(1)
    process.stdout.write(
      `${typeof value === 'string' ? value : JSON.stringify(value)}\n`,
    )
  },

  spawn: () => {
    const separator = args.indexOf('--')
    const flags = args.slice(0, separator)
    const command = args.slice(separator + 1)
    const options = { cwd: undefined, log: undefined, pidfile: undefined }
    const env = {}
    for (const name of ENV_ALLOW) {
      if (process.env[name] !== undefined) env[name] = process.env[name]
    }
    for (let i = 0; i < flags.length; i += 2) {
      if (flags[i] === '--cwd') options.cwd = flags[i + 1]
      else if (flags[i] === '--log') options.log = flags[i + 1]
      else if (flags[i] === '--pidfile') options.pidfile = flags[i + 1]
      else if (flags[i] === '--env') {
        const pair = flags[i + 1]
        const eq = pair.indexOf('=')
        env[pair.slice(0, eq)] = pair.slice(eq + 1)
      } else fail(`spawn: unknown flag ${flags[i]}`)
    }
    if (env.VERIFY_MANAGER_STACK_PORT) {
      const port = Number(env.VERIFY_MANAGER_STACK_PORT)
      const rpc = `http://127.0.0.1:${port + 1}`
      Object.assign(env, {
        VITE_ENS_NETWORK: 'sepolia',
        VITE_RPC_URL: rpc,
        VITE_RPC_URL_SERVER: rpc,
        ANVIL_RPC_URL: rpc,
        VITE_BIGNAME_API_URL: `http://127.0.0.1:${port + 2}`,
        VITE_API_URL: `http://127.0.0.1:${port}/api`,
        VITE_L2_RPC_URLS: [84532, 421614, 11155420].map((id) => `${id}=http://127.0.0.1:${port}/disabled-l2`).join(','),
        VITE_FF_USE_EOA: 'true',
        VITE_USE_MOCK_WALLET: 'false',
        VITE_PUBLIC_POSTHOG_DEBUG: 'false',
      })
    }
    const logFd = openSync(options.log, 'a')
    const executable = command[0] === '@node' ? process.execPath : command[0]
    const child = spawn(executable, command.slice(1), {
      cwd: options.cwd,
      env,
      detached: true,
      stdio: ['ignore', logFd, logFd],
    })
    child.unref()
    closeSync(logFd)
    if (child.pid === undefined) fail('spawn: no pid')
    if (options.pidfile) writeFileSync(options.pidfile, `${child.pid}\n`)
    process.stdout.write(`${child.pid}\n`)
  },

  killgroup: () => {
    const [rawGroup, signal] = args
    const group = parseGroupId(rawGroup)
    if (group === null) fail(`killgroup: refusing group id "${rawGroup ?? ''}" (need a decimal integer above 1)`)
    if (signal !== 'TERM' && signal !== 'KILL') fail(`killgroup: refusing signal "${signal ?? ''}"`)
    try {
      process.kill(-group, `SIG${signal}`)
    } catch (error) {
      if (error.code !== 'ESRCH') fail(`killgroup: ${error.message}`)
    }
  },

  'http-check': async () => {
    const [url, marker] = args
    try {
      const response = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      })
      const body = await response.text()
      if (response.status !== 200) process.exit(1)
      if (marker && !body.includes(marker)) process.exit(3)
    } catch {
      process.exit(1)
    }
  },

  'check-vite-config': () => {
    const message = cloudflareDrift(readFileSync(args[0], 'utf8'))
    if (message) fail(`verify-manager: ${message}`, 1)
  },
})

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const [cmd, ...args] = process.argv.slice(2)
  const table = commands(args)
  if (!table[cmd]) fail(`util.mjs: unknown subcommand ${cmd}`)
  await table[cmd]()
}
