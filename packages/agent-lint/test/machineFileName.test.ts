import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { packageDir } from '../src/paths.ts'

const RULE = 'plugin/machine-file-name'

const git = (root: string, args: ReadonlyArray<string>): string =>
  execFileSync(
    'git',
    [
      '-C',
      root,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { encoding: 'utf8' },
  ).trim()

const write = (root: string, files: Readonly<Record<string, string>>): void => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
}

type Finding = {
  readonly path: string
  readonly rule: string
  readonly line: number
  readonly severity: string
  readonly message: string
}

/**
 * Commits `base` in a new repository, writes `change` over it, and returns
 * what the command reports for this rule on the working tree.
 */
const findingsFor = (
  base: Readonly<Record<string, string>>,
  change: Readonly<Record<string, string>>,
): ReadonlyArray<Finding> => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-lint-machine-')))
  try {
    git(root, ['init', '--quiet'])
    write(root, { 'README.md': 'scratch\n', ...base })
    git(root, ['add', '--all'])
    git(root, ['commit', '--quiet', '--message', 'base'])
    const baseCommit = git(root, ['rev-parse', 'HEAD'])
    write(root, change)
    const run = spawnSync(
      process.execPath,
      [
        '--experimental-strip-types',
        '--disable-warning=ExperimentalWarning',
        join(packageDir, 'src', 'cli.ts'),
        '--repo',
        root,
        '--base',
        baseCommit,
        '--json',
      ],
      { encoding: 'utf8' },
    )
    const report: {
      readonly findings: ReadonlyArray<Finding>
      readonly errors: ReadonlyArray<string>
    } = JSON.parse(run.stdout)
    expect(report.errors).toEqual([])
    return report.findings.filter((finding) => finding.rule === RULE)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const SETUP = `import { setup } from 'xstate'
`

const CREATE = `import { createMachine } from 'xstate'
`

describe('plugin/machine-file-name', () => {
  it('reports an exported machine added in a file not named *.machine.ts, once, as an error', () => {
    const findings = findingsFor(
      {},
      {
        'src/flow.ts': `${SETUP}export const flowMachine = setup({}).createMachine({})\n`,
      },
    )
    expect(findings.map((finding) => [finding.path, finding.line])).toEqual([
      ['src/flow.ts', 2],
    ])
    expect(findings[0]?.severity).toBe('error')
    expect(findings[0]?.message).toContain('.machine.ts')
  })

  it('reports nothing for the same machine in a file named *.machine.ts', () => {
    expect(
      findingsFor(
        {},
        {
          'src/flow.machine.ts': `${SETUP}export const flowMachine = setup({}).createMachine({})\n`,
        },
      ),
    ).toEqual([])
  })

  it('reports nothing for an exported machine on a line the change leaves alone', () => {
    const before = `${SETUP}export const flowMachine = setup({}).createMachine({})\n`
    expect(
      findingsFor(
        { 'src/flow.ts': before },
        { 'src/flow.ts': `${before}export const flowName = 'flow'\n` },
      ),
    ).toEqual([])
  })

  it('reports an exported machine the change adds to a file that already existed', () => {
    const before = `${CREATE}export const flowName = 'flow'\n`
    const findings = findingsFor(
      { 'src/flow.ts': before },
      {
        'src/flow.ts': `${before}export const flowMachine = createMachine({})\n`,
      },
    )
    expect(findings.map((finding) => finding.line)).toEqual([3])
  })

  it('reports an exported createMachine call', () => {
    const findings = findingsFor(
      {},
      {
        'src/flow.ts': `${CREATE}export const flowMachine = createMachine({})\n`,
      },
    )
    expect(findings.map((finding) => finding.line)).toEqual([2])
  })

  it('reports nothing for a machine the file keeps to itself', () => {
    expect(
      findingsFor(
        {},
        {
          'src/flow.ts': `${SETUP}const flowMachine = setup({}).createMachine({})\nexport const start = () => flowMachine\n`,
        },
      ),
    ).toEqual([])
  })

  it('reports nothing for a re-export of a machine from its own file', () => {
    expect(
      findingsFor(
        {},
        {
          'src/flow.machine.ts': `${SETUP}export const flowMachine = setup({}).createMachine({})\n`,
          'src/index.ts': `export { flowMachine } from './flow.machine'\n`,
        },
      ),
    ).toEqual([])
  })

  it('reports nothing for a machine in a test file', () => {
    expect(
      findingsFor(
        {},
        {
          'src/flow.test.ts': `${CREATE}export const stubMachine = createMachine({})\n`,
        },
      ),
    ).toEqual([])
  })
  it('reports an exported machine whose createMachine is imported from xstate under another name', () => {
    const findings = findingsFor(
      {},
      {
        'src/flow.ts': `import { createMachine as defineMachine } from 'xstate'\nexport const flowMachine = defineMachine({})\n`,
      },
    )
    expect(findings.map((finding) => finding.line)).toEqual([2])
  })

  it('reports an exported machine made through a namespace import of xstate', () => {
    const findings = findingsFor(
      {},
      {
        'src/flow.ts': `import * as xstate from 'xstate'\nexport const flowMachine = xstate.setup({}).createMachine({})\n`,
      },
    )
    expect(findings.map((finding) => finding.line)).toEqual([2])
  })

  it('reports nothing for an exported value of a local function named createMachine', () => {
    expect(
      findingsFor(
        {},
        {
          'src/emulator.ts':
            'const createMachine = (memorySize: number) => ({ memorySize })\nexport const defaultMachine = createMachine(1024)\n',
        },
      ),
    ).toEqual([])
  })

  it('reports nothing for a machine of another library', () => {
    expect(
      findingsFor(
        {},
        {
          'src/combobox.ts': `import { createMachine } from '@zag-js/core'\nexport const comboboxMachine = createMachine({ id: 'combobox' })\n`,
        },
      ),
    ).toEqual([])
  })
})
