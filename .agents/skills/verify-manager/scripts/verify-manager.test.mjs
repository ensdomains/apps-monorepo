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

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'manager-cli-')))
  onTestFinished(() => rmSync(root, { recursive: true }))
  const scripts = join(root, '.agents/skills/verify-manager/scripts')
  const app = join(root, 'apps/manager')
  const state = join(root, 'state')
  const instance = join(state, 'instances/m3-test')
  const slot = join(state, 'slots/3')
  const signals = join(root, 'signals')
  const command = (name, body) =>
    writeFileSync(join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  mkdirSync(scripts, { recursive: true })
  mkdirSync(join(root, '.agents/skills/verify-chain/scripts'), {
    recursive: true,
  })
  command(
    '.agents/skills/verify-chain/scripts/verify-chain',
    `
    if [ "$1" = down ] && [ -n "$FAIL_CHAIN_DOWN" ]; then exit 1; fi
    touch "$2/chain.json"`,
  )
  mkdirSync(join(app, 'node_modules/vite/bin'), { recursive: true })
  copyFileSync(
    join(import.meta.dirname, 'verify-manager'),
    join(scripts, 'verify-manager'),
  )
  copyFileSync(
    join(import.meta.dirname, 'util.mjs'),
    join(scripts, 'helpers.mjs'),
  )
  writeFileSync(
    join(app, 'vite.config.ts'),
    "cloudflare({viteEnvironment:{name:'ssr'}})",
  )
  writeFileSync(join(app, 'node_modules/vite/bin/vite.js'), '')
  writeFileSync(join(root, 'journey.mjs'), '')
  // Keep the real JSON helpers but never spawn a server, send signals or make HTTP requests.
  writeFileSync(
    join(scripts, 'util.mjs'),
    `
    import { appendFileSync, writeFileSync } from 'node:fs'
    import { spawnSync } from 'node:child_process'
    const [command, ...args] = process.argv.slice(2)
    if (command === 'spawn') {
      if (process.env.CHANGE_OWNER) writeFileSync('state/slots/3/owner', 'instance=another')
      writeFileSync(args[args.indexOf('--pidfile') + 1], '99999997')
      console.log('99999997')
    }
    else if (command === 'json-write' && args.includes('pgid:=99999997') && process.env.FAIL_METADATA) process.exit(1)
    else if (command === 'killgroup') appendFileSync('signals', args.join(' ') + '\\n')
    else if (command === 'http-check') process.exit(0)
    else process.exit(spawnSync(process.execPath, [import.meta.dirname + '/helpers.mjs', command, ...args], { stdio: 'inherit' }).status)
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

it.each([
  [undefined, undefined, '.local/state/verify-manager'],
  ['', '', '.local/state/verify-manager'],
  ['temporary/', undefined, 'temporary/verify-manager'],
  ['temporary/', 'explicit', 'explicit'],
])(
  'resolves state with TMPDIR=%s and override=%s',
  (temporary, override, expected) => {
    const { root, run } = fixture()
    const result = run(['help'], {
      HOME: root,
      TMPDIR: temporary && `${root}/${temporary}`,
      VERIFY_MANAGER_STATE_ROOT: override && join(root, override),
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`State root: ${join(root, expected)}.`)
  },
)

it('requires a home only when neither state location is set', () => {
  const { run } = fixture()
  const result = run(['help'], { VERIFY_MANAGER_STATE_ROOT: undefined })
  expect(result.status).toBe(2)
  expect(result.stderr).toContain('HOME')
})

it('passes the home fallback to the private fork', () => {
  const { root, run, vite, command } = fixture()
  const environment = {
    HOME: root,
    VERIFY_MANAGER_STATE_ROOT: undefined,
    COMMAND: vite,
  }
  const state = join(root, '.local/state/verify-manager')
  expect(run(['help'], environment).stdout).toContain(`State root: ${state}.`)
  expect(existsSync(state)).toBe(false)
  command(
    '.agents/skills/verify-chain/scripts/verify-chain',
    `
    [ "$VERIFY_MANAGER_STATE_ROOT" = "$HOME/.local/state/verify-manager" ] || exit 1
    touch "$2/chain.json"`,
  )
  const result = run(['launch', '--slot', '3', '--stack'], environment)
  expect(result.stderr).toContain('vite exited before the app answered')
  expect(existsSync(join(state, 'slots/3'))).toBe(false)
  expect(statSync(state).mode & 0o777).toBe(0o700)
})

it.each(['launch', 'stop'])(
  'checks the Vite leader before cleanup during %s',
  (action) => {
    const { run, record, signals, vite, slot } = fixture()
    if (action === 'stop') record()
    const args =
      action === 'launch'
        ? ['launch', '--slot', '3']
        : ['stop', '--instance', 'm3-test']
    const result = run(args, { COMMAND: vite.replace('26565', '26570') })
    expect(result.stderr).toContain('refusing to signal')
    expect(existsSync(signals)).toBe(false)
    if (action === 'launch') {
      expect(result.stderr).toContain('stop --instance')
      expect(existsSync(join(slot, 'owner'))).toBe(true)
    }
  },
)

it.each(['/another/folder/worker', ''])(
  'checks each remaining command after the leader exits (%s)',
  (member) => {
    const { run, signals } = fixture()
    const result = run(['launch', '--slot', '3'], {
      MEMBER: '99999996',
      COMMAND: member,
    })
    expect(result.stderr).toContain('refusing to signal')
    expect(existsSync(signals)).toBe(false)
  },
)

it('releases the slot after stopping its own failed launch', () => {
  const { run, signals, vite, slot } = fixture()
  const result = run(['launch', '--slot', '3'], { COMMAND: vite })
  expect(result.status).toBe(1)
  expect(readFileSync(signals, 'utf8')).toBe('99999997 TERM\n')
  expect(existsSync(slot)).toBe(false)
})

it('stops escalation if a remaining member cannot be identified', () => {
  const { command, run, signals, vite } = fixture()
  command('sleep', 'exit 0')
  command(
    'ps',
    `if [ "$1" = -A ]; then echo '99999997 99999997'
    elif [ -e signals ]; then exit 1
    else echo "$COMMAND"; fi`,
  )
  const result = run(['launch', '--slot', '3'], { COMMAND: vite })
  expect(result.stderr).toContain('refusing SIGKILL')
  expect(readFileSync(signals, 'utf8')).toBe('99999997 TERM\n')
})

it.each([true, false])(
  'checks the launch owner before final metadata is saved (owner changed: %s)',
  (changed) => {
    const { run, signals, vite, slot } = fixture()
    const result = run(['launch', '--stack', '--slot', '3'], {
      COMMAND: vite,
      FAIL_METADATA: 'yes',
      CHANGE_OWNER: changed ? 'yes' : '',
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('could not write meta')
    expect(existsSync(signals)).toBe(changed === false)
    expect(existsSync(slot)).toBe(changed)
  },
)

it.each(['FAIL_METADATA', 'FAIL_HANDOFF'])(
  'retries fork cleanup after %s',
  (failure) => {
    const { command, run, slot, vite } = fixture()
    command(
      'mv',
      `if [ -n "$FAIL_HANDOFF" ] && grep -q '^pid=99999997$' "$2"; then exit 1; fi
    exec /bin/mv "$@"`,
    )
    const result = run(['launch', '--stack', '--slot', '3'], {
      COMMAND: vite,
      [failure]: 'yes',
      FAIL_CHAIN_DOWN: 'yes',
    })
    const instance = result.stderr.match(/stop --instance (m3-\S+)/)?.[1]
    expect(instance).toMatch(/^m3-/)
    expect(run(['stop', '--instance', instance]).status).toBe(0)
    expect(existsSync(slot)).toBe(false)
  },
)

it('requires Node 24', () => {
  const { run, command } = fixture()
  command(
    'node',
    `if [ "$1" = --version ]; then echo v22.14.0; else exec "${process.execPath}" "$@"; fi`,
  )
  const result = run(['list'])
  expect(result.status).toBe(2)
  expect(result.stderr).toContain('Node 24')
})

it('reports a missing instance as a usage error', () => {
  const { run } = fixture()
  expect(run(['doctor']).status).toBe(2)
})

it.each([
  ['launch', '--slot', '3'],
  ['drive', 'journey.mjs', '--instance', 'm3-test'],
])('requires a readable Git HEAD for %s', (...args) => {
  const { run, command, record, slot } = fixture()
  if (args[0] === 'drive') record()
  command('git', 'exit 128')
  const result = run(args)
  expect(result.stderr).toContain('Git HEAD')
  expect(existsSync(slot)).toBe(false)
})

it.each(['rev-parse', 'status'])(
  'reports a failed git %s during doctor',
  (subcommand) => {
    const { run, command, record, vite } = fixture()
    record()
    command(
      'git',
      `if [ "$4" = "${subcommand}" ]; then exit 128; fi
    if [ "$4" = rev-parse ]; then echo test-head; fi`,
    )
    const result = run(['doctor'], { COMMAND: vite })
    expect(result.status).toBe(1)
    expect(result.stdout).toMatch(/FAIL .*Git/)
    expect(result.stdout).not.toContain('0 changed')
  },
)
