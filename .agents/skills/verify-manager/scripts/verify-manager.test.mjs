import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { it } from 'node:test'

function fixture(context) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'manager-cli-')))
  context.after(() => rmSync(root, { recursive: true }))
  const scripts = join(root, '.agents/skills/verify-manager/scripts')
  const app = join(root, 'apps/manager')
  const state = join(root, 'state')
  const instance = join(state, 'instances/m3-test')
  const slot = join(state, 'slots/3')
  const signals = join(root, 'signals')
  const command = (name, body) =>
    writeFileSync(join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  mkdirSync(scripts, { recursive: true })
  command(
    '.agents/skills/verify-manager/scripts/chain.ts',
    `
    if [ "$1" = down ] && [ -n "$FAIL_CHAIN_DOWN" ]; then exit 1; fi
    touch "$2/chain.json"`,
  )
  mkdirSync(join(app, 'node_modules/vite/bin'), { recursive: true })
  const verify = join(root, '.agents/verify')
  mkdirSync(verify, { recursive: true })
  for (const name of ['session.ts', 'manager.ts'])
    copyFileSync(
      join(import.meta.dirname, '../../../verify', name),
      join(verify, name),
    )
  for (const name of ['verify-manager', 'config.ts'])
    copyFileSync(join(import.meta.dirname, name), join(scripts, name))
  writeFileSync(
    join(app, 'vite.config.ts'),
    "cloudflare({viteEnvironment:{name:'ssr'}})",
  )
  writeFileSync(join(app, 'node_modules/vite/bin/vite.js'), '')
  writeFileSync(join(root, 'journey.mjs'), '')
  // Simulate process and filesystem failures without sending real signals.
  writeFileSync(
    join(root, 'fixture.mjs'),
    `
    import fs from 'node:fs'
    import child from 'node:child_process'
    import {syncBuiltinESMExports} from 'node:module'
    const rename=fs.renameSync
    fs.renameSync=(src,dest)=>{
      if(process.env.FAIL_METADATA && dest.endsWith('meta.json') && fs.readFileSync(src,'utf8').includes('99999997'))throw Error('metadata unavailable')
      if(process.env.FAIL_HANDOFF && dest.endsWith('/owner') && fs.readFileSync(src,'utf8').startsWith('pid=99999997'))throw Error('handoff failed')
      return rename(src,dest)
    }
    process.kill=(pid,signal)=>{
      if(pid===-99999997){fs.appendFileSync('signals','99999997 '+signal.slice(3)+'\\n');return true}
      throw Error('dead')
    }
    globalThis.fetch=async()=>new Response('placeholder=".eth"')
    const spawn=child.spawn
    child.spawn=(bin,args,options)=>{
      if(!options.detached)return spawn(bin,args,options)
      if(process.env.CHANGE_OWNER)fs.writeFileSync('state/slots/3/owner','instance=another')
      return {pid:99999997,unref(){}}
    }
    syncBuiltinESMExports()
  `,
  )
  command(
    'lsof',
    'if [ "$2" = -a ]; then printf "p99999997\\ncvite\\nn127.0.0.1:26565\\n"; else exit 1; fi',
  )
  command('git', 'echo test-head')
  command(
    'ps',
    `if [ -e signals ]; then exit 0; fi
    if [ "$1" = -A ]; then echo "\${MEMBER:-99999997} 99999997"; else echo "$COMMAND"; fi`,
  )
  const run = (args, environment = {}) =>
    spawnSync(join(scripts, 'verify-manager'), args, {
      cwd: root,
      env: {
        PATH: `${root}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
        VERIFY_MANAGER_STATE_ROOT: state,
        NODE_OPTIONS: '--import=' + join(root, 'fixture.mjs'),
        ...environment,
      },
      encoding: 'utf8',
      timeout: 4000,
    })
  const record = () => {
    mkdirSync(instance, { recursive: true })
    const meta = {
      id: 'm3-test',
      worktree: root,
      pgid: 99999997,
      slot: 3,
      port: 26565,
      head: 'test-head',
    }
    writeFileSync(join(instance, 'meta.json'), JSON.stringify(meta))
  }
  const vite = `vite --config ${scripts}/vite.verify.config.mjs --port 26565`
  return { command, record, root, run, slot, signals, vite }
}

for (const [temporary, override, expected] of [
  [undefined, undefined, '.local/state/verify-manager'],
  ['', '', '.local/state/verify-manager'],
  ['temporary/', undefined, 'temporary/verify-manager'],
  ['temporary/', 'explicit', 'explicit'],
]) {
  it(`resolves state with TMPDIR=${temporary} and override=${override}`, (context) => {
    const { root, run } = fixture(context)
    const result = run(['help'], {
      HOME: root,
      TMPDIR: temporary && `${root}/${temporary}`,
      VERIFY_MANAGER_STATE_ROOT: override && join(root, override),
    })
    assert.equal(result.status, 0)
    assert.ok(result.stdout.includes(`State root: ${join(root, expected)}.`))
  })
}

it('requires a home only when neither state location is set', (context) => {
  const { run } = fixture(context)
  const result = run(['help'], { VERIFY_MANAGER_STATE_ROOT: undefined })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /HOME/)
})

it('passes the home fallback to the private fork', (context) => {
  const { root, run, vite, command } = fixture(context)
  const environment = {
    HOME: root,
    VERIFY_MANAGER_STATE_ROOT: undefined,
    COMMAND: vite,
  }
  const state = join(root, '.local/state/verify-manager')
  assert.ok(run(['help'], environment).stdout.includes(`State root: ${state}.`))
  assert.equal(existsSync(state), false)
  command(
    '.agents/skills/verify-manager/scripts/chain.ts',
    `
    [ "$VERIFY_MANAGER_STATE_ROOT" = "$HOME/.local/state/verify-manager" ] || exit 1
    touch "$2/chain.json"`,
  )
  const result = run(['launch', '--slot', '3', '--stack'], environment)
  assert.match(result.stderr, /vite exited before the app answered/)
  assert.equal(existsSync(join(state, 'slots/3')), false)
  assert.equal(statSync(state).mode & 0o777, 0o700)
})

for (const action of ['launch', 'stop']) {
  it(`checks the Vite leader before cleanup during ${action}`, (context) => {
    const { run, record, signals, vite, slot } = fixture(context)
    if (action === 'stop') record()
    const args =
      action === 'launch'
        ? ['launch', '--slot', '3']
        : ['stop', '--instance', 'm3-test']
    const result = run(args, { COMMAND: vite.replace('26565', '26570') })
    assert.match(result.stderr, /refusing to signal/)
    assert.equal(existsSync(signals), false)
    if (action === 'launch') {
      assert.match(result.stderr, /stop --instance/)
      assert.equal(existsSync(join(slot, 'owner')), true)
    }
  })
}

for (const member of ['/another/folder/worker', '']) {
  it(`checks each remaining command after the leader exits (${member})`, (context) => {
    const { run, signals } = fixture(context)
    const result = run(['launch', '--slot', '3'], {
      MEMBER: '99999996',
      COMMAND: member,
    })
    assert.match(result.stderr, /refusing to signal/)
    assert.equal(existsSync(signals), false)
  })
}

it('releases the slot after stopping its own failed launch', (context) => {
  const { run, signals, vite, slot } = fixture(context)
  const result = run(['launch', '--slot', '3'], { COMMAND: vite })
  assert.equal(result.status, 1)
  assert.equal(readFileSync(signals, 'utf8'), '99999997 TERM\n')
  assert.equal(existsSync(slot), false)
})

it('stops escalation if a remaining member cannot be identified', (context) => {
  const { command, run, signals, vite } = fixture(context)
  command('sleep', 'exit 0')
  command(
    'ps',
    `if [ "$1" = -A ]; then echo '99999997 99999997'
    elif [ -e signals ]; then exit 1
    else echo "$COMMAND"; fi`,
  )
  const result = run(['launch', '--slot', '3'], { COMMAND: vite })
  assert.match(result.stderr, /refusing SIGKILL/)
  assert.equal(readFileSync(signals, 'utf8'), '99999997 TERM\n')
})

for (const changed of [true, false]) {
  it(`checks the launch owner before final metadata is saved (owner changed: ${changed})`, (context) => {
    const { run, signals, vite, slot } = fixture(context)
    const result = run(['launch', '--stack', '--slot', '3'], {
      COMMAND: vite,
      FAIL_METADATA: 'yes',
      CHANGE_OWNER: changed ? 'yes' : '',
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /could not write meta/)
    assert.equal(existsSync(signals), changed === false)
    assert.equal(existsSync(slot), changed)
  })
}

for (const failure of ['FAIL_METADATA', 'FAIL_HANDOFF']) {
  it(`retries fork cleanup after ${failure}`, (context) => {
    const { command, run, slot, vite } = fixture(context)
    const result = run(['launch', '--stack', '--slot', '3'], {
      COMMAND: vite,
      [failure]: 'yes',
      FAIL_CHAIN_DOWN: 'yes',
    })
    const instance = result.stderr.match(/stop --instance (m3-\S+)/)?.[1]
    assert.match(instance, /^m3-/)
    assert.equal(run(['stop', '--instance', instance]).status, 0)
    assert.equal(existsSync(slot), false)
  })
}

it('requires Node 24', (context) => {
  const { run, command } = fixture(context)
  command(
    'node',
    `if [ "$1" = --version ]; then echo v22.14.0; else exec "${process.execPath}" "$@"; fi`,
  )
  const result = run(['list'])
  assert.equal(result.status, 2)
  assert.match(result.stderr, /Node 24/)
})

it('reports a missing instance as a usage error', (context) => {
  const { run } = fixture(context)
  assert.equal(run(['doctor']).status, 2)
})

for (const args of [
  ['launch', '--slot', '3'],
  ['drive', 'journey.mjs', '--instance', 'm3-test'],
]) {
  it(`requires a readable Git HEAD for ${args[0]}`, (context) => {
    const { run, command, record, slot } = fixture(context)
    if (args[0] === 'drive') record()
    command('git', 'exit 128')
    const result = run(args)
    assert.match(result.stderr, /Git HEAD/)
    assert.equal(existsSync(slot), false)
  })
}

for (const [owner, command, message] of [
  ['another', 'vite', 'lost its slot'],
  ['m3-test', 'workerd', 'not running on the slot'],
]) {
  it(`refuses a drive with "${message}"`, (context) => {
    const { record, run, slot, vite } = fixture(context)
    record()
    mkdirSync(slot, { recursive: true })
    writeFileSync(join(slot, 'owner'), `pid=99999997\ninstance=${owner}\n`)
    const result = run(['drive', 'journey.mjs', '--instance', 'm3-test'], {
      COMMAND: command === 'vite' ? vite : command,
    })
    assert.equal(result.status, 2)
    assert.ok(result.stderr.includes(message), result.stderr)
  })
}

it('refuses to stop or drive an instance of another worktree', (context) => {
  const { record, root, run, signals } = fixture(context)
  record()
  const meta = join(root, 'state/instances/m3-test/meta.json')
  writeFileSync(
    meta,
    readFileSync(meta, 'utf8').replace(
      JSON.stringify(root),
      '"/another-worktree"',
    ),
  )
  for (const args of [['stop'], ['drive', 'journey.mjs']]) {
    const result = run([...args, '--instance', 'm3-test'])
    assert.equal(result.status, 2)
    assert.match(result.stderr, /belongs to \/another-worktree/)
  }
  assert.equal(existsSync(signals), false)
})

it("accepts Node's process name on Linux and reports the network that Vite uses", (context) => {
  const { command, record, root, run } = fixture(context)
  record()
  writeFileSync(join(root, 'apps/manager/.env'), 'VITE_ENS_NETWORK=sepolia\n')
  writeFileSync(
    join(root, 'apps/manager/.env.local'),
    'VITE_ENS_NETWORK=mainnet\n',
  )
  // 50000 lies in the ephemeral range of macOS and of Linux.
  command(
    'lsof',
    'if [ "$2" = -a ]; then printf "p99999997\\ncMainThread\\nn127.0.0.1:50000\\n"; else exit 1; fi',
  )
  const { stdout } = run(['doctor'])
  assert.match(stdout, /PASS listener 127\.0\.0\.1:50000/)
  assert.match(stdout, /network mainnet/)
})

for (const subcommand of ['rev-parse', 'status']) {
  it(`reports a failed git ${subcommand} during doctor`, (context) => {
    const { run, command, record, vite } = fixture(context)
    record()
    command(
      'git',
      `if [ "$4" = "${subcommand}" ]; then exit 128; fi
    if [ "$4" = rev-parse ]; then echo test-head; fi`,
    )
    const result = run(['doctor'], { COMMAND: vite })
    assert.equal(result.status, 1)
    assert.match(result.stdout, /FAIL .*Git/)
    assert.doesNotMatch(result.stdout, /0 changed/)
  })
}
