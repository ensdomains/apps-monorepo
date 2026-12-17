import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { packageDir } from '../src/paths.ts'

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

type Report = {
  readonly findings: ReadonlyArray<{
    readonly path: string
    readonly rule: string
    readonly line: number
    readonly severity: string
    readonly message: string
  }>
  readonly errors: ReadonlyArray<string>
  readonly untyped: unknown
  readonly selfFixes: ReadonlyArray<{
    readonly rule: string
    readonly command: string
    readonly findings: number
  }>
}

/** A repo holding `files` in one commit, which is the `base` to measure from. */
const commitRepo = (
  files: Readonly<Record<string, string>>,
): { readonly root: string; readonly base: string } => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-lint-cli-')))
  git(root, ['init', '--quiet'])
  write(root, files)
  git(root, ['add', '--all'])
  git(root, ['commit', '--quiet', '--message', 'base'])
  return { root, base: git(root, ['rev-parse', 'HEAD']) }
}

/** Runs the command on `root`, measuring the working tree from `base`, with its exit code. */
const runCliWithStatus = (
  root: string,
  base: string,
): { readonly report: Report; readonly status: number | null } => {
  const run = spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--disable-warning=ExperimentalWarning',
      join(packageDir, 'src', 'cli.ts'),
      '--repo',
      root,
      '--base',
      base,
      '--json',
    ],
    { encoding: 'utf8' },
  )
  const report: Report = JSON.parse(run.stdout)
  return { report, status: run.status }
}

/** Runs the command on `root`, measuring the working tree from `base`. */
const runCli = (root: string, base: string): Report =>
  runCliWithStatus(root, base).report

describe('agent-lint command', () => {
  it('lints a file outside every tsconfig without types, and prints their count and folders', () => {
    const { root, base } = commitRepo({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
        },
        include: ['src'],
        exclude: ['**/*.test.ts'],
      }),
      'src/base.ts': 'export const BASE = 1\n',
    })
    const unprefixed =
      'declare const count: number\nexport const big = count > 10\n'
    write(root, {
      'src/flags.ts': unprefixed,
      'src/flags.test.ts': `${unprefixed}screen.getByTestId('row')\n`,
      'vitest.config.ts': `${unprefixed}export const loose: any = 1\n`,
    })

    const report = runCli(root, base)

    const found = report.findings.map((f) => [f.path, f.rule])
    expect(report.errors).toEqual([])
    // A covered file is linted with types.
    expect(found).toContainEqual([
      'src/flags.ts',
      '@typescript-eslint/naming-convention',
    ])
    // A file outside every tsconfig gets the ESLint rules that need no types, and Biome.
    expect(found).toContainEqual([
      'src/flags.test.ts',
      'agent/no-foreign-testid',
    ])
    expect(found).toContainEqual([
      'vitest.config.ts',
      'lint/suspicious/noExplicitAny',
    ])
    expect(found).not.toContainEqual([
      'vitest.config.ts',
      '@typescript-eslint/naming-convention',
    ])
    expect(report.untyped).toEqual({
      count: 2,
      folders: [
        { folder: '.', count: 1 },
        { folder: 'src', count: 1 },
      ],
      files: [
        { path: 'src/flags.test.ts', reason: 'tsconfig.json excludes it' },
        {
          path: 'vitest.config.ts',
          reason:
            'tsconfig.json does not include it, and no file it includes imports it',
        },
      ],
    })
  })
})

describe('agent/no-throw and the invariant helper', () => {
  const INVARIANT = 'packages/utils/src/invariant.ts'
  const BARE_THROW = 'apps/portal/src/features/fail.ts'

  /** Lints a change that adds a bare throw to the Portal, in a repo that does or does not hold invariant. */
  const lintBareThrow = (hasInvariant: boolean): Report => {
    const { root, base } = commitRepo({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
        },
        include: ['apps', 'packages'],
      }),
      'apps/portal/src/features/base.ts': 'export const BASE = 1\n',
      ...(hasInvariant
        ? {
            [INVARIANT]:
              'export const invariant = (condition: boolean, message: string): void => {\n  if (!condition) throw new Error(message)\n}\n',
          }
        : {}),
    })
    write(root, {
      [BARE_THROW]:
        "export const fail = (): never => {\n  throw new Error('boom')\n}\n",
    })
    return runCli(root, base)
  }

  const noThrowPaths = (report: Report): ReadonlyArray<string> =>
    report.findings
      .filter((f) => f.rule === 'agent/no-throw')
      .map((f) => f.path)

  it('reports a bare throw in the Portal when packages/utils has invariant', () => {
    const report = lintBareThrow(true)

    expect(report.errors).toEqual([])
    expect(noThrowPaths(report)).toEqual([BARE_THROW])
  })

  it('reports nothing for the same change in a checkout without invariant, and lints no file without types', () => {
    const report = lintBareThrow(false)

    expect(report.errors).toEqual([])
    expect(report.untyped).toEqual({ count: 0, folders: [], files: [] })
    expect(report.findings).toEqual([])
  })
})

describe('errors in source code, warnings in test kinds', () => {
  const TSCONFIG = JSON.stringify({
    compilerOptions: {
      strict: true,
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
    },
    include: ['src'],
  })
  const LOOSE = 'export const loose: any = 1\n'

  it('warns for a rule broken in a test and exits 0 when the change adds only warnings', () => {
    const { root, base } = commitRepo({
      'tsconfig.json': TSCONFIG,
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, { 'src/loose.test.ts': LOOSE })

    const { report, status } = runCliWithStatus(root, base)

    expect(report.errors).toEqual([])
    expect(report.findings).toContainEqual(
      expect.objectContaining({
        path: 'src/loose.test.ts',
        rule: 'lint/suspicious/noExplicitAny',
        severity: 'warning',
      }),
    )
    expect(report.findings.every((f) => f.severity === 'warning')).toBe(true)
    expect(status).toBe(0)
  })

  it('fails for the same rule broken in source code and exits 1', () => {
    const { root, base } = commitRepo({
      'tsconfig.json': TSCONFIG,
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, { 'src/loose.ts': LOOSE, 'src/loose.test.ts': LOOSE })

    const { report, status } = runCliWithStatus(root, base)

    expect(report.findings).toContainEqual(
      expect.objectContaining({
        path: 'src/loose.ts',
        rule: 'lint/suspicious/noExplicitAny',
        severity: 'error',
      }),
    )
    expect(report.findings).toContainEqual(
      expect.objectContaining({
        path: 'src/loose.test.ts',
        rule: 'lint/suspicious/noExplicitAny',
        severity: 'warning',
      }),
    )
    expect(status).toBe(1)
  })
})

describe('guidance in the messages', () => {
  it('says what to write for a boolean name and a leaky &&', () => {
    const { root, base } = commitRepo({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          jsx: 'preserve',
        },
        include: ['src'],
      }),
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, {
      'src/Count.tsx':
        'declare const count: number\nexport const found = count > 1\nexport const Count = () => <div>{count && <span />}</div>\n',
    })

    const messages = runCli(root, base).findings.map((f) => [f.rule, f.message])

    expect(messages).toContainEqual([
      '@typescript-eslint/naming-convention',
      'A boolean starts with is, has, should or can: write `isFound` for `found`.',
    ])
    expect(messages).toContainEqual([
      '@eslint-react/no-leaked-conditional-rendering',
      expect.stringContaining('Make the left side of && a boolean'),
    ])
  })

  it('tells a nested ternary to use match from ts-pattern', () => {
    const { root, base } = commitRepo({
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, {
      'src/size.ts':
        "export const size = (n: number) => (n > 2 ? 'big' : n > 1 ? 'mid' : 'small')\n",
    })

    const report = runCli(root, base)

    expect(report.findings).toContainEqual(
      expect.objectContaining({
        rule: 'lint/style/noNestedTernary',
        message: expect.stringContaining('use match from ts-pattern'),
      }),
    )
  })
})

describe('a file moved with plain mv', () => {
  // Enough unchanged lines that git's rename detection pairs the two paths.
  const KEPT = Array.from(
    { length: 10 },
    (_, line) => `export const kept${line} = ${line}\n`,
  ).join('')

  it('reports none of its old problems, only those on lines the change added', () => {
    const { root, base } = commitRepo({
      'src/loose.ts': `export const loose: any = 1\n${KEPT}`,
    })
    mkdirSync(join(root, 'src/moved'))
    renameSync(join(root, 'src/loose.ts'), join(root, 'src/moved/loose.ts'))
    write(root, {
      'src/moved/loose.ts': `export const loose: any = 1\n${KEPT}export const looser: any = 2\n`,
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(
      report.findings
        .filter((f) => f.rule === 'lint/suspicious/noExplicitAny')
        .map((f) => [f.path, f.line]),
    ).toEqual([['src/moved/loose.ts', 12]])
  })
})

describe('class order, which Biome fixes by itself', () => {
  it('prints one command that fixes it, which works from another folder and leaves nothing to report', () => {
    const { root, base } = commitRepo({
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, {
      'src/routes/$name.tsx':
        'export const Row = () => <div className="p-2 flex" />\n',
    })

    const before = runCli(root, base)
    const fixes = before.selfFixes
    expect(
      before.findings.filter((f) => f.rule === 'lint/nursery/useSortedClasses'),
    ).toHaveLength(1)
    expect(fixes.map((fix) => [fix.rule, fix.findings])).toEqual([
      ['lint/nursery/useSortedClasses', 1],
    ])

    execFileSync('sh', ['-c', fixes[0]?.command ?? 'false'], { cwd: tmpdir() })

    expect(readFileSync(join(root, 'src/routes/$name.tsx'), 'utf8')).toBe(
      'export const Row = () => <div className="flex p-2" />\n',
    )
    const after = runCli(root, base)
    expect(after.findings).toEqual([])
    expect(after.selfFixes).toEqual([])
  })
})

describe('the command from any folder of the repository', () => {
  it('checks the repository of the folder it was typed in, as pnpm -w runs it', () => {
    const { root, base } = commitRepo({
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, { 'src/deep/loose.ts': 'export const loose: any = 1\n' })

    const run = spawnSync(
      process.execPath,
      [
        '--experimental-strip-types',
        '--disable-warning=ExperimentalWarning',
        join(packageDir, 'src', 'cli.ts'),
        '--base',
        base,
        '--json',
      ],
      {
        encoding: 'utf8',
        cwd: tmpdir(),
        env: { ...process.env, INIT_CWD: join(root, 'src', 'deep') },
      },
    )
    const report: Report = JSON.parse(run.stdout)

    expect(report.findings.map((f) => [f.path, f.rule])).toContainEqual([
      'src/deep/loose.ts',
      'lint/suspicious/noExplicitAny',
    ])
  })
})

describe('a rule Biome checks by its own defaults, in a test', () => {
  it('fails there as in the repo gate: an unsafe optional chain in a test is an error', () => {
    const { root, base } = commitRepo({
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, {
      'src/spread.test.ts':
        'declare const value: { readonly list: ReadonlyArray<number> } | undefined\nexport const all = [...value?.list]\n',
    })

    const { report, status } = runCliWithStatus(root, base)

    expect(report.findings).toContainEqual(
      expect.objectContaining({
        path: 'src/spread.test.ts',
        rule: 'lint/correctness/noUnsafeOptionalChaining',
        severity: 'error',
      }),
    )
    expect(status).toBe(1)
  })
})

describe('a rule only for tests', () => {
  it('fails the run for a committed skipped test', () => {
    const { root, base } = commitRepo({
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, {
      'src/skipped.test.ts':
        "import { expect, it } from 'vitest'\nit.skip('adds', () => {\n  expect(1 + 1).toBe(2)\n})\n",
    })

    const { report, status } = runCliWithStatus(root, base)

    expect(report.findings).toContainEqual(
      expect.objectContaining({
        path: 'src/skipped.test.ts',
        rule: 'plugin/no-skipped-tests',
        severity: 'error',
      }),
    )
    expect(status).toBe(1)
  })
})
