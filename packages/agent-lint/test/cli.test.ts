import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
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
  readonly preExisting: ReadonlyArray<{
    readonly path: string
    readonly rule: string
    readonly line: number
    readonly preExisting: boolean
  }>
  readonly notComparedWithBase: ReadonlyArray<string>
  readonly skipped: ReadonlyArray<{
    readonly path: string
    readonly reason: string
  }>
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
  it('offers no command for a file that already had unsorted classes, and lists the new finding as an ordinary one', () => {
    const { root, base } = commitRepo({
      'src/Row.tsx': 'export const Row = () => <div className="p-2 flex" />\n',
    })
    write(root, {
      'src/Row.tsx':
        'export const Row = () => <div className="p-2 flex" />\nexport const Cell = () => <span className="p-2 flex" />\n',
    })

    const report = runCli(root, base)

    expect(
      report.findings
        .filter((f) => f.rule === 'lint/nursery/useSortedClasses')
        .map((f) => [f.path, f.line]),
    ).toEqual([['src/Row.tsx', 2]])
    expect(report.selfFixes).toEqual([])
  })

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

describe('only what the change added counts', () => {
  const TSCONFIG = JSON.stringify({
    compilerOptions: {
      strict: true,
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
    },
    include: ['src'],
  })
  const CAST = 'agent/no-unchecked-cast'
  const ANY = 'lint/suspicious/noExplicitAny'
  const at = (
    found: ReadonlyArray<{
      readonly path: string
      readonly rule: string
      readonly line: number
    }>,
  ) => found.map((f) => [f.path, f.rule, f.line])

  it('counts nothing for a rename on a line that already had an unchecked cast, with lines added above it', () => {
    const before = [
      'type Send = (method: string) => Promise<unknown>',
      'export const follow = (client: { readonly request: unknown }): Send => {',
      '  const forward = client.request as Send',
      '  return forward',
      '}',
      '',
    ].join('\n')
    const { root, base } = commitRepo({
      'tsconfig.json': TSCONFIG,
      'src/follow.ts': before,
    })
    write(root, {
      'src/follow.ts': [
        '/** Sends what the wallet is asked. */',
        '// The client is the connector client.',
        'type Send = (method: string) => Promise<unknown>',
        'export const follow = (client: { readonly request: unknown }): Send => {',
        '  const send = client.request as Send',
        '  return send',
        '}',
        '',
      ].join('\n'),
    })

    const { report, status } = runCliWithStatus(root, base)

    expect(report.errors).toEqual([])
    expect(at(report.findings)).toEqual([])
    expect(at(report.preExisting)).toEqual([['src/follow.ts', CAST, 5]])
    expect(report.preExisting.every((f) => f.preExisting)).toBe(true)
    expect(report.notComparedWithBase).toEqual(['tsc'])
    expect(status).toBe(0)
  })

  it('counts only the new finding on a line that already had another one', () => {
    const { root, base } = commitRepo({
      'src/loose.ts':
        'declare const flag: boolean\nexport const loose: any = "one"\n',
    })
    write(root, {
      'src/loose.ts':
        'declare const flag: boolean\nexport const looser: any = flag ? "a" : flag ? "b" : "c"\n',
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(at(report.findings)).toEqual([
      ['src/loose.ts', 'lint/style/noNestedTernary', 2],
    ])
    expect(at(report.preExisting)).toEqual([['src/loose.ts', ANY, 2]])
  })

  it('counts nothing for an old finding on a line the change did not touch, and lists it nowhere', () => {
    const { root, base } = commitRepo({
      'src/loose.ts':
        'export const loose: any = "one"\nexport const kept = "one"\n',
    })
    write(root, {
      'src/loose.ts':
        'export const loose: any = "one"\nexport const kept = "two"\n',
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(report.findings).toEqual([])
    expect(report.preExisting).toEqual([])
  })

  it('counts every finding in a new file, even one the same as in an old file', () => {
    const { root, base } = commitRepo({
      'src/loose.ts': 'export const loose: any = "one"\n',
    })
    write(root, { 'src/copy.ts': 'export const loose: any = "one"\n' })

    const report = runCli(root, base)

    expect(at(report.findings)).toEqual([['src/copy.ts', ANY, 1]])
    expect(report.preExisting).toEqual([])
  })

  it('in a moved file, counts the added line and not the renamed old one', () => {
    const KEPT = Array.from(
      { length: 10 },
      (_, line) => `export const kept${line} = ${line}\n`,
    ).join('')
    const { root, base } = commitRepo({
      'src/loose.ts': `export const loose: any = "one"\n${KEPT}`,
    })
    mkdirSync(join(root, 'src/moved'))
    renameSync(join(root, 'src/loose.ts'), join(root, 'src/moved/loose.ts'))
    write(root, {
      'src/moved/loose.ts': `export const looseValue: any = "one"\n${KEPT}export const looser: any = "two"\n`,
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(at(report.findings)).toEqual([['src/moved/loose.ts', ANY, 12]])
    expect(at(report.preExisting)).toEqual([['src/moved/loose.ts', ANY, 1]])
  })

  it('counts the findings when the base version does not parse', () => {
    const { root, base } = commitRepo({
      'tsconfig.json': TSCONFIG,
      'src/broken.ts': [
        'type Send = () => void',
        'declare const request: unknown',
        'export const forward = request as Send',
        'export const loose: any = "one"',
        'export const broken = (',
        '',
      ].join('\n'),
    })
    write(root, {
      'src/broken.ts': [
        'type Send = () => void',
        'declare const request: unknown',
        'export const send = request as Send',
        'export const looseValue: any = "one"',
        'export const broken = "two"',
        '',
      ].join('\n'),
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(at(report.findings)).toEqual([
      ['src/broken.ts', CAST, 3],
      ['src/broken.ts', ANY, 4],
    ])
    expect(report.preExisting).toEqual([])
  })

  it('counts nothing for a rename on a line whose comment the text check already flagged', () => {
    const { root, base } = commitRepo({
      'src/done.ts': 'export const kept = "one" // done \u2705\n',
    })
    write(root, {
      'src/done.ts': 'export const keptValue = "one" // done \u2705\n',
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(report.findings).toEqual([])
    expect(at(report.preExisting)).toEqual([
      ['src/done.ts', 'text/no-emoji-in-comments', 1],
    ])
  })

  it('counts a nested ternary built differently in the same hunk', () => {
    const TERNARY = 'lint/style/noNestedTernary'
    const { root, base } = commitRepo({
      'src/pick.ts': [
        'declare const input: unknown',
        'export const pick =',
        '  input instanceof URL',
        '    ? "url"',
        '    : typeof input === "string"',
        '      ? "text"',
        '      : "other"',
        '',
      ].join('\n'),
    })
    write(root, {
      'src/pick.ts': [
        'declare const input: unknown',
        'export const pick =',
        '  typeof input === "string"',
        '    ? "text"',
        '    : input instanceof URL',
        '      ? "url"',
        '      : "other"',
        '',
      ].join('\n'),
    })

    const { report, status } = runCliWithStatus(root, base)

    expect(report.errors).toEqual([])
    expect(at(report.findings.filter((f) => f.rule === TERNARY))).toEqual([
      ['src/pick.ts', TERNARY, 5],
    ])
    expect(report.preExisting).toEqual([])
    expect(status).toBe(1)
  })

  it('counts a new restricted call on another line of the hunk, where the old line lost its own', () => {
    const RESTRICTED = 'lint/nursery/noJsRestrictedProperties'
    const baseWith = (opening: ReadonlyArray<string>) =>
      [
        'declare const ok: boolean',
        'declare const work: Promise<number>',
        'declare const toError: (error: unknown) => Error',
        'export const run = () => {',
        ...opening,
        '      work,',
        '      toError,',
        '    )',
        '  }',
        '  return undefined',
        '}',
        '',
      ].join('\n')
    const { root, base } = commitRepo({
      'src/run.ts': baseWith([
        '  if (ok) {',
        '    return ResultAsync.fromPromise(',
      ]),
    })
    write(root, {
      'src/run.ts': baseWith([
        '  if (ok) { console.info(ResultAsync.fromPromise(Promise.resolve(1), toError))',
        '    return fromPromise(',
      ]),
    })

    const { report, status } = runCliWithStatus(root, base)

    expect(report.errors).toEqual([])
    expect(at(report.findings.filter((f) => f.rule === RESTRICTED))).toEqual([
      ['src/run.ts', RESTRICTED, 5],
    ])
    expect(report.preExisting.filter((f) => f.rule === RESTRICTED)).toEqual([])
    expect(status).toBe(1)
  })
})

describe('when the tool itself cannot run', () => {
  const runRaw = (args: ReadonlyArray<string>) =>
    spawnSync(
      process.execPath,
      [
        '--experimental-strip-types',
        '--disable-warning=ExperimentalWarning',
        join(packageDir, 'src', 'cli.ts'),
        ...args,
      ],
      { encoding: 'utf8' },
    )

  it('prints one line and exits 2 for a base that does not exist', () => {
    const { root } = commitRepo({ 'src/base.ts': 'export const BASE = 1\n' })
    const run = runRaw(['--repo', root, '--base', 'no-such-ref'])
    expect(run.status).toBe(2)
    expect(run.stdout).toBe('')
    expect(run.stderr.trimEnd().split('\n')).toHaveLength(1)
    expect(run.stderr).toMatch(/^agent-lint could not run: .*no-such-ref/u)
  })

  it('prints one line and exits 2 for a folder that is not a repository', () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'agent-lint-none-')))
    const run = runRaw(['--repo', folder])
    expect(run.status).toBe(2)
    expect(run.stderr.trimEnd().split('\n')).toHaveLength(1)
    expect(run.stderr).toMatch(/^agent-lint could not run: /u)
  })
})

describe('temporary folders', () => {
  it('removes the base copies it wrote once the run is over', () => {
    const { root, base } = commitRepo({
      'src/loose.ts': 'export const loose: any = "one"\n',
    })
    write(root, { 'src/loose.ts': 'export const looser: any = "one"\n' })
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'agent-lint-tmp-')))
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
      { encoding: 'utf8', env: { ...process.env, TMPDIR: scratch } },
    )
    expect(run.status).toBe(0)
    expect(
      readdirSync(scratch).filter((name) =>
        name.startsWith('agent-lint-base-'),
      ),
    ).toEqual([])
  })
})

describe('names and links in a change', () => {
  it('lints a changed file whose name starts with a hyphen', () => {
    const { root, base } = commitRepo({
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, { '-loose.ts': 'export const loose: any = "one"\n' })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(report.findings.map((f) => [f.path, f.rule])).toContainEqual([
      '-loose.ts',
      'lint/suspicious/noExplicitAny',
    ])
  })

  it('does not lint a changed symbolic link whose target does not exist, and names it with why', () => {
    const { root, base } = commitRepo({
      'src/base.ts': 'export const BASE = 1\n',
    })
    symlinkSync(join(root, 'src/missing.ts'), join(root, 'src/dangling.ts'))

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(report.skipped).toEqual([
      { path: 'src/dangling.ts', reason: 'a symbolic link' },
    ])
  })

  it('does not lint a changed symbolic link, and names it with why', () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'agent-lint-out-')))
    writeFileSync(
      join(outside, 'target.ts'),
      'export const loose: any = "one"\n',
    )
    const { root, base } = commitRepo({
      'src/base.ts': 'export const BASE = 1\n',
    })
    symlinkSync(join(outside, 'target.ts'), join(root, 'src/link.ts'))

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(report.findings.filter((f) => f.path === 'src/link.ts')).toEqual([])
    expect(report.skipped).toEqual([
      { path: 'src/link.ts', reason: 'a symbolic link' },
    ])
  })
})
