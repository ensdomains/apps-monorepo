import { execFile } from 'node:child_process'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import {
  checkBindings,
  localDocker,
  runningService,
} from '../../e2e/infra/runtime/docker.ts'
import { engine, nativeAnvil, type Run } from '../../e2e/infra/runtime/fork.ts'
import { message, read, root, timestamp, usage, write } from './session.ts'

const extensions: Record<string, string> = {
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'text/html': 'html',
  'application/json': 'json',
  'text/plain': 'txt',
  'text/css': 'css',
  'text/javascript': 'js',
  'application/javascript': 'js',
}

function metadata(ext: string, body: Buffer) {
  if (
    ext === 'png' &&
    body.length >= 24 &&
    body.toString('ascii', 1, 4) === 'PNG'
  )
    return [`image: ${body.readUInt32BE(16)} x ${body.readUInt32BE(20)}`]
  if (ext !== 'html') return []
  const html = body.toString()
  const title = html.match(/<title>(.*?)<\/title>/is)?.[1]
  const tags = [
    ...html.matchAll(/<meta\s+property="([^"]+)"\s+content="([^"]*)"/gi),
  ]
  return [
    `title: ${title || 'none'}`,
    ...['og:title', 'og:image', 'og:image:alt', 'og:description'].map(
      (key) => `${key}: ${tags.find((tag) => tag[1] === key)?.[2] || 'none'}`,
    ),
  ]
}

export async function probe(
  evidence: string,
  session: { readonly url: string; readonly id: string; readonly mode: string },
  args: readonly string[],
  signal: AbortSignal,
) {
  const [path, ...flags] = args
  if (!path?.startsWith('/')) usage('probe needs a path starting with /')
  const { values } = parseArgs({
    args: flags,
    options: {
      label: { type: 'string' },
      accept: { type: 'string', default: 'any' },
      'expect-status': { type: 'string' },
      'expect-type': { type: 'string' },
    },
  })
  if (values.accept !== 'html' && values.accept !== 'any')
    usage('--accept must be html or any')
  const accept =
    values.accept === 'html'
      ? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      : '*/*'
  const label =
    (values.label || path)
      .replace(/[^a-z0-9.]+/gi, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'root'
  const probes = join(evidence, 'probes')
  mkdirSync(probes, { recursive: true })
  const dir = mkdtempSync(join(probes, `${timestamp()}-${label}-`))
  const url = session.url + path
  write(
    join(dir, 'request.txt'),
    `GET ${url}\nAccept: ${accept}\ntime: ${new Date().toISOString()}\nrun: ${session.id} (${session.mode})\n`,
  )
  const start = performance.now()
  const response = await fetch(url, {
    headers: { accept },
    redirect: 'manual',
    signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
  })
  const { headers, status } = response
  const type = headers.get('content-type') ?? ''
  const [mimeType = ''] = type.split(';')
  const ext = extensions[mimeType] ?? 'bin'
  write(join(dir, 'status.txt'), `${status}\n`)
  write(
    join(dir, 'response-headers.txt'),
    [
      `HTTP ${status} ${response.statusText}`,
      ...Array.from(headers, ([k, v]) => `${k}: ${v}`),
      '',
    ].join('\n'),
  )
  const raw = join(dir, 'body.raw')
  writeFileSync(raw, '')
  if (response.body)
    for await (const chunk of response.body) appendFileSync(raw, chunk)
  const body = readFileSync(raw)
  renameSync(raw, join(dir, `body.${ext}`))
  const summary = [
    `path: ${path}`,
    `status: ${status}`,
    `type: ${type || 'none'}`,
    `bytes: ${body.length}`,
    `time: ${((performance.now() - start) / 1000).toFixed(3)}s`,
    `cache-control: ${headers.get('cache-control') || 'none'}`,
    ...metadata(ext, body),
  ]
  const expected = values['expect-status']
  const mime = values['expect-type']
  const failed = []
  if (expected && String(status) !== expected)
    failed.push(`EXPECTATION FAILED: status ${status}, expected ${expected}`)
  if (mime && !type.startsWith(mime))
    failed.push(`EXPECTATION FAILED: type ${type || 'none'}, expected ${mime}`)
  if (failed.length) process.exitCode = 1
  const report = [...summary, ...failed, `evidence: ${dir}`].join('\n')
  write(join(dir, 'summary.txt'), `${report}\n`)
  console.log(report)
}

function redact(text: string, urls: readonly string[]) {
  const secrets = urls
    .flatMap((url) => [url, url.split('/').pop() ?? ''])
    .filter((value) => value.length >= 8)
  for (const secret of new Set(secrets.sort((a, b) => b.length - a.length))) {
    const pattern = Array.from(secret, (c) =>
      c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    ).join('\\r?\\n?')
    text = text.replace(new RegExp(pattern, 'gi'), '<upstream address>')
  }
  return text.replace(
    /(https?:\/\/[^/?#\s"'<>]+)[/?#][^\s"'<>]*[\w-]{20,}[^\s"'<>]*/gi,
    '$1/<cut>',
  )
}

// Closing docker exec's stdin cancels the command inside the container too.
const CAST_WITH_WATCHDOG = `
  exec 3<&0
  cast "$@" </dev/null 3<&- &
  pid=$!
  (read -r line <&3 || kill "$pid" 2>/dev/null) &
  watcher=$!
  wait "$pid"
  status=$?
  kill "$watcher" 2>/dev/null
  exit "$status"
`

async function cast(
  dir: string,
  run: Run,
  args: readonly string[],
  signal: AbortSignal,
) {
  if (run.isNative)
    await nativeAnvil('status', join(dir, 'chain.json'), run, '', signal)
  const command = run.isNative ? 'cast' : 'docker'
  const argv = run.isNative
    ? args
    : [
        'exec',
        '-i',
        '-e',
        'ETH_RPC_URL=http://127.0.0.1:8545',
        runningService(run, 'anvil'),
        'sh',
        '-c',
        CAST_WITH_WATCHDOG,
        'cast',
        ...args,
      ]
  const env = run.isNative
    ? { ...process.env, ETH_RPC_URL: `http://127.0.0.1:${run.anvilPort}` }
    : localDocker()
  return new Promise<{ readonly code: number; readonly output: string }>(
    (resolve) => {
      execFile(
        command,
        argv,
        { env, signal, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 },
        (error, stdout, stderr) => {
          const code = error?.code ?? (error ? 1 : 0)
          const output = stdout + stderr
          if (signal.aborted) {
            resolve({
              code: 1,
              output: `${output}${output && !output.endsWith('\n') ? '\n' : ''}Cast interrupted`,
            })
            return
          }
          resolve({
            code: typeof code === 'number' ? code : 1,
            output: output || (error ? 'Cast failed or timed out' : ''),
          })
        },
      )
    },
  )
}

async function api(url: string, signal: AbortSignal) {
  let status = '000'
  const chunks: Buffer[] = []
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    })
    status = String(response.status)
    if (response.body)
      for await (const chunk of response.body) chunks.push(Buffer.from(chunk))
    return {
      code: response.status === 200 ? 0 : 1,
      output: `${Buffer.concat(chunks)}\nHTTP ${status}\n`,
    }
  } catch (error) {
    const reason = message(error).replace(/\nHTTP \d{3}\s*$/, '')
    return {
      code: 1,
      output: `${Buffer.concat(chunks)}${reason}\nHTTP ${status}\nexit 1\n`,
    }
  }
}

export async function chainCommand(
  dir: string,
  run: Run,
  action: 'cast' | 'api',
  args: readonly string[],
  signal: AbortSignal,
) {
  if (
    action === 'api' &&
    (args.length !== 1 || !/^\/[A-Za-z0-9._~/?&=%:+-]*$/.test(args[0] ?? ''))
  )
    usage('api needs a path such as /v1/names/example.eth')
  if (engine() !== run.engineId) usage('Docker engine changed.')
  const folder = join(dir, 'evidence/chain')
  mkdirSync(folder, { recursive: true })
  const file = join(folder, `${timestamp()}-${action}-${process.pid}.txt`)
  const url = `http://127.0.0.1:${run.apiPort}${args[0]}`
  let text = action === 'api' ? `GET ${url}\n` : `$ cast ${args.join(' ')}\n`
  try {
    if (action === 'api')
      checkBindings([
        {
          id: runningService(run, 'bigname-api'),
          port: 3000,
          host: run.apiPort,
        },
      ])
    const { code, output } =
      action === 'api'
        ? await api(url, signal)
        : await cast(dir, run, args, signal)
    text += output
    if (action === 'cast')
      text += `${output.endsWith('\n') ? '' : '\n'}exit ${code}\n`
    process.exitCode = code
  } catch (error) {
    text += `${message(error)}\nexit 1\n`
    process.exitCode = 1
  }
  const compose = read(join(root, 'e2e/infra/docker-compose.yml'))
  const saved = redact(text, [
    process.env.SEPOLIA_FORK_URL ?? '',
    process.env.BIGNAME_UPSTREAM_RPC_URL ?? '',
    ...Array.from(
      compose.matchAll(/SEPOLIA_FORK_URL:-([^}]+)/g),
      (match) => match[1] ?? '',
    ),
  ])
  write(file, saved)
  process.stdout.write(`${saved}STACK_EVIDENCE=${file}\n`)
}
