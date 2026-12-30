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

function fixture(context, response = 'exit 90') {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'verify-explorer-')))
  context.after(() => rmSync(home, { recursive: true, force: true }))
  const id = '20260101T000000Z-stack-26605-10000'
  const run = join(home, 'runs', id)
  mkdirSync(run, { recursive: true })
  const bin = (name, body) =>
    writeFileSync(join(home, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 })
  bin(
    'docker',
    `case "$1" in
    context) echo unix:///fixture ;;
    info|container) echo fixture ;;
    port) echo 127.0.0.1:26607 ;;
    exec) ${response} ;;
    *) exit 90 ;;
  esac`,
  )
  for (const port of [26605, 26606, 26607]) {
    const slot = join(home, 'slots', String(port))
    mkdirSync(slot, { recursive: true })
    writeFileSync(join(slot, 'claim'), run)
  }
  const setup = join(home, 'fetch.mjs')
  writeFileSync(setup, '')
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({
      id,
      status: 'running',
      mode: 'stack',
      pid: process.pid,
      checkout: join(import.meta.dirname, '../../../..'),
      launcherPid: 10000,
      url: 'http://localhost:26605',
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
      PATH: `${home}:${process.env.PATH}`,
      HOME: home,
      VERIFY_EXPLORER_HOME: home,
      SEPOLIA_FORK_URL: 'https://example.test/secretFixtureToken',
    },
  }
  const verify = (...args) =>
    spawnSync(
      process.execPath,
      ['--import', setup, '../../../verify/cli.ts', ...args],
      options,
    )
  return { id, run, verify, bin, setup, options }
}

it('keeps upstream arguments out of pnpm output and saved Cast evidence', (context) => {
  const { id, options } = fixture(context, 'echo ok')
  const result = spawnSync(
    'pnpm',
    ['--silent', 'verify', 'cast', id, 'keccak', options.env.SEPOLIA_FORK_URL],
    { ...options, cwd: join(import.meta.dirname, '../../../..') },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(result.stdout + result.stderr, /secretFixtureToken/)
  assert.match(result.stdout, /keccak <upstream address>/)
})

it('refuses inspection after losing a port claim', (context) => {
  const { id, run, verify } = fixture(context)
  writeFileSync(join(run, '../../slots/26605/claim'), 'another session')
  for (const action of ['probe', 'cast', 'api']) {
    const result = verify(action, id, '/')
    assert.equal(result.status, 2)
    assert.match(result.stderr, /lost its ports/)
  }
})

for (const [action, override, reason] of [
  ['cast', 'info) echo changed', /engine changed/],
  ['cast', 'container) true', /Expected one private anvil/],
  ['cast', 'container) echo one two', /Expected one private anvil/],
  ['api', 'port) echo 127.0.0.1:26608', /ports changed/],
]) {
  it(`refuses ${action} with ${override}`, (context) => {
    const { id, bin, verify } = fixture(context)
    bin(
      'docker',
      `case "$1" in ${override} ;; context) echo unix:///fixture ;; *) echo fixture ;; esac`,
    )
    const result = verify(action, id, '/status')
    assert.notEqual(result.status, 0)
    assert.match(result.stdout + result.stderr, reason)
  })
}

for (const status of ['running', 'starting']) {
  it(`keeps the claims when a ${status} fork loses its manifest`, (context) => {
    const { run, verify } = fixture(context)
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
  const { run, verify, id } = fixture(context)
  const path = join(run, 'chain.json')
  const chain = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ ...chain, apiPort: 26608 }))
  const result = verify('api', id, '/status')
  assert.equal(result.status, 2, result.stderr)
  assert.match(result.stderr, /manifest does not match/)
})

it('rejects a missing run before cleanup starts', (context) => {
  const { verify } = fixture(context)
  const result = verify('stop', '20260101T000000Z-dev-26606-10001')
  assert.equal(result.status, 2, result.stderr)
  assert.match(result.stderr, /no run.json/)
})

it('refuses health checks and cleanup after another session claims the port', (context) => {
  const { verify, run } = fixture(context)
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
  const { verify, run, id, setup } = fixture(
    context,
    command === 'cast' ? response : undefined,
  )
  if (command === 'api')
    writeFileSync(setup, `globalThis.fetch = async () => { ${response} }`)
  const result = verify(command, id, command === 'cast' ? 'call' : '/status')
  assert.equal(result.status, expectedExit, result.stderr)
  const directory = join(run, 'evidence', 'chain')
  const file = join(directory, readdirSync(directory)[0])
  const saved = readFileSync(file, 'utf8')
  assert.equal(result.stdout, `${saved}STACK_EVIDENCE=${file}\n`)
  return saved
}

it('routes native Cast to this run only after checking ownership', (context) => {
  const { id, run, verify, bin } = fixture(context)
  const path = join(run, 'chain.json')
  writeFileSync(
    path,
    JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), native: true }),
  )
  mkdirSync(join(run, 'native-foundry'))
  writeFileSync(join(run, 'native-foundry/pid'), '1234\n')
  bin('ps', 'echo "anvil --fork-url local --port 26606 --cache-path $HOME"')
  bin('lsof', 'exit 0')
  bin(
    'cast',
    'if [ "$1" = chain-id ]; then echo 11155111; else echo "$ETH_RPC_URL $*"; fi',
  )
  const result = verify('cast', id, 'block-number')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /http:\/\/127\.0\.0\.1:26606 block-number/)
  bin('ps', 'echo unrelated')
  const refused = verify('cast', id, 'block-number')
  assert.equal(refused.status, 1)
  assert.doesNotMatch(refused.stdout, /http:\/\/127/)
})

it('keeps a successful cast value on its own line even without a trailing newline', (context) => {
  const saved = stackEvidence(context, 'cast', 'printf 123', 0)
  assert.deepEqual(saved.split('\n').slice(1), ['123', 'exit 0', ''])
})

for (const [status, expectedExit] of [
  [200, 0],
  [503, 1],
]) {
  it(`returns ${expectedExit} when the API returns HTTP ${status}`, (context) => {
    const saved = stackEvidence(
      context,
      'api',
      `return new Response('body',{status:${status}})`,
      expectedExit,
    )
    assert.ok(saved.endsWith(`\nbody\nHTTP ${status}\n`))
  })
}

it('keeps the Cast exit code and redacts split upstream tokens on failure', (context) => {
  const saved = stackEvidence(
    context,
    'cast',
    `printf 'call failed SECRETFix\\ntureToken https://test/path/abcdefghijklmnopqrst' >&2; exit 17`,
    17,
  )
  assert.match(
    saved,
    /call failed <upstream address> https:\/\/test\/<cut>\nexit 17\n/,
  )
})

for (const [label, response, output, status] of [
  ['no status', `throw Error('connection failed')`, 'connection failed', '000'],
  [
    'an existing status',
    `throw Error('connection failed\\nHTTP 000\\n')`,
    'connection failed',
    '000',
  ],
  [
    'a partial response',
    `return {status:200,body:(async function*(){yield Buffer.from('partial');throw Error('interrupted')})()}`,
    'partial',
    '200',
  ],
]) {
  it(`keeps failure evidence when the API has ${label}`, (context) => {
    const saved = stackEvidence(context, 'api', response, 1)
    assert.ok(saved.includes(output))
    assert.ok(saved.endsWith('\nexit 1\n'))
    assert.deepEqual(saved.match(/^HTTP \d{3}$/gm), [`HTTP ${status}`])
  })
}

function probeFixture(context) {
  const { verify, id, bin, setup, run } = fixture(context)
  bin(
    'ps',
    `case "$1" in -A) echo ${process.pid} ${process.pid} ;; *) echo "vite --config ${import.meta.dirname}/vite.verify.config.mjs --port 26605" ;; esac`,
  )
  bin(
    'lsof',
    `case "$*" in *-Fpcn*) echo n127.0.0.1:26605 ;; *) echo ${process.pid} ;; esac`,
  )
  return { verify, id, setup, run }
}

it('keeps the partial body when a probe is interrupted', (context) => {
  const { verify, id, setup, run } = probeFixture(context)
  writeFileSync(
    setup,
    `globalThis.fetch=async()=>({status:200,headers:new Headers(),body:(async function*(){yield Buffer.from('partial');throw Error('interrupted')})()})`,
  )
  const result = verify('probe', id, '/')
  assert.equal(result.status, 2)
  const dir = join(run, 'evidence/probes')
  assert.equal(
    readFileSync(join(dir, readdirSync(dir)[0], 'body.raw'), 'utf8'),
    'partial',
  )
})

it('reads PNG dimensions from the probe body', (context) => {
  const { verify, id, setup } = probeFixture(context)
  writeFileSync(
    setup,
    `globalThis.fetch=async()=>new Response(Buffer.from('89504e470d0a1a0a0000000d4948445200000960000004ec','hex'),{headers:{'content-type':'image/png'}})`,
  )
  const result = verify('probe', id, '/og/default.png')
  assert.match(result.stdout, /image: 2400 x 1260/)
})

it('reports the Open Graph title separately from the document title', (context) => {
  const { verify, id, setup } = probeFixture(context)
  writeFileSync(
    setup,
    `globalThis.fetch = async () => new Response('<title>Browser</title><meta property="og:title" content="Shared">',{headers:{'content-type':'text/html'}})`,
  )
  const result = verify('probe', id, '/')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /^title: Browser$/m)
  assert.match(result.stdout, /^og:title: Shared$/m)
  const mismatch = verify(
    'probe',
    id,
    '/',
    '--expect-type',
    'image/png',
    '--expect-status',
    '404',
  )
  assert.equal(mismatch.status, 1)
  assert.equal(mismatch.stdout.match(/EXPECTATION FAILED/g)?.length, 2)
})
