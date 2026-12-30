import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'

function fixture(context, commands) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'verify-explorer-')))
  context.after(() => rmSync(home, { recursive: true, force: true }))
  const id = '20260101T000000Z-stack-26605-10000'
  const run = join(home, 'runs', id)
  const startup = join(home, 'startup.sh')
  mkdirSync(run, { recursive: true })
  writeFileSync(startup, commands)
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({
      id,
      status: 'running',
      mode: 'stack',
      pid: process.pid,
      port: 26605,
      claims: [26605, 26606, 26607],
    }),
  )
  writeFileSync(
    join(run, 'chain.json'),
    JSON.stringify({
      id,
      project: `verify-explorer-${id.toLowerCase()}`,
      engineId: 'fixture',
      status: 'ready',
      chainId: 11155111,
      anvilPort: 26606,
      apiPort: 26607,
    }),
  )
  const options = {
    cwd: import.meta.dirname,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: home,
      VERIFY_EXPLORER_HOME: home,
      BASH_ENV: startup,
    },
  }
  const invoke = (...args) => spawnSync('bash', args, options)
  const verify = (...args) =>
    spawnSync(process.execPath, ['../../../verify/cli.ts', ...args], options)
  return { run, invoke, verify }
}

for (const status of ['running', 'starting']) {
  it(`keeps the claims when a ${status} fork loses its manifest`, (context) => {
    const { run, verify } = fixture(context, '')
    const file = join(run, 'run.json')
    const session = JSON.parse(readFileSync(file, 'utf8'))
    const path = join(run, 'chain.json')
    const stack = JSON.parse(readFileSync(path, 'utf8'))
    rmSync(path)
    writeFileSync(
      file,
      JSON.stringify({
        ...session,
        status,
        stack: status === 'starting' ? stack : undefined,
        checkout: join(import.meta.dirname, '../../../..'),
        launcherPid: 10000,
        noApp: true,
        pid: undefined,
      }),
    )
    for (const port of session.claims) {
      const slot = join(run, '../../slots', String(port))
      mkdirSync(slot, { recursive: true })
      writeFileSync(join(slot, 'claim'), run)
    }
    const stop = verify('stop', session.id)
    assert.equal(stop.status, 1, stop.stderr)
    assert.match(stop.stderr, /Missing chain.json/)
    assert.equal(existsSync(path), false)
    assert.equal(
      readFileSync(join(run, '../../slots/26605/claim'), 'utf8'),
      run,
    )
  })
}

it('rejects a fork manifest pointing outside the claimed ports', (context) => {
  const { run, invoke } = fixture(context, '')
  const path = join(run, 'chain.json')
  const chain = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ ...chain, apiPort: 26608 }))
  const result = invoke('stack.sh', run, 'api', '/status')
  assert.equal(result.status, 2, result.stderr)
  assert.match(result.stderr, /chain.json does not match/)
})

it('rejects a missing run before cleanup starts', (context) => {
  const { verify } = fixture(context, '')
  const result = verify('stop', '20260101T000000Z-dev-26606-10001')
  assert.equal(result.status, 2, result.stderr)
  assert.match(result.stderr, /no run.json/)
})

it('refuses health checks and cleanup after another session claims the port', (context) => {
  const { verify, run } = fixture(context, '')
  const file = join(run, 'run.json')
  const session = JSON.parse(readFileSync(file, 'utf8'))
  const slot = join(run, '../../slots/26605')
  mkdirSync(slot, { recursive: true })
  const claim = join(slot, 'claim')
  writeFileSync(claim, 'another session')
  writeFileSync(
    file,
    JSON.stringify({
      ...session,
      checkout: join(import.meta.dirname, '../../../..'),
      launcherPid: 10000,
      claims: [26605, 26606, 26607],
      noApp: true,
    }),
  )
  const doctor = verify('doctor', session.id, '--quick')
  assert.equal(doctor.status, 1, doctor.stderr)
  assert.match(doctor.stderr, /lost its ports/)
  const stop = verify('stop', session.id)
  assert.equal(stop.status, 1, stop.stderr)
  assert.match(stop.stderr, /lost port ownership/)
  assert.equal(readFileSync(claim, 'utf8'), 'another session')
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).status, 'running')
})

function stackEvidence(context, command, response, expectedExit) {
  const { invoke, run } = fixture(
    context,
    `
    respond() { ${response}; }
    docker() { case "$1" in info|ps) echo fixture ;; exec) respond ;; *) return 90 ;; esac; }
    curl() { respond; }
  `,
  )
  const result = invoke(
    'stack.sh',
    run,
    command,
    command === 'cast' ? 'call' : '/status',
  )
  assert.equal(result.status, expectedExit, result.stderr)
  const directory = join(run, 'evidence', 'chain')
  const file = join(directory, readdirSync(directory)[0])
  const saved = readFileSync(file, 'utf8')
  assert.equal(result.stdout, `${saved}STACK_EVIDENCE=${file}\n`)
  return saved
}

it('routes native Cast to this run only after checking ownership', (context) => {
  const { invoke } = fixture(context, '')
  const result = invoke(
    '-c',
    `
    source ./lib.sh
    source ./stack-lib.sh
    VE_NATIVE=1 VE_ANVIL_PORT=26608
    cast() { echo "$ETH_RPC_URL $*"; }
    ve_native() { [[ $1 == status ]]; }
    ve_cast block-number
    ve_native() { return 1; }
    ve_cast chain-id
  `,
  )
  assert.equal(result.status, 1, result.stderr)
  assert.equal(
    result.stdout,
    'http://127.0.0.1:26608 block-number\n',
    result.stderr,
  )
})

it('keeps a successful cast value on its own line even without a trailing newline', (context) => {
  const saved = stackEvidence(context, 'cast', 'printf 123', 0)
  assert.deepEqual(saved.split('\n').slice(1), ['123', 'exit 0', ''])
})

for (const [status, expectedExit] of [
  [200, 0],
  [503, 1],
]) {
  it(`returns ${expectedExit} when curl succeeds with HTTP ${status}`, (context) => {
    const saved = stackEvidence(
      context,
      'api',
      `printf 'body\\nHTTP ${status}\\n'`,
      expectedExit,
    )
    assert.ok(saved.endsWith(`\nbody\nHTTP ${status}\n`))
  })
}

for (const [label, command, output, code, status] of [
  ['cast fails', 'cast', 'call failed', 17],
  ['curl has no status', 'api', 'connection failed', 7, '000'],
  [
    'curl already reports 000',
    'api',
    'connection failed\nHTTP 000\n',
    7,
    '000',
  ],
  ['curl has a partial response', 'api', 'partial\nHTTP 200\n', 18, '200'],
]) {
  it(`keeps failure evidence when ${label}`, (context) => {
    const saved = stackEvidence(
      context,
      command,
      `printf '%s' '${output}' >&2; return ${code}`,
      code,
    )
    assert.ok(saved.includes(output.trim()))
    assert.ok(saved.includes(`\nexit ${code}\n`))
    if (status)
      assert.deepEqual(saved.match(/^HTTP \d{3}$/gm), [`HTTP ${status}`])
  })
}

it('reports the Open Graph title separately from the document title', (context) => {
  const { invoke, run } = fixture(
    context,
    `
    lsof() { echo ${process.pid}; }
    curl() {
      while (($#)); do
        case "$1" in
          -D) echo 'Content-Type: text/html' > "$2" ;;
          -o) echo '<title>Browser</title><meta property="og:title" content="Shared">' > "$2" ;;
        esac
        shift
      done
      printf '200\\ttext/html\\t66\\t0.1'
    }
  `,
  )
  const result = invoke('probe.sh', run, '/')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /^title: Browser$/m)
  assert.match(result.stdout, /^og:title: Shared$/m)
})
