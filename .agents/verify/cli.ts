import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import {
  availableChecks,
  checkProjects,
  main,
  root,
  run,
  scenario,
  type Target,
  usage,
} from './session.ts'

const HELP = `pnpm verify manager start [--fork] [--slot 0-9]
pnpm verify explorer start [--fork [--no-app] | --preview]
pnpm verify check <session> [check ...] [--viewport desktop|mobile|both]
pnpm verify check <session> --list
pnpm verify drive <session> <script.mjs> [--viewport desktop|mobile|both] [--wallet] [--label text] [--timeout seconds]
pnpm verify doctor <session> [--quick]
pnpm verify probe <explorer-session> /path [--accept html|any] [--label text] [--expect-status N] [--expect-type type]
pnpm verify status <explorer-session>
pnpm verify cast <explorer-session> <cast arguments>
pnpm verify api <explorer-session> /path
pnpm verify stop <session>
pnpm verify manager list
pnpm verify explorer cleanup
Explorer drive: [--path /route] [--trace] [--allow-third-party]
Manager drive: [--consent denied|pending]`

async function drive(
  target: Target,
  args: readonly string[],
  signal: AbortSignal,
) {
  const string = { type: 'string' } as const
  const flag = { type: 'boolean' } as const
  const isExplorer = target.app === 'explorer'
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      viewport: string,
      label: string,
      timeout: string,
      wallet: flag,
      path: string,
      trace: flag,
      'allow-third-party': flag,
      consent: string,
    },
  })
  const [journey] = positionals
  if (!journey || positionals.length !== 1) usage(HELP)
  if (
    isExplorer
      ? values.consent
      : values['allow-third-party'] || values.trace || values.path
  )
    usage('Unsupported option for this app')
  const script = realpathSync(journey)
  const skills = join(root, '.agents/skills')
  const snapshot = join(skills, 'verify-explorer/scripts/snapshot.mjs')
  if (
    !script.endsWith('.mjs') ||
    (script.startsWith(`${skills}/`) && !(isExplorer && script === snapshot))
  )
    usage('Use an .mjs scenario outside the skills directory')
  if (values.wallet && !target.chain)
    usage('--wallet requires a private fork (--fork)')
  if (values.path && !values.path.startsWith('/'))
    usage('--path must start with /')
  const view = values.viewport ?? (isExplorer ? 'both' : 'desktop')
  for (const viewport of view === 'both' ? ['desktop', 'mobile'] : [view]) {
    try {
      await scenario(target, script, signal, { ...values, viewport })
    } catch (error) {
      signal.throwIfAborted()
      if (view !== 'both') throw error
      console.error(error instanceof Error ? error.message : error)
      process.exitCode = 1
    }
  }
}

function parseCheckArgs(args: readonly string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: { list: { type: 'boolean' }, viewport: { type: 'string' } },
    })
  } catch {
    usage(HELP)
  }
}

function checkArgs(args: readonly string[]) {
  const { values, positionals } = parseCheckArgs(args)
  if (values.list && args.length !== 1) usage(HELP)
  const viewport = values.viewport ?? 'both'
  if (!['desktop', 'mobile', 'both'].includes(viewport)) usage(HELP)
  const names = new Set(positionals.length ? positionals : ['search'])
  return { names, viewport, shouldList: values.list }
}

async function check(
  target: Target,
  { names, viewport, shouldList }: ReturnType<typeof checkArgs>,
  signal: AbortSignal,
) {
  const { app, id, url } = target
  if (shouldList) return console.log(availableChecks(target).join('\n'))
  // Concurrent live Manager navigations can stall registration and renewal.
  const isLiveManager =
    app === 'manager' && (names.size > 1 || !names.has('search'))
  const checkId = randomUUID()
  console.log(
    `Check results: ${join(root, '.verify', app, id, 'checks', checkId)}`,
  )
  await run(
    process.execPath,
    [
      'e2e/node_modules/@playwright/test/cli.js',
      'test',
      '--config=e2e/verification/playwright.config.ts',
      ...(isLiveManager ? ['--workers=1'] : []),
      ...[...names].map((name) => `/${name}\\.spec\\.ts$`),
      ...checkProjects(viewport, names).map(
        (project) => `--project=${project}`,
      ),
    ],
    signal,
    {
      cwd: root,
      env: {
        ...process.env,
        NO_COLOR: undefined,
        VERIFY_APP: app,
        VERIFY_PORT: new URL(url).port,
        VERIFY_SESSION: id,
        VERIFY_CHECK_ID: checkId,
      },
    },
  )
}

await main(async ([command, id, ...args], signal) => {
  if (!command || command === '--help') return console.log(HELP)
  if (!id) usage(HELP)
  if (command === 'manager')
    return (await import('./manager.ts')).manager(id, args, signal)
  if (command === 'explorer')
    return (await import('./explorer.ts')).explorer(id, args, signal)
  const isManager = /^m\d-[\w.-]+$/.test(id)
  if (!isManager && !/^\d{8}T\d{6}Z-(dev|preview|stack)-\d+-\d+$/.test(id))
    usage(HELP)
  if (command === 'probe' || command === 'cast' || command === 'api') {
    if (isManager || !args.length) usage(HELP)
    return (await import('./explorer.ts')).inspectExplorer(
      id,
      command,
      args,
      signal,
    )
  }
  if (!['check', 'doctor', 'stop', 'drive', 'status'].includes(command))
    usage(HELP)
  if (
    command !== 'drive' &&
    command !== 'check' &&
    args.length &&
    !(args.length === 1 && command === 'doctor' && args[0] === '--quick')
  )
    usage(HELP)
  const selection = command === 'check' ? checkArgs(args) : undefined
  const target = isManager
    ? await (await import('./manager.ts')).managerSession(
        id,
        command,
        signal,
        selection?.names,
      )
    : await (await import('./explorer.ts')).explorerSession(
        id,
        command,
        signal,
        args[0] === '--quick',
        selection?.names,
      )
  if (!target) return
  if (command === 'drive') return drive(target, args, signal)
  if (selection) return check(target, selection, signal)
})
