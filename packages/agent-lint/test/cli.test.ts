import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COMPILER_HINTS } from '../src/compilerHints.ts'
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
    readonly reason: string
    readonly note?: string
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
      .map((finding) => finding.path)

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

  it('gives a typed query key one finding, from TanStack where it follows the client and from the plugin elsewhere', () => {
    const { root, base } = commitRepo({
      'tsconfig.json': JSON.stringify({
        compilerOptions: { strict: true, target: 'ES2022' },
        include: ['src'],
      }),
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, {
      'src/useRefreshNames.ts': [
        "import { useQueryClient } from '@tanstack/react-query'",
        'export const useRefreshNames = (name: string) => {',
        '  const queryClient = useQueryClient()',
        "  void queryClient.invalidateQueries({ queryKey: ['names'] })",
        "  return queryClient.getQueryData(['names', { name }])",
        '}',
        '',
      ].join('\n'),
      'src/refreshNames.ts': [
        "import type { QueryClient } from '@tanstack/react-query'",
        'export const refreshNames = (queryClient: QueryClient) =>',
        "  queryClient.invalidateQueries({ queryKey: ['names'] })",
        '',
      ].join('\n'),
    })

    const keyFindings = runCli(root, base)
      .findings.filter((f) =>
        [
          'plugin/no-literal-query-keys',
          '@tanstack/query/prefer-query-options',
        ].includes(f.rule),
      )
      .map((f) => [f.path, f.line, f.rule, f.message])

    const takeTheKey = expect.stringContaining(
      "Take the key from the resource's key function",
    )
    expect(keyFindings).toEqual([
      ['src/refreshNames.ts', 3, 'plugin/no-literal-query-keys', takeTheKey],
      [
        'src/useRefreshNames.ts',
        4,
        '@tanstack/query/prefer-query-options',
        takeTheKey,
      ],
      [
        'src/useRefreshNames.ts',
        5,
        '@tanstack/query/prefer-query-options',
        takeTheKey,
      ],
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

describe('a typed query key, measured against the base', () => {
  const TSCONFIG = JSON.stringify({
    compilerOptions: { strict: true, target: 'ES2022' },
    include: ['src'],
  })
  const KEY_RULES: ReadonlySet<string> = new Set([
    'plugin/no-literal-query-keys',
    '@tanstack/query/prefer-query-options',
  ])
  const keysIn = (
    found: ReadonlyArray<{
      readonly path: string
      readonly rule: string
      readonly line: number
    }>,
  ) =>
    found
      .filter((finding) => KEY_RULES.has(finding.rule))
      .map((finding) => [finding.path, finding.line, finding.rule])

  /** A hook on a client it makes, and a function on a client passed in, each with two typed keys. */
  const TWO_CLIENTS = [
    "import { type QueryClient, useQueryClient } from '@tanstack/react-query'",
    'export const useRefresh = (name: string) => {',
    '  const queryClient = useQueryClient()',
    "  void queryClient.invalidateQueries({ queryKey: ['names', { name }] })",
    "  void queryClient.invalidateQueries({ queryKey: ['names'] })",
    '}',
    'export const refresh = (client: QueryClient, name: string) => {',
    "  void client.invalidateQueries({ queryKey: ['names', { name }] })",
    "  void client.invalidateQueries({ queryKey: ['names'] })",
    '}',
    '',
  ]

  it('reports no old key when the change only passes the client in', () => {
    const { root, base } = commitRepo({
      'tsconfig.json': TSCONFIG,
      'src/useRefresh.ts': TWO_CLIENTS.join('\n'),
    })
    write(root, {
      'src/useRefresh.ts': TWO_CLIENTS.toSpliced(
        1,
        2,
        'export const useRefresh = (queryClient: QueryClient, name: string) => {',
      ).join('\n'),
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(keysIn(report.findings)).toEqual([])
    expect(keysIn(report.preExisting)).toEqual([])
  })

  it('reports no old key when the change only adds a predicate above it', () => {
    const before = [
      "import { useQueryClient } from '@tanstack/react-query'",
      'export const useRefresh = () => {',
      '  const queryClient = useQueryClient()',
      '  return queryClient.invalidateQueries({',
      "    queryKey: ['names'],",
      '  })',
      '}',
      '',
    ]
    const { root, base } = commitRepo({
      'tsconfig.json': TSCONFIG,
      'src/useRefresh.ts': before.join('\n'),
    })
    write(root, {
      'src/useRefresh.ts': before
        .toSpliced(
          4,
          0,
          '    predicate: (query) => query.state.data !== undefined,',
        )
        .join('\n'),
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(keysIn(report.findings)).toEqual([])
    expect(keysIn(report.preExisting)).toEqual([])
  })

  it("reports a key added to a filter whose first line the change leaves alone, the plugin's", () => {
    const before = [
      "import { useQueryClient } from '@tanstack/react-query'",
      'export const useRefresh = () => {',
      '  const queryClient = useQueryClient()',
      '  return queryClient.invalidateQueries({',
      '    predicate: (query) => query.state.data !== undefined,',
      '  })',
      '}',
      '',
    ]
    const { root, base } = commitRepo({
      'tsconfig.json': TSCONFIG,
      'src/useRefresh.ts': before.join('\n'),
    })
    write(root, {
      'src/useRefresh.ts': before
        .toSpliced(5, 0, "    queryKey: ['names'],")
        .join('\n'),
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(keysIn(report.findings)).toEqual([
      ['src/useRefresh.ts', 6, 'plugin/no-literal-query-keys'],
    ])
  })

  it("gives a key added on a client the file makes one finding, TanStack's", () => {
    const { root, base } = commitRepo({
      'tsconfig.json': TSCONFIG,
      'src/useRefresh.ts': TWO_CLIENTS.join('\n'),
    })
    write(root, {
      'src/useRefresh.ts': TWO_CLIENTS.toSpliced(
        5,
        0,
        "  void queryClient.invalidateQueries({ queryKey: ['addresses'] })",
      ).join('\n'),
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(keysIn(report.findings)).toEqual([
      ['src/useRefresh.ts', 6, '@tanstack/query/prefer-query-options'],
    ])
    expect(keysIn(report.preExisting)).toEqual([])
  })

  it("gives a key added on a client passed in one finding, the plugin's", () => {
    const { root, base } = commitRepo({
      'tsconfig.json': TSCONFIG,
      'src/useRefresh.ts': TWO_CLIENTS.join('\n'),
    })
    write(root, {
      'src/useRefresh.ts': TWO_CLIENTS.toSpliced(
        9,
        0,
        "  void client.invalidateQueries({ queryKey: ['addresses'] })",
      ).join('\n'),
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(keysIn(report.findings)).toEqual([
      ['src/useRefresh.ts', 10, 'plugin/no-literal-query-keys'],
    ])
    expect(keysIn(report.preExisting)).toEqual([])
  })

  it("gives a key added after a predicate or a comment in its filter one finding, TanStack's", () => {
    const { root, base } = commitRepo({
      'tsconfig.json': TSCONFIG,
      'src/useRefresh.ts': TWO_CLIENTS.join('\n'),
    })
    write(root, {
      'src/useRefresh.ts': TWO_CLIENTS.toSpliced(
        5,
        0,
        '  void queryClient.invalidateQueries({',
        '    predicate: (query) => query.state.data !== undefined,',
        "    queryKey: ['addresses'],",
        '  })',
        '  void queryClient.invalidateQueries({',
        "    // don't refetch the inactive ones (see [addresses])",
        "    type: 'active',",
        "    queryKey: ['addresses', { name }],",
        '  })',
      ).join('\n'),
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(keysIn(report.findings)).toEqual([
      ['src/useRefresh.ts', 6, '@tanstack/query/prefer-query-options'],
      ['src/useRefresh.ts', 10, '@tanstack/query/prefer-query-options'],
    ])
  })

  it('reports no key in a file the change leaves alone or changes elsewhere', () => {
    const { root, base } = commitRepo({
      'tsconfig.json': TSCONFIG,
      'src/useRefresh.ts': TWO_CLIENTS.join('\n'),
      'src/useNames.ts': TWO_CLIENTS.join('\n'),
      'src/label.ts': "export const LABEL = 'names'\n",
    })
    write(root, {
      'src/useNames.ts': TWO_CLIENTS.toSpliced(
        10,
        0,
        "export const NAMES_LABEL = 'names'",
      ).join('\n'),
      'src/label.ts': "export const LABEL = 'addresses'\n",
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(keysIn(report.findings)).toEqual([])
    expect(keysIn(report.preExisting)).toEqual([])
  })

  it('lists a key whose own line now passes the client in as one that was already there', () => {
    const { root, base } = commitRepo({
      'tsconfig.json': TSCONFIG,
      'src/useRefresh.ts': TWO_CLIENTS.join('\n'),
    })
    write(root, {
      'src/useRefresh.ts': TWO_CLIENTS.toSpliced(
        1,
        4,
        'export const useRefresh = (passedClient: QueryClient, name: string) => {',
        "  void passedClient.invalidateQueries({ queryKey: ['names', { name }] })",
        "  void passedClient.invalidateQueries({ queryKey: ['names'] })",
      ).join('\n'),
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(keysIn(report.findings)).toEqual([])
    expect(keysIn(report.preExisting)).toEqual([
      ['src/useRefresh.ts', 3, 'plugin/no-literal-query-keys'],
      ['src/useRefresh.ts', 4, 'plugin/no-literal-query-keys'],
    ])
  })
})

describe("a key factory's params type", () => {
  const RULE = 'agent/query-key-params-object'
  /** A repository with the key factory in its own package and the path apps import it by. */
  const FACTORY_REPO: Readonly<Record<string, string>> = {
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        paths: { '@ens-apps/utils/*': ['./packages/utils/src/*'] },
      },
      include: ['src', 'packages'],
    }),
    'packages/utils/src/tanstack-query/queryKey.ts': [
      'export function createQueryKey<TKey extends string, TVariables = void>(key: TKey) {',
      '  return (variables?: TVariables) => (variables === undefined ? [key] : [key, variables])',
      '}',
      '',
    ].join('\n'),
    'src/base.ts': 'export const BASE = 1\n',
  }
  const IMPORT =
    "import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'"
  /** A template literal type, such as viem's Address: `prefix` and then any string. */
  const templateLiteralType = (prefix: string): string =>
    `\`${prefix}\${string}\``
  /** A module that makes one key factory with `typeArguments`, after `declarations`. */
  const keyModule = (
    typeArguments: string,
    declarations: ReadonlyArray<string> = [],
  ): string =>
    [
      IMPORT,
      ...declarations,
      `export const recordsKey = createQueryKey<${typeArguments}>('records')`,
      '',
    ].join('\n')
  const paramsFindings = (
    found: ReadonlyArray<{
      readonly path: string
      readonly rule: string
      readonly line: number
    }>,
  ) =>
    found
      .filter((finding) => finding.rule === RULE)
      .map((finding) => `${finding.path}:${finding.line}`)
      .toSorted()

  it('reports a single value, a tuple, an address and a union with a string, once each', () => {
    const { root, base } = commitRepo(FACTORY_REPO)
    write(root, {
      'src/single.ts': keyModule("'records', string"),
      'src/tuple.ts': keyModule("'records', [string, number]"),
      'src/address.ts': keyModule("'records', Address", [
        `type Address = ${templateLiteralType('0x')}`,
      ]),
      'src/union.ts': keyModule("'records', { readonly a: string } | string"),
      'packages/utils/src/tanstack-query/neverthrow/keys.ts': [
        "import { createQueryKey } from '../queryKey'",
        "export const recordsKey = createQueryKey<'records', string>('records')",
        '',
      ].join('\n'),
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(paramsFindings(report.findings)).toEqual([
      'packages/utils/src/tanstack-query/neverthrow/keys.ts:2',
      'src/address.ts:3',
      'src/single.ts:2',
      'src/tuple.ts:2',
      'src/union.ts:2',
    ])
    expect(
      report.findings.find((finding) => finding.rule === RULE)?.message,
    ).toContain('Give this key factory one params object with named fields')
  })

  it('passes object params, a local createQueryKey and a test file', () => {
    const { root, base } = commitRepo(FACTORY_REPO)
    write(root, {
      'src/optional.ts': keyModule(
        "'records', { readonly name: string } | undefined",
      ),
      'src/record.ts': keyModule("'records', Record<string, unknown>"),
      'src/interface.ts': keyModule("'records', RecordsParams", [
        'interface RecordsParams { readonly name: string }',
      ]),
      'src/local.ts': [
        'const createQueryKey = <TKey extends string, TVariables>(key: TKey) => [key] as const',
        "export const recordsKey = createQueryKey<'records', string>('records')",
        '',
      ].join('\n'),
      // Test kinds are exempt, as from agent/no-number-on-bigint.
      'src/records.test.ts': keyModule("'records', string"),
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(paramsFindings(report.findings)).toEqual([])
  })

  it('reports no factory on a line the change leaves untouched', () => {
    const { root, base } = commitRepo({
      ...FACTORY_REPO,
      'src/single.ts': keyModule("'records', string"),
    })
    write(root, {
      'src/single.ts': `${keyModule("'records', string")}export const NAMES = 2\n`,
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(paramsFindings(report.findings)).toEqual([])
  })
})

describe('one finding where a plugin and a typed rule report one fault', () => {
  const PAIRED_RULES: ReadonlySet<string> = new Set([
    'agent/tagged-error-channel',
    'plugin/no-bare-error-value',
    'plugin/tagged-errors',
    'agent/independent-query-errors',
    'plugin/no-or-grouped-query-states',
  ])

  /** A repo whose base holds `files`, with neverthrow linked in and query-core's results declared. */
  const pairedRepo = (
    files: Readonly<Record<string, string>> = {},
  ): { readonly root: string; readonly base: string } => {
    const repo = commitRepo({
      ...files,
      '.gitignore': 'node_modules\n',
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
        },
        include: ['src'],
      }),
      // TanStack's query results as query-core declares them.
      'src/queries.d.ts': [
        "declare module '@tanstack/query-core' {",
        '  export interface QueryObserverBaseResult<TData> { data: TData | undefined; error: Error | null; isError: boolean }',
        '}',
        "type QueryResult<TData> = import('@tanstack/query-core').QueryObserverBaseResult<TData>",
        'declare const useFuses: () => QueryResult<number>',
        'declare const useKind: () => QueryResult<string>',
        'declare const useResource: () => QueryResult<string>',
        '',
      ].join('\n'),
    })
    mkdirSync(join(repo.root, 'node_modules'))
    symlinkSync(
      realpathSync(join(packageDir, 'node_modules', 'neverthrow')),
      join(repo.root, 'node_modules', 'neverthrow'),
    )
    return repo
  }

  const pairedIn = (
    found: ReadonlyArray<{
      readonly path: string
      readonly rule: string
      readonly line: number
    }>,
  ): ReadonlyArray<string> =>
    found
      .filter((finding) => PAIRED_RULES.has(finding.rule))
      .map((finding) => `${finding.path}:${finding.line} ${finding.rule}`)
      .toSorted()

  it("keeps the typed rule's finding on each fault, and the plugin's where the typed rule is silent", () => {
    const { root, base } = pairedRepo()
    write(root, {
      'src/parseYears.ts': [
        "import { err, errAsync, fromPromise } from 'neverthrow'",
        "export const parseYears = () => err(new Error('not a whole number'))",
        "export const parseLater = () => errAsync(new Error('not a whole number'))",
        'export const loadYears = (load: () => Promise<number>) => fromPromise(load(), (cause) => (cause instanceof Error ? cause : new Error(String(cause))))',
        "export const loadText = (load: () => Promise<number>) => fromPromise(load(), () => 'load failed')",
        "export const usedUp = (load: () => Promise<number>) => [err(new Error('a')).isErr(), fromPromise(load(), (cause) => cause)] as const",
        "class LoadError extends Error { readonly _tag = 'LoadError' as const }",
        "export const loadCast = (load: () => Promise<number>) => fromPromise(load(), (cause) => (cause === null ? 'none' : (new Error('x') as LoadError)))",
        'export const usedLater = () =>',
        '  errAsync(',
        "    new Error('b'),",
        '  ).isErr()',
        '',
      ].join('\n'),
      'src/Chain.tsx': [
        'export const chainProbe = () => {',
        '  const fuses = useFuses()',
        '  const kind = useKind()',
        '  const { isError: isResourceError } = useResource()',
        "  if (fuses.isError || kind.isError || isResourceError) return 'failed'",
        '  const plainPair = fuses.error || kind.error',
        "  return plainPair && (isResourceError || kind.isError) ? 'partly' : null",
        '}',
        '',
      ].join('\n'),
    })

    expect(pairedIn(runCli(root, base).findings)).toEqual(
      [
        'src/Chain.tsx:5 agent/independent-query-errors',
        'src/Chain.tsx:6 plugin/no-or-grouped-query-states',
        'src/Chain.tsx:7 agent/independent-query-errors',
        'src/parseYears.ts:2 agent/tagged-error-channel',
        'src/parseYears.ts:3 agent/tagged-error-channel',
        'src/parseYears.ts:4 agent/tagged-error-channel',
        'src/parseYears.ts:5 agent/tagged-error-channel',
        // A used-up err, which the typed rule leaves to the bare Error's plugin, beside an unknown mapper.
        'src/parseYears.ts:6 agent/tagged-error-channel',
        'src/parseYears.ts:6 plugin/no-bare-error-value',
        // A bare Error under as is another fault than the string the typed rule names.
        'src/parseYears.ts:8 agent/tagged-error-channel',
        'src/parseYears.ts:8 plugin/no-bare-error-value',
        'src/parseYears.ts:11 plugin/no-bare-error-value',
      ].toSorted(),
    )
  })

  it("reports a bare Error added inside a mapper whose first line the change leaves alone, the plugin's", () => {
    const before = [
      "import { fromPromise } from 'neverthrow'",
      "class LoadError extends Error { readonly _tag = 'LoadError' as const }",
      'export const load = (read: () => Promise<number>) =>',
      '  fromPromise(read(), (cause) => {',
      '    if (cause === null) return new LoadError()',
      '    return new LoadError()',
      '  })',
      '',
    ]
    const { root, base } = pairedRepo({ 'src/load.ts': before.join('\n') })
    write(root, {
      'src/load.ts': before
        .toSpliced(4, 1, "    if (cause === null) return new Error('none')")
        .join('\n'),
    })

    expect(pairedIn(runCli(root, base).findings)).toEqual([
      'src/load.ts:5 plugin/no-bare-error-value',
    ])
  })

  it("reports a plain pair added to a chain whose first line the change leaves alone, the plugin's", () => {
    const before = [
      'export const chainProbe = () => {',
      '  const fuses = useFuses()',
      '  const kind = useKind()',
      '  const { isError: isResourceError } = useResource()',
      '  const failed =',
      '    isResourceError ||',
      '    fuses.isError',
      "  return failed ? 'failed' : null",
      '}',
      '',
    ]
    const { root, base } = pairedRepo({ 'src/Chain.tsx': before.join('\n') })
    write(root, {
      'src/Chain.tsx': before
        .toSpliced(6, 1, '    (fuses.isError || kind.isError)')
        .join('\n'),
    })

    expect(pairedIn(runCli(root, base).findings)).toEqual([
      'src/Chain.tsx:7 plugin/no-or-grouped-query-states',
    ])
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
    // The printed command reads its settings from the run's settings folder, which stays for it.
    const kept = dirname(
      /--config-path=(\S+)/u.exec(fixes[0]?.command ?? '')?.[1] ?? '',
    )
    expect(kept).toMatch(/agent-lint-config-[^/]+$/u)
    rmSync(kept, { recursive: true, force: true })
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
      [join(packageDir, 'src', 'cli.ts'), '--base', base, '--json'],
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

describe('the file-length limit of the root biome.jsonc', () => {
  /** A file of `count` lines, each one statement, so that every line counts. */
  const linesOfCode = (count: number): string =>
    Array.from(
      { length: count },
      (_, index) => `export const VALUE_${index} = ${index}\n`,
    ).join('')
  const ADDED_LINE = 'export const ADDED = 1\n'
  const lengthFindings = (report: Report): ReadonlyArray<string> =>
    report.findings
      .filter(
        (finding) => finding.rule === 'lint/style/noExcessiveLinesPerFile',
      )
      .map((finding) => finding.path)

  it('reports a source file the change takes past the limit, once', () => {
    const { root, base } = commitRepo({ 'src/long.ts': linesOfCode(3094) })
    write(root, { 'src/long.ts': linesOfCode(3094) + ADDED_LINE })

    const { report, status } = runCliWithStatus(root, base)

    expect(lengthFindings(report)).toEqual(['src/long.ts'])
    expect(status).toBe(1)
  })

  it('reports nothing for a test file the change takes past the limit', () => {
    const { root, base } = commitRepo({
      'src/long.test.ts': linesOfCode(3094),
    })
    write(root, { 'src/long.test.ts': linesOfCode(3094) + ADDED_LINE })

    expect(lengthFindings(runCli(root, base))).toEqual([])
  })

  it('reports nothing for a file that stays under the limit', () => {
    const { root, base } = commitRepo({ 'src/short.ts': linesOfCode(3092) })
    write(root, { 'src/short.ts': linesOfCode(3092) + ADDED_LINE })

    const { report, status } = runCliWithStatus(root, base)

    expect(lengthFindings(report)).toEqual([])
    expect(status).toBe(0)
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

  it('names the finding that was already there by its place and rule in the text report', () => {
    const { root, base } = commitRepo({
      'src/loose.ts':
        'declare const flag: boolean\nexport const loose: any = "one"\n',
    })
    write(root, {
      'src/loose.ts':
        'declare const flag: boolean\nexport const looser: any = flag ? "a" : flag ? "b" : "c"\n',
    })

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
      ],
      { encoding: 'utf8' },
    )

    const lines = run.stdout.split('\n')
    expect(lines.slice(1, 3)).toEqual([
      '1 finding(s) on the changed lines were already there before the change and are not counted:',
      `  src/loose.ts:2  ${ANY}`,
    ])
    expect(lines[0]).toMatch(/^agent-lint: 1 new problem\(s\) in 1 file\(s\)/u)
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

describe('a reason that a change removes or changes', () => {
  const TAILWIND = 'agent/no-arbitrary-tailwind'
  const CN =
    'export const cn = (...classes: ReadonlyArray<string | false>): string => classes.filter(Boolean).join(" ")\n'
  const IMPORT = "import { cn } from './cn'"
  const REASON = "// 13px: the exported badge's exact width"
  const BADGE = "export const badge = cn('flex', 'w-[13px]')"
  const TSX_CONFIG = JSON.stringify({
    compilerOptions: {
      strict: true,
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
    },
    include: ['src'],
  })
  const textOf = (lines: ReadonlyArray<string>): string =>
    `${lines.join('\n')}\n`

  /** Runs a change from `before` to `after`, both in `src/badge.ts` unless `paths` say otherwise, after any `moves`. */
  const change = (
    before: Readonly<Record<string, ReadonlyArray<string>>>,
    after: Readonly<Record<string, ReadonlyArray<string>>>,
    moves: ReadonlyArray<readonly [string, string]> = [],
  ) => {
    const { root, base } = commitRepo({
      'tsconfig.json': TSX_CONFIG,
      'src/cn.ts': CN,
      ...Object.fromEntries(
        Object.entries(before).map(([path, lines]) => [path, textOf(lines)]),
      ),
    })
    for (const [from, to] of moves) git(root, ['mv', from, to])
    write(
      root,
      Object.fromEntries(
        Object.entries(after).map(([path, lines]) => [path, textOf(lines)]),
      ),
    )
    const { report, status } = runCliWithStatus(root, base)
    const flaggedValue = (message: string): string =>
      message.slice(1, message.indexOf('`', 1))
    return {
      errors: report.errors,
      status,
      found: report.findings
        .filter((f) => f.rule === TAILWIND)
        .map((f) => [f.path, f.line, flaggedValue(f.message), f.reason]),
      preExisting: report.preExisting
        .filter((f) => f.rule === TAILWIND)
        .map((f) => [f.path, f.line]),
      notes: report.findings.flatMap((f) =>
        f.note === undefined ? [] : [f.note],
      ),
    }
  }
  const badge = (before: ReadonlyArray<string>, after: ReadonlyArray<string>) =>
    change({ 'src/badge.ts': before }, { 'src/badge.ts': after })
  const UNTOUCHED = 'new-on-untouched-line'

  it('reports an old value once when the reason above it is removed, saying what happened', () => {
    const result = badge(
      [IMPORT, "export const other = cn('h-[40px]')", REASON, BADGE],
      [IMPORT, "export const other = cn('h-[40px]')", BADGE],
    )
    expect(result.errors).toEqual([])
    expect(result.found).toEqual([['src/badge.ts', 3, 'w-[13px]', UNTOUCHED]])
    expect(result.notes).toEqual([
      'this line did not change, but at the base it had no such problem: another edit of the change caused it, such as a removed or changed comment',
    ])
    expect(result.status).toBe(1)
  })

  it('reports an old value once when its reason is edited to name another value', () => {
    const result = badge(
      [IMPORT, "export const other = cn('h-[40px]')", REASON, BADGE],
      [
        IMPORT,
        "export const other = cn('h-[40px]')",
        "// 14px: the exported badge's exact width",
        BADGE,
      ],
    )
    expect(result.found).toEqual([['src/badge.ts', 4, 'w-[13px]', UNTOUCHED]])
    expect(result.status).toBe(1)
  })

  it('reports a value whose reason above the opening tag, three lines up, is removed', () => {
    const card = (hasReason: boolean) => [
      'export const Card = () => (',
      '  <div>',
      ...(hasReason
        ? ["    {/* 13px: the exported badge's exact width */}"]
        : []),
      '    <img',
      '      alt="badge"',
      '      src="/badge.png"',
      "      className='w-[13px]'",
      '    />',
      '  </div>',
      ')',
    ]
    const result = change(
      { 'src/card.tsx': card(true) },
      { 'src/card.tsx': card(false) },
    )
    expect(result.found).toEqual([['src/card.tsx', 6, 'w-[13px]', UNTOUCHED]])
  })

  it('reports the one of two equal values that lost its reason', () => {
    const pair = (secondHasReason: boolean) => [
      IMPORT,
      REASON,
      "export const first = cn('w-[13px]')",
      "export const middle = 'flex'",
      ...(secondHasReason ? [REASON] : []),
      "export const second = cn('w-[13px]')",
    ]
    expect(badge(pair(true), pair(false)).found).toEqual([
      ['src/badge.ts', 5, 'w-[13px]', UNTOUCHED],
    ])
  })

  it('reports a value whose reason is removed in a file renamed by the same change', () => {
    const KEPT = Array.from(
      { length: 10 },
      (_, line) => `export const kept${line} = ${line}`,
    )
    const result = change(
      { 'src/badge.ts': [IMPORT, ...KEPT, REASON, BADGE] },
      { 'src/moved.ts': [IMPORT, ...KEPT, BADGE] },
      [['src/badge.ts', 'src/moved.ts']],
    )
    expect(result.found).toEqual([['src/moved.ts', 12, 'w-[13px]', UNTOUCHED]])
  })

  it('reports nothing for an old unexplained value below an unrelated deletion', () => {
    const result = badge(
      [IMPORT, "export const gone = 'flex'", BADGE],
      [IMPORT, BADGE],
    )
    expect(result.found).toEqual([])
    expect(result.status).toBe(0)
  })

  it('reports a wrapper hook whose reason on the declaration is removed', () => {
    const hook = (hasReason: boolean) => [
      "import { useQuery } from '@tanstack/react-query'",
      'declare const options: { readonly queryKey: ReadonlyArray<string> }',
      ...(hasReason
        ? ['// Every caller must share the retry setting of the session.']
        : []),
      'export const useThing = () => {',
      '  return useQuery(options)',
      '}',
    ]
    const { root, base } = commitRepo({
      'tsconfig.json': TSX_CONFIG,
      'src/thing.ts': textOf(hook(true)),
    })
    write(root, { 'src/thing.ts': textOf(hook(false)) })
    const { report } = runCliWithStatus(root, base)
    expect(
      report.findings
        .filter((f) => f.rule === 'agent/no-wrapper-query-hook')
        .map((f) => [f.line, f.reason]),
    ).toEqual([[4, UNTOUCHED]])
  })

  describe('gives what it gave before', () => {
    it('for a reason added above an old value: nothing', () => {
      expect(badge([IMPORT, BADGE], [IMPORT, REASON, BADGE]).found).toEqual([])
    })

    it('for a same-line reason removed: the value on its changed line', () => {
      expect(
        badge([IMPORT, `${BADGE} ${REASON}`], [IMPORT, BADGE]).found,
      ).toEqual([['src/badge.ts', 2, 'w-[13px]', 'changed-line']])
    })

    it('for a value added beside an explained one: the new value only', () => {
      expect(
        badge(
          [IMPORT, REASON, BADGE],
          [
            IMPORT,
            REASON,
            "export const badge = cn('flex', 'w-[13px] h-[14px]')",
          ],
        ).found,
      ).toEqual([['src/badge.ts', 3, 'h-[14px]', 'changed-line']])
    })

    it('for an explained value moved with its comment: nothing', () => {
      const LINES = [
        'export const a = 1',
        'export const b = 2',
        'export const c = 3',
      ]
      expect(
        badge(
          [IMPORT, REASON, BADGE, ...LINES],
          [IMPORT, ...LINES, REASON, BADGE],
        ).found,
      ).toEqual([])
    })

    it('for an unexplained value moved: the value on its inserted line', () => {
      const LINES = [
        'export const a = 1',
        'export const b = 2',
        'export const c = 3',
      ]
      expect(
        badge([IMPORT, BADGE, ...LINES], [IMPORT, ...LINES, BADGE]).found,
      ).toEqual([['src/badge.ts', 5, 'w-[13px]', 'changed-line']])
    })

    it('for a class put before two old unexplained values: both', () => {
      expect(
        badge(
          [IMPORT, "export const badge = cn('w-[13px] h-[14px]')"],
          [IMPORT, "export const badge = cn('p-2 w-[13px] h-[14px]')"],
        ).found,
      ).toEqual([
        ['src/badge.ts', 2, 'w-[13px]', 'changed-line'],
        ['src/badge.ts', 2, 'h-[14px]', 'changed-line'],
      ])
    })

    it('for a third value appended after two old ones: the third, the two listed as there before', () => {
      const result = badge(
        [IMPORT, "export const badge = cn('w-[13px] h-[14px]')"],
        [IMPORT, "export const badge = cn('w-[13px] h-[14px] p-[15px]')"],
      )
      expect(result.found).toEqual([
        ['src/badge.ts', 2, 'p-[15px]', 'changed-line'],
      ])
      expect(result.preExisting).toEqual([
        ['src/badge.ts', 2],
        ['src/badge.ts', 2],
      ])
    })

    it('for a reason moved from above to the same line: nothing', () => {
      expect(
        badge([IMPORT, REASON, BADGE], [IMPORT, `${BADGE} ${REASON}`]).found,
      ).toEqual([])
    })
  })
})

describe('a component with more than ten props', () => {
  const RULE = 'agent/max-component-props'
  const CONFIG = JSON.stringify({
    compilerOptions: {
      strict: true,
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
    },
    include: ['src'],
  })
  const names = (count: number): ReadonlyArray<string> =>
    Array.from({ length: count }, (_, index) => `p${index + 1}`)
  /** A component whose props, one to a line, start on its second line. */
  const component = (
    name: string,
    props: ReadonlyArray<string>,
  ): ReadonlyArray<string> => [
    `export const ${name} = (props: {`,
    ...props.map((prop) => `  ${prop}: string`),
    `}) => <div>{props.${props[0]}}</div>`,
  ]
  const OTHER = [
    'export const a = 1',
    'export const b = 2',
    'export const c = 3',
  ]

  /** Runs a change of `src/Card.tsx` from `before` to `after`: this rule's findings and their reasons. */
  const change = (
    before: ReadonlyArray<string>,
    after: ReadonlyArray<string>,
  ) => {
    const { root, base } = commitRepo({
      'tsconfig.json': CONFIG,
      'src/Card.tsx': `${before.join('\n')}\n`,
    })
    write(root, { 'src/Card.tsx': `${after.join('\n')}\n` })
    return runCli(root, base)
      .findings.filter((f) => f.rule === RULE)
      .map((f) => [f.line, f.reason])
  }

  it('reports the eleventh prop added to a component of ten, once', () => {
    expect(
      change(component('Card', names(10)), component('Card', names(11))),
    ).toEqual([[12, 'changed-line']])
  })

  it('reports the two props that take a component of nine past ten, once', () => {
    expect(
      change(component('Card', names(9)), component('Card', names(11))),
    ).toEqual([[12, 'changed-line']])
  })

  it('reports nothing for a prop added to a component already past ten', () => {
    expect(
      change(component('Card', names(25)), component('Card', names(26))),
    ).toEqual([])
    expect(
      change(component('Card', names(37)), component('Card', names(38))),
    ).toEqual([])
  })

  it('reports only the component the change takes past ten, beside one already past it', () => {
    expect(
      change(
        [...component('Card', names(25)), ...component('Badge', names(10))],
        [...component('Card', names(26)), ...component('Badge', names(11))],
      ),
    ).toEqual([[40, 'changed-line']])
  })

  it('reports the prop added to a renamed component already past ten: a new name is a new component', () => {
    expect(
      change(component('Card', names(25)), component('Tile', names(26))),
    ).toEqual([[27, 'changed-line']])
  })

  it('reports nothing for a component already past ten that is only renamed', () => {
    expect(
      change(component('Card', names(25)), component('Tile', names(25))),
    ).toEqual([])
  })

  it('reports nothing for a component cut from twelve props to eight', () => {
    expect(
      change(component('Card', names(12)), component('Card', names(8))),
    ).toEqual([])
  })

  it('reports nothing for a prop removed or renamed', () => {
    const props = names(37)
    expect(
      change(
        component('Card', props),
        component(
          'Card',
          props.filter((prop) => prop !== 'p5'),
        ),
      ),
    ).toEqual([])
    expect(
      change(
        component('Card', props),
        component(
          'Card',
          props.map((prop) => (prop === 'p20' ? 'title' : prop)),
        ),
      ),
    ).toEqual([])
  })

  it('reports nothing for an untouched component of 37', () => {
    const card = component('Card', names(37))
    expect(change(card, ['export const before = 1', ...card])).toEqual([])
  })

  it('reports the prop pushed to eleventh by one added in the middle, once', () => {
    const props = names(10)
    expect(
      change(
        component('Card', props),
        component('Card', [...props.slice(0, 5), 'added', ...props.slice(5)]),
      ),
    ).toEqual([[12, 'new-on-untouched-line']])
  })

  it('reports a new component of twelve props twice', () => {
    expect(change(OTHER, [...OTHER, ...component('Card', names(12))])).toEqual([
      [15, 'changed-line'],
      [16, 'changed-line'],
    ])
  })

  it('reports nothing for a component the diff shows still while shorter code moves past it', () => {
    const card = component('Card', names(12))
    expect(change([...card, ...OTHER], [...OTHER, ...card])).toEqual([])
  })

  it('reports nothing for a component of twelve the diff shows as moved', () => {
    const card = component('Card', names(12))
    const block = [
      'export const block = {',
      ...names(20).map((name, index) => `  ${name}: ${index},`),
      '}',
    ]
    expect(change([...card, ...block], [...block, ...card])).toEqual([])
  })
})

describe('a file that exports more than one component', () => {
  const RULE = 'agent/one-exported-component'
  const CONFIG = JSON.stringify({
    compilerOptions: {
      strict: true,
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
    },
    include: ['src'],
  })
  const CARD = 'export const Card = () => <div />'
  const BADGE = 'const Badge = () => <span />'
  const CHIP = 'const Chip = () => <b />'
  const THREE = [CARD, `export ${BADGE}`, `export ${CHIP}`]

  /** Commits `before`, writes `after` over it: this rule's findings, with their paths, lines and reasons. */
  const change = (
    before: Readonly<Record<string, ReadonlyArray<string>>>,
    after: Readonly<Record<string, ReadonlyArray<string>>>,
  ) => {
    const text = (files: Readonly<Record<string, ReadonlyArray<string>>>) =>
      Object.fromEntries(
        Object.entries(files).map(([path, lines]) => [
          path,
          `${lines.join('\n')}\n`,
        ]),
      )
    const { root, base } = commitRepo({
      'tsconfig.json': CONFIG,
      ...text(before),
    })
    write(root, text(after))
    return runCli(root, base)
      .findings.filter((f) => f.rule === RULE)
      .map((f) => [f.path, f.line, f.reason])
  }

  it('reports a second exported component added to a file with one, at the new one', () => {
    expect(
      change(
        { 'src/Card.tsx': [CARD] },
        { 'src/Card.tsx': [CARD, `export ${BADGE}`] },
      ),
    ).toEqual([['src/Card.tsx', 2, 'changed-line']])
  })

  it('reports a second exported component added to a file whose base has a disable comment', () => {
    const directive =
      '// eslint-disable-next-line agent/no-vague-names -- the label is the product name'
    expect(
      change(
        { 'src/Card.tsx': [directive, CARD] },
        { 'src/Card.tsx': [directive, CARD, `export ${BADGE}`] },
      ),
    ).toEqual([['src/Card.tsx', 3, 'changed-line']])
  })

  it('reports nothing for a file whose base exported two under a blanket disable comment, when a change edits another line', () => {
    const before = [
      '/* eslint-disable */',
      CARD,
      `export ${BADGE}`,
      'export const gap = 1',
    ]
    expect(
      change(
        { 'src/Card.tsx': before },
        { 'src/Card.tsx': [...before.slice(0, 3), 'export const gap = 2'] },
      ),
    ).toEqual([])
    expect(
      change(
        { 'src/Card.tsx': before },
        { 'src/Card.tsx': [...before.slice(1, 3), 'export const gap = 2'] },
      ),
    ).toEqual([])
  })

  it('reports nothing for an unexported helper component added', () => {
    expect(
      change({ 'src/Card.tsx': [CARD] }, { 'src/Card.tsx': [BADGE, CARD] }),
    ).toEqual([])
  })

  it('reports export put on an internal component below the first', () => {
    expect(
      change(
        { 'src/Card.tsx': [CARD, BADGE] },
        { 'src/Card.tsx': [CARD, `export ${BADGE}`] },
      ),
    ).toEqual([['src/Card.tsx', 2, 'changed-line']])
  })

  it('reports export put on the first component, at it, when the base exported the second', () => {
    const card = 'const Card = () => <div />'
    expect(
      change(
        { 'src/Card.tsx': [card, `export ${BADGE}`] },
        { 'src/Card.tsx': [`export ${card}`, `export ${BADGE}`] },
      ),
    ).toEqual([['src/Card.tsx', 1, 'changed-line']])
  })

  it('reports a second exported component added above the one the base exported, at the new one', () => {
    expect(
      change(
        { 'src/Card.tsx': ['export const gap = 1', CARD] },
        { 'src/Card.tsx': [`export ${BADGE}`, 'export const gap = 1', CARD] },
      ),
    ).toEqual([['src/Card.tsx', 1, 'changed-line']])
  })

  it('reports nothing for two exported components the change only moves, in either order', () => {
    const gap = ['export const gap = 1', 'export const more = 2']
    const card = ['export const Card = () => (', '  <div />', ')']
    const badge = ['export const Badge = () => (', '  <span />', ')']
    expect(
      change(
        { 'src/Card.tsx': [...card, ...gap, ...badge] },
        { 'src/Card.tsx': [...badge, ...gap, ...card] },
      ),
    ).toEqual([])
    expect(
      change(
        { 'src/Card.tsx': [...card, ...badge, ...gap] },
        { 'src/Card.tsx': [...card, ...gap, ...badge] },
      ),
    ).toEqual([])
  })

  it('reports a third exported component added to a file that exports two, at the third', () => {
    expect(
      change(
        { 'src/Card.tsx': [CARD, `export ${BADGE}`, 'export const gap = 1'] },
        {
          'src/Card.tsx': [
            CARD,
            `export ${BADGE}`,
            'export const gap = 1',
            `export ${CHIP}`,
          ],
        },
      ),
    ).toEqual([['src/Card.tsx', 4, 'changed-line']])
  })

  describe('a compound component exported by aliases', () => {
    const part = (name: string, tag: string) => [
      `const Part${name} = forwardRef<HTMLElement>((_props, ref) => (`,
      `  <${tag} ref={ref} />`,
      '))',
    ]
    const parts = (names: ReadonlyArray<string>) => [
      "import { forwardRef } from 'react'",
      ...part('Root', 'div'),
      ...part('Image', 'img'),
      ...part('Fallback', 'span'),
      ...(names.includes('Loading') ? part('Loading', 'b') : []),
      'const Root = PartRoot',
      'const Image = PartImage',
      'const Fallback = PartFallback',
      ...(names.includes('Loading') ? ['const Loading = PartLoading'] : []),
    ]

    it('reports nothing when the change removes a part and its own names from the export list', () => {
      expect(
        change(
          {
            'src/Parts.tsx': [
              ...parts(['Loading']),
              'export {',
              '  PartRoot,',
              '  PartImage,',
              '  PartFallback,',
              '  PartLoading,',
              '  Root,',
              '  Image,',
              '  Fallback,',
              '  Loading,',
              '}',
            ],
          },
          {
            'src/Parts.tsx': [...parts([]), 'export { Fallback, Image, Root }'],
          },
        ),
      ).toEqual([])
    })

    it('reports nothing when the change leaves the export list alone', () => {
      const exports = 'export { Fallback, Image, Root }'
      expect(
        change(
          { 'src/Parts.tsx': ['export const gap = 1', ...parts([]), exports] },
          { 'src/Parts.tsx': [...parts([]), exports] },
        ),
      ).toEqual([])
    })
  })

  it('reports a new file with three exported components twice', () => {
    expect(
      change(
        { 'src/other.ts': ['export const a = 1'] },
        { 'src/Card.tsx': THREE },
      ),
    ).toEqual([
      ['src/Card.tsx', 2, 'changed-line'],
      ['src/Card.tsx', 3, 'changed-line'],
    ])
  })

  it('reports nothing for an untouched file with three, nor for another edit in it', () => {
    const before = {
      'src/Card.tsx': THREE,
      'src/other.ts': ['export const a = 1'],
    }
    expect(
      change(before, { ...before, 'src/other.ts': ['export const a = 2'] }),
    ).toEqual([])
    expect(
      change(before, {
        ...before,
        'src/Card.tsx': ['const gap = 1', ...THREE],
      }),
    ).toEqual([])
  })

  it('reports nothing for an export removed', () => {
    expect(
      change(
        { 'src/Card.tsx': THREE },
        { 'src/Card.tsx': [CARD, BADGE, `export ${CHIP}`] },
      ),
    ).toEqual([])
  })

  it('reports nothing when the first of three loses its export or its name', () => {
    expect(
      change(
        { 'src/Card.tsx': THREE },
        { 'src/Card.tsx': [CARD.replace('export ', ''), ...THREE.slice(1)] },
      ),
    ).toEqual([])
    expect(
      change(
        { 'src/Card.tsx': THREE },
        { 'src/Card.tsx': [CARD.replace('Card', 'Box'), ...THREE.slice(1)] },
      ),
    ).toEqual([])
  })

  it('reports nothing for a re-export line added to a barrel file', () => {
    expect(
      change(
        {
          'src/Card.tsx': [CARD],
          'src/index.tsx': ["export { Card } from './Card'"],
        },
        {
          'src/Card.tsx': [CARD],
          'src/Badge.tsx': [`export ${BADGE}`],
          'src/index.tsx': [
            "export { Card } from './Card'",
            "export { Badge } from './Badge'",
          ],
        },
      ),
    ).toEqual([])
  })
})

describe('a use of a deprecated API', () => {
  const RULE = '@typescript-eslint/no-deprecated'
  const BASE = {
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
      },
      include: ['src'],
    }),
    'src/walletKit.d.ts': [
      "declare module 'wallet-kit' {",
      '  /** @deprecated use `useConnection` instead */',
      '  export const useAccount: () => string',
      '  export const useConnection: () => string',
      '  export type ConnectResult = {',
      '    /** @deprecated use `mutate` instead */',
      '    readonly connect: () => void',
      '    readonly mutate: () => void',
      '  }',
      '  export const useConnect: () => ConnectResult',
      '}',
      '',
    ].join('\n'),
    'src/legacy.ts': [
      '/** @deprecated Use `formatName` instead. */',
      'export const formatOldName = (name: string): string => name',
      'export const formatName = (name: string): string => name',
      '',
    ].join('\n'),
    'src/existing.ts': [
      "import { useAccount } from 'wallet-kit'",
      'export const useFirst = () => useAccount()',
      '',
    ].join('\n'),
  }

  /** Commits BASE, writes `after` over it: the findings, with their paths, lines, rules and messages. */
  const change = (after: Readonly<Record<string, string>>) => {
    const { root, base } = commitRepo(BASE)
    write(root, after)
    return runCli(root, base).findings.map((f) => [
      f.path,
      f.line,
      f.rule,
      f.message,
    ])
  }

  it("reports a call added of a library's deprecated function once, with the library's note", () => {
    expect(
      change({
        'src/added.ts':
          "import { useAccount } from 'wallet-kit'\nexport const useAdded = (): string => useAccount()\n",
      }),
    ).toEqual([
      [
        'src/added.ts',
        2,
        RULE,
        '`useAccount` is deprecated. use `useConnection` instead',
      ],
    ])
  })

  it('reports no call already there on a line the change leaves alone', () => {
    expect(
      change({
        'src/existing.ts': `${BASE['src/existing.ts']}export const SECOND = 2\n`,
      }),
    ).toEqual([])
  })

  it('reports a use added of what our own code marks deprecated, with its note', () => {
    expect(
      change({
        'src/added.ts':
          "import { formatOldName } from './legacy.ts'\nexport const shown = formatOldName('a')\n",
      }),
    ).toEqual([
      [
        'src/added.ts',
        2,
        RULE,
        '`formatOldName` is deprecated. Use `formatName` instead.',
      ],
    ])
  })

  it('reports nothing for a use added in a test file', () => {
    expect(
      change({
        'src/added.test.ts':
          "import { formatOldName } from './legacy.ts'\nexport const shown = formatOldName('a')\n",
      }),
    ).toEqual([])
  })

  it('leaves a deprecated name imported and never used to the unused-import rule', () => {
    expect(
      change({
        'src/added.ts':
          "import { useAccount } from 'wallet-kit'\nexport const ADDED = 1\n",
      }),
    ).toEqual([
      [
        'src/added.ts',
        1,
        'lint/correctness/noUnusedImports',
        'This import is unused.',
      ],
    ])
  })

  it('reports a deprecated property where it is destructured or read, not where its local name is used', () => {
    expect(
      change({
        'src/added.ts': [
          "import { useConnect } from 'wallet-kit'",
          'export const useJoin = () => {',
          '  const { connect } = useConnect()',
          '  return connect',
          '}',
          'export const useCall = (): void => useConnect().connect()',
          '',
        ].join('\n'),
      }),
    ).toEqual([
      [
        'src/added.ts',
        3,
        RULE,
        '`connect` is deprecated. use `mutate` instead',
      ],
      [
        'src/added.ts',
        6,
        RULE,
        '`connect` is deprecated. use `mutate` instead',
      ],
    ])
  })
})

describe("the query client's new methods on a client the file makes", () => {
  it("reports options written in place in query and infiniteQuery, and leaves fetchQuery to TanStack's rule", () => {
    const { root, base } = commitRepo({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
        },
        include: ['src'],
      }),
      'src/tanstack.d.ts': [
        "declare module '@tanstack/query-core' {",
        '  export class QueryClient {',
        '    query(options: object): Promise<unknown>',
        '    infiniteQuery(options: object): Promise<unknown>',
        '    fetchQuery(options: object): Promise<unknown>',
        '  }',
        '}',
        "declare module '@tanstack/react-query' {",
        "  export const useQueryClient: () => import('@tanstack/query-core').QueryClient",
        '}',
        '',
      ].join('\n'),
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, {
      'src/useWarm.ts': [
        "import { useQueryClient } from '@tanstack/react-query'",
        'export const useWarm = () => {',
        '  const queryClient = useQueryClient()',
        '  return [',
        "    () => queryClient.query({ queryKey: ['a'], queryFn: () => 1 }),",
        "    () => queryClient.infiniteQuery({ queryKey: ['b'], queryFn: () => 1 }),",
        "    () => queryClient.fetchQuery({ queryKey: ['c'], queryFn: () => 1 }),",
        '  ] as const',
        '}',
        '',
      ].join('\n'),
    })
    const optionRules = new Set([
      'agent/client-query-options',
      '@tanstack/query/prefer-query-options',
    ])
    expect(
      runCli(root, base)
        .findings.filter((f) => optionRules.has(f.rule))
        .map((f) => [f.line, f.rule]),
    ).toEqual([
      [5, 'agent/client-query-options'],
      [6, 'agent/client-query-options'],
      [7, '@tanstack/query/prefer-query-options'],
    ])
  })
})

describe('a Result flow of three or more steps, chained or nested', () => {
  const DECLARATIONS = [
    "import { ok, Result, type ResultAsync } from 'neverthrow'",
    'declare const a: Result<number, Error>',
    'declare const b: (value: number) => Result<number, Error>',
    'declare const c: (value: number) => Result<number, Error>',
    'declare const later: (value: number) => ResultAsync<number, Error>',
  ]

  /** The lines the flow rule reports when `lines` are added after the declarations in `path`. */
  const flowFindings = (
    lines: ReadonlyArray<string>,
    path = 'src/flow.ts',
  ): ReadonlyArray<number> => {
    const { root, base } = commitRepo({
      'src/flow.ts': `${DECLARATIONS.join('\n')}\n`,
    })
    write(root, { [path]: [...DECLARATIONS, ...lines, ''].join('\n') })
    return runCli(root, base)
      .findings.filter((f) => f.rule === 'plugin/long-and-then-chain')
      .map((f) => f.line)
  }

  it('reports a flow of three steps, two of them nested in returned chains, once at its outer chain', () => {
    expect(
      flowFindings([
        'export const flow = a.andThen((x) => b(x).andThen((y) => c(y).andThen(b)))',
      ]),
    ).toEqual([6])
  })

  it('reports andThen, then asyncAndThen, then andThen', () => {
    expect(
      flowFindings([
        'export const flow = a.andThen(b).asyncAndThen(later).andThen(later)',
      ]),
    ).toEqual([6])
  })

  it('reports nothing for such a flow on a line the change leaves alone', () => {
    const flow = [
      'export const flow = a.andThen((x) => b(x).andThen((y) => c(y).andThen(b)))',
    ]
    const { root, base } = commitRepo({
      'src/flow.ts': [...DECLARATIONS, ...flow, ''].join('\n'),
    })
    write(root, {
      'src/flow.ts': [
        ...DECLARATIONS,
        ...flow,
        'export const added = 1',
        '',
      ].join('\n'),
    })
    expect(
      runCli(root, base).findings.filter(
        (f) => f.rule === 'plugin/long-and-then-chain',
      ),
    ).toEqual([])
  })

  it.each([
    [
      'two steps nested',
      'export const flow = a.andThen((x) => b(x).andThen((y) => c(y)))',
    ],
    [
      'three steps of which one is andThrough',
      'export const flow = a.andThen(b).andThrough(c).andThen(b)',
    ],
    [
      'an andThen inside a map callback within a step',
      'export const flow = a.andThen((x) => ok(x).map((y) => b(y).andThen(c))).andThen(b)',
    ],
  ])('reports nothing for %s', (_, line) => {
    expect(flowFindings([line])).toEqual([])
  })

  it('reports nothing in a test file', () => {
    expect(
      flowFindings(
        [
          'export const flow = a.andThen((x) => b(x).andThen((y) => c(y).andThen(b)))',
        ],
        'src/flow.test.ts',
      ),
    ).toEqual([])
  })
})

describe('a write chained after a mutation that writes', () => {
  const RULE = 'agent/no-chained-mutation-writes'
  const BASE = {
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
        jsx: 'react-jsx',
      },
      include: ['src'],
    }),
    'src/libraries.d.ts': [
      "declare module '@tanstack/react-query' {",
      '  export type Mutation = {',
      '    mutate(variables?: unknown, options?: object): void',
      '    mutateAsync(variables?: unknown): Promise<string>',
      '  }',
      '  export const useMutation: (options: object) => Mutation',
      '}',
      "declare module 'wallet-kit' {",
      "  export const useRemoteWrite: () => import('@tanstack/react-query').Mutation",
      '  export const readPrice: () => Promise<bigint>',
      '}',
      '',
    ].join('\n'),
    'src/transactions.ts': [
      'declare const transactionManager: {',
      '  startTransaction(intent: unknown): Promise<string>',
      '}',
      'export const sendApproval = () =>',
      "  transactionManager.startTransaction({ kind: 'approve' })",
      'export const sendRegistration = () =>',
      "  transactionManager.startTransaction({ kind: 'register' })",
      '',
    ].join('\n'),
    'src/useRegister.ts': [
      "import { useMutation } from '@tanstack/react-query'",
      "import { sendRegistration } from './transactions.ts'",
      'export const useRegister = () => useMutation({ mutationFn: sendRegistration })',
      '',
    ].join('\n'),
    'src/Existing.tsx': [
      "import { useMutation } from '@tanstack/react-query'",
      "import { sendApproval } from './transactions.ts'",
      "import { useRegister } from './useRegister.ts'",
      'export const Existing = () => {',
      '  const approve = useMutation({ mutationFn: sendApproval })',
      '  const register = useRegister()',
      '  const onClick = async () => {',
      '    await approve.mutateAsync()',
      '    register.mutate()',
      '  }',
      '  return onClick',
      '}',
      '',
    ].join('\n'),
  }

  /** A component that sets up `approve` (from `first`) and `register`, then runs `body`. */
  const steps = (first: string, body: ReadonlyArray<string>): string =>
    [
      "import { useMutation } from '@tanstack/react-query'",
      "import { readPrice, useRemoteWrite } from 'wallet-kit'",
      "import { sendApproval } from './transactions.ts'",
      "import { useRegister } from './useRegister.ts'",
      'export const Steps = ({ isApproved }: { readonly isApproved: boolean }) => {',
      `  const approve = ${first}`,
      '  const register = useRegister()',
      ...body,
      '  return isApproved',
      '}',
      '',
    ].join('\n')

  const writing = 'useMutation({ mutationFn: sendApproval })'
  const awaited = [
    '  const onClick = async () => {',
    '    await approve.mutateAsync()',
    '    register.mutate()',
    '  }',
  ]

  /** Commits BASE, writes `after` over it: this rule's findings, as path and line. */
  const change = (after: Readonly<Record<string, string>>) => {
    const { root, base } = commitRepo(BASE)
    write(root, after)
    return runCli(root, base)
      .findings.filter((f) => f.rule === RULE)
      .map((f) => [f.path, f.line])
  }

  it('reports a writing mutation called after an awaited one, once, through our own hook in another file', () => {
    expect(change({ 'src/Steps.tsx': steps(writing, awaited) })).toEqual([
      ['src/Steps.tsx', 10],
    ])
  })

  it('reports no chain already there on lines the change leaves alone', () => {
    expect(
      change({
        'src/Existing.tsx': `${BASE['src/Existing.tsx']}export const ADDED = 1\n`,
      }),
    ).toEqual([])
  })

  it("reports a writing mutation in the first one's onSuccess, and in its onSettled", () => {
    expect(
      change({
        'src/Steps.tsx': steps(writing, [
          '  const onSave = () =>',
          '    approve.mutate(undefined, { onSuccess: () => register.mutate() })',
          '  const onDone = () =>',
          '    approve.mutate(undefined, { onSettled: () => register.mutate() })',
          '  void [onSave, onDone]',
        ]),
      }),
    ).toEqual([
      ['src/Steps.tsx', 9],
      ['src/Steps.tsx', 11],
    ])
  })

  it('passes a first mutation that only reads, and a hook it cannot follow', () => {
    expect(
      change({
        'src/Steps.tsx': steps(
          'useMutation({ mutationFn: readPrice })',
          awaited,
        ),
        'src/Remote.tsx': steps('useRemoteWrite()', awaited),
      }),
    ).toEqual([])
  })

  it('passes the two mutations in the branches of one if', () => {
    expect(
      change({
        'src/Steps.tsx': steps(writing, [
          '  const onClick = async () => {',
          '    if (isApproved) {',
          '      await approve.mutateAsync()',
          '    } else {',
          '      register.mutate()',
          '    }',
          '  }',
          '  void onClick',
        ]),
      }),
    ).toEqual([])
  })

  it('leaves a test file and a plain module that is no hook alone', () => {
    expect(
      change({
        'src/Steps.test.tsx': steps(writing, awaited),
        'src/steps.ts': steps(writing, awaited),
      }),
    ).toEqual([])
  })
})

describe('a route error screen, a router and a boundary around the app', () => {
  const RULE = 'agent/route-error-recovery'
  const BASE = {
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
        jsx: 'preserve',
      },
      include: ['apps'],
    }),
    'apps/web/src/tanstack.d.ts': [
      'declare namespace JSX {',
      '  interface IntrinsicElements { readonly [name: string]: unknown }',
      '}',
      "declare module '@tanstack/react-router' {",
      '  export type ErrorComponentProps = { readonly error: unknown; readonly reset: () => void }',
      '  type RouteOptions = { readonly errorComponent?: (props: ErrorComponentProps) => unknown }',
      '  export const createFileRoute: (path: string) => (options: RouteOptions) => unknown',
      '  export const createRouter: (options: {',
      '    readonly routeTree: unknown',
      '    readonly defaultOnCatch?: (error: Error) => void',
      '    readonly history?: unknown',
      '    readonly defaultErrorComponent?: (props: ErrorComponentProps) => unknown',
      '  }) => unknown',
      '  export const useRouter: () => { readonly invalidate: () => Promise<void>; readonly load: () => Promise<void>; readonly history: { readonly go: (delta: number) => void } }',
      '  export const createMemoryHistory: () => unknown',
      '  export const useNavigate: () => (options: { readonly to: string }) => Promise<void>',
      '  export const Link: (props: { readonly to: string; readonly children?: unknown }) => unknown',
      '  export const RouterProvider: (props: { readonly router: unknown }) => unknown',
      '  export const CatchBoundary: (props: { readonly children?: unknown; readonly getResetKey: () => string }) => unknown',
      '}',
      "declare module 'react-dom/client' {",
      '  export const createRoot: (container: unknown, options?: { readonly onCaughtError?: (error: unknown) => void }) => unknown',
      '}',
      "declare module 'vitest' {",
      '  export const vi: { readonly fn: () => () => void }',
      '}',
      '',
    ].join('\n'),
    'apps/web/src/routes/old.tsx': [
      "import { createFileRoute } from '@tanstack/react-router'",
      'const OldError = () => <p>Something went wrong</p>',
      "export const Route = createFileRoute('/old')({ errorComponent: OldError })",
      '',
    ].join('\n'),
  }

  /** A route file whose error screen is `screen`, with `helpers` above it. */
  const route = (helpers: string, screen: string): string =>
    [
      "import { createFileRoute, Link, useNavigate, useRouter, type ErrorComponentProps } from '@tanstack/react-router'",
      helpers,
      `const NameError = ${screen}`,
      "export const Route = createFileRoute('/name')({ errorComponent: NameError })",
      '',
    ].join('\n')

  /** Commits BASE, writes `after` over it: the new rule's findings, with their paths and lines. */
  const change = (after: Readonly<Record<string, string>>) => {
    const { root, base } = commitRepo(BASE)
    write(root, after)
    return runCli(root, base)
      .findings.filter((f) => f.rule === RULE)
      .map((f) => [f.path, f.line])
  }

  it('reports an added error screen with no way out once', () => {
    expect(
      change({
        'apps/web/src/routes/name.tsx': route(
          '',
          '({ error }: ErrorComponentProps) => <p>{String(error)}</p>',
        ),
      }),
    ).toEqual([['apps/web/src/routes/name.tsx', 4]])
  })

  it('reports nothing for one already there on a line the change leaves alone', () => {
    expect(
      change({
        'apps/web/src/routes/old.tsx': `${BASE['apps/web/src/routes/old.tsx']}export const SECOND = 2\n`,
      }),
    ).toEqual([])
  })

  it('passes each way out: reset, invalidate, a Link and navigate', () => {
    expect(
      change({
        'apps/web/src/routes/reset.tsx': route(
          '',
          '({ reset }: ErrorComponentProps) => <button type="button" onClick={reset}>Try again</button>',
        ),
        'apps/web/src/routes/invalidate.tsx': route(
          '',
          '() => { const router = useRouter(); return <button type="button" onClick={() => router.invalidate()}>Try again</button> }',
        ),
        'apps/web/src/routes/link.tsx': route(
          '',
          '() => <Link to="/">Home</Link>',
        ),
        'apps/web/src/routes/navigate.tsx': route(
          '',
          '() => { const navigate = useNavigate(); return <button type="button" onClick={() => navigate({ to: "/" })}>Home</button> }',
        ),
      }),
    ).toEqual([])
  })

  it('passes a way out one level down, in our own component in another file', () => {
    expect(
      change({
        'apps/web/src/HomeLink.tsx':
          'import { Link } from \'@tanstack/react-router\'\nexport const HomeLink = () => <Link to="/">Home</Link>\n',
        'apps/web/src/routes/name.tsx': route(
          "import { HomeLink } from '../HomeLink'",
          '() => <div><p>Something went wrong</p><HomeLink /></div>',
        ),
      }),
    ).toEqual([])
  })

  it('reports a router whose options set no defaultOnCatch', () => {
    expect(
      change({
        'apps/web/src/router.tsx': [
          "import { createRouter as createTanStackRouter } from '@tanstack/react-router'",
          'declare const routeTree: unknown',
          'export const router = createTanStackRouter({ routeTree })',
          'export const logged = createTanStackRouter({ routeTree, defaultOnCatch: console.error })',
          '',
        ].join('\n'),
      }),
    ).toEqual([['apps/web/src/router.tsx', 3]])
  })

  it('reports an error boundary around RouterProvider, and none around one route', () => {
    expect(
      change({
        'apps/web/src/main.tsx': [
          "import { CatchBoundary, RouterProvider } from '@tanstack/react-router'",
          'declare const router: unknown',
          'export const App = () => (',
          "  <CatchBoundary getResetKey={() => 'app'}>",
          '    <RouterProvider router={router} />',
          '  </CatchBoundary>',
          ')',
          '',
        ].join('\n'),
        'apps/web/src/Section.tsx': [
          "import { CatchBoundary } from '@tanstack/react-router'",
          'export const Section = () => (',
          "  <CatchBoundary getResetKey={() => 'section'}>",
          '    <p>Details</p>',
          '  </CatchBoundary>',
          ')',
          '',
        ].join('\n'),
      }),
    ).toEqual([['apps/web/src/main.tsx', 4]])
  })

  it('reports nothing for an error screen with no way out added in a test file', () => {
    expect(
      change({
        'apps/web/src/routes/name.test.tsx': route(
          '',
          '() => <p>Something went wrong</p>',
        ),
      }),
    ).toEqual([])
  })

  describe('passes the honest forms a reader tried', () => {
    const retryButton =
      'import { useRouter } from \'@tanstack/react-router\'\nexport const RetryButton = () => { const router = useRouter(); return <button type="button" onClick={() => router.invalidate()}>Retry</button> }\n'

    it('a retry two levels down, in our own components', () => {
      expect(
        change({
          'apps/web/src/RetryButton.tsx': retryButton,
          'apps/web/src/ErrorPanel.tsx':
            "import { RetryButton } from './RetryButton'\nexport const ErrorPanel = () => <div><p>Something went wrong</p><RetryButton /></div>\n",
          'apps/web/src/routes/name.tsx': route(
            "import { ErrorPanel } from '../ErrorPanel'",
            '() => <ErrorPanel />',
          ),
        }),
      ).toEqual([])
    })

    it('a link two levels down, in the header of our own layout', () => {
      expect(
        change({
          'apps/web/src/SiteHeader.tsx':
            'import { Link } from \'@tanstack/react-router\'\nexport const SiteHeader = () => <header><Link to="/">Home</Link></header>\n',
          'apps/web/src/PageLayout.tsx':
            "import { SiteHeader } from './SiteHeader'\nexport const PageLayout = ({ children }: { readonly children?: unknown }) => <div><SiteHeader />{children}</div>\n",
          'apps/web/src/routes/name.tsx': route(
            "import { PageLayout } from '../PageLayout'",
            '() => <PageLayout><p>Something went wrong</p></PageLayout>',
          ),
        }),
      ).toEqual([])
    })

    it('location.assign, router.load and history.go', () => {
      expect(
        change({
          'apps/web/src/routes/assign.tsx': route(
            '',
            "() => <div onClick={() => window.location.assign('/')}>Home</div>",
          ),
          'apps/web/src/routes/load.tsx': route(
            '',
            '() => { const router = useRouter(); void router.load(); return <p>Loading again</p> }',
          ),
          'apps/web/src/routes/go.tsx': route(
            '',
            '() => { const router = useRouter(); return <div onKeyDown={() => router.history.go(-1)}>Back</div> }',
          ),
        }),
      ).toEqual([])
    })

    it('our own Button given an href', () => {
      expect(
        change({
          'apps/web/src/Button.tsx':
            'export const Button = ({ as, children }: { readonly as?: string; readonly href?: string; readonly children?: unknown }) => <span data-as={as}>{children}</span>\n',
          'apps/web/src/routes/name.tsx': route(
            "import { Button } from '../Button'",
            '() => <Button as="a" href="/">Go home</Button>',
          ),
        }),
      ).toEqual([])
    })

    it('a shared card given a link as a prop, and the same card that holds a link behind a condition', () => {
      const card = [
        'type Action = { readonly label: string; readonly href: string }',
        'export const ErrorCard = ({ title, actionButton }: { readonly title: string; readonly actionButton?: Action }) => (',
        '  <div><p>{title}</p>{actionButton ? <a href={actionButton.href}>{actionButton.label}</a> : null}</div>',
        ')',
        '',
      ].join('\n')
      expect(
        change({
          'apps/web/src/ErrorCard.tsx': card,
          'apps/web/src/routes/linked.tsx': route(
            "import { ErrorCard } from '../ErrorCard'",
            "() => <ErrorCard title=\"Error\" actionButton={{ label: 'Go home', href: '/' }} />",
          ),
          'apps/web/src/routes/name.tsx': route(
            "import { ErrorCard } from '../ErrorCard'",
            '() => <ErrorCard title="Error loading page" />',
          ),
        }),
      ).toEqual([])
    })

    it('a router whose caught errors React logs through onCaughtError', () => {
      expect(
        change({
          'apps/web/src/router.tsx':
            "import { createRouter } from '@tanstack/react-router'\ndeclare const routeTree: unknown\nexport const router = createRouter({ routeTree })\n",
          'apps/web/src/main.tsx':
            "import { createRoot } from 'react-dom/client'\nexport const root = createRoot(document.body, { onCaughtError: (error) => console.error(error) })\n",
        }),
      ).toEqual([])
    })

    it('routers in a Storybook folder and in a test helper', () => {
      const memoryRouter =
        "import { createMemoryHistory, createRouter } from '@tanstack/react-router'\ndeclare const routeTree: unknown\nexport const router = createRouter({ routeTree, history: createMemoryHistory() })\n"
      expect(
        change({
          'apps/web/.storybook/preview.tsx':
            "import { createRouter } from '@tanstack/react-router'\ndeclare const routeTree: unknown\nexport const router = createRouter({ routeTree })\n",
          'apps/web/src/testing/renderRoute.tsx': memoryRouter,
          'apps/web/src/testing/routerFor.tsx':
            "import { createRouter } from '@tanstack/react-router'\nimport { vi } from 'vitest'\ndeclare const routeTree: unknown\nexport const onCatch = vi.fn()\nexport const router = createRouter({ routeTree })\n",
        }),
      ).toEqual([])
    })
  })
})

describe('a chain read known by its type, in render and in an effect', () => {
  const READ_RULES: ReadonlySet<string> = new Set([
    'agent/no-read-in-render',
    'agent/no-effect-helper-io',
    'plugin/no-effect-data-fetching',
  ])

  /** viem's client, its public actions and three of its action functions, laid out as viem ships them. */
  const VIEM: Readonly<Record<string, string>> = {
    'node_modules/viem/package.json': JSON.stringify({
      name: 'viem',
      type: 'module',
      exports: {
        '.': { types: './_types/index.d.ts' },
        './actions': { types: './_types/actions/index.d.ts' },
      },
    }),
    'node_modules/viem/_types/clients/createClient.d.ts':
      'export type Client<extended = unknown> = { request(args: unknown): Promise<unknown> } & extended & { extend: <added>(decorate: (client: Client<extended>) => added) => Client<added & extended> }\n',
    'node_modules/viem/_types/clients/decorators/public.d.ts': [
      'export type PublicActions = {',
      '  getChainId: () => Promise<number>',
      '  getBalance: (args: { address: string }) => Promise<bigint>',
      '  watchBlockNumber: (args: { onBlockNumber: (blockNumber: bigint) => void }) => () => void',
      '}',
      '',
    ].join('\n'),
    'node_modules/viem/_types/index.d.ts': [
      "import type { Client } from './clients/createClient.js'",
      "import type { PublicActions } from './clients/decorators/public.js'",
      "export type { Client } from './clients/createClient.js'",
      'export type PublicClient = Client<PublicActions>',
      '',
    ].join('\n'),
    'node_modules/viem/_types/actions/public/getBalance.d.ts':
      "import type { Client } from '../../clients/createClient.js'\nexport declare function getBalance(client: Client, args: { address: string }): Promise<bigint>\n",
    'node_modules/viem/_types/actions/public/getBlockNumber.d.ts':
      "import type { Client } from '../../clients/createClient.js'\nexport declare function getBlockNumber(client: Client): Promise<bigint>\n",
    'node_modules/viem/_types/actions/wallet/signMessage.d.ts':
      "import type { Client } from '../../clients/createClient.js'\nexport declare function signMessage(client: Client, args: { message: string }): Promise<string>\n",
    'node_modules/viem/_types/actions/index.d.ts': [
      "export { getBalance } from './public/getBalance.js'",
      "export { getBlockNumber } from './public/getBlockNumber.js'",
      "export { signMessage } from './wallet/signMessage.js'",
      '',
    ].join('\n'),
  }

  const renderRead = (read: string): string =>
    [
      "import { getBalance, getBlockNumber as blockNumber } from 'viem/actions'",
      "import { publicClient } from './clients'",
      'export const Balance = () => {',
      `  void ${read}`,
      '  return null',
      '}',
      '',
    ].join('\n')

  it("reports a type-known read written in render or in an effect once, a helper's read only by its name, and leaves subscriptions, wallet actions, handlers and tests", () => {
    const { root, base } = commitRepo({
      '.gitignore': 'node_modules\n',
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
        },
        include: ['src'],
      }),
      'src/react.d.ts':
        "declare module 'react' { export function useEffect(effect: () => void | (() => void), deps?: ReadonlyArray<unknown>): void }\n",
      'src/clients.ts':
        "import type { PublicClient } from 'viem'\nexport declare const publicClient: PublicClient\n",
      'src/Untouched.ts': renderRead('publicClient.getChainId()'),
    })
    write(root, VIEM)
    write(root, {
      'src/Untouched.ts': `${renderRead('publicClient.getChainId()')}export const UNTOUCHED = 1\n`,
      'src/BareRead.ts': renderRead(
        "getBalance(publicClient, { address: '0x' })",
      ),
      'src/RenamedRead.ts': renderRead('blockNumber(publicClient)'),
      'src/ClientRead.ts': renderRead('publicClient.getChainId()'),
      'src/BareRead.test.ts': renderRead(
        "getBalance(publicClient, { address: '0x' })",
      ),
      'src/Handler.ts': [
        "import { publicClient } from './clients'",
        'export const Refresh = () => {',
        '  const onClick = () => publicClient.getChainId()',
        '  return onClick',
        '}',
        '',
      ].join('\n'),
      'src/useEffects.ts': [
        "import { useEffect } from 'react'",
        "import { getBalance, signMessage } from 'viem/actions'",
        "import { publicClient } from './clients'",
        'export const useBalanceEffect = () => {',
        '  useEffect(() => {',
        "    void getBalance(publicClient, { address: '0x' })",
        '  }, [])',
        '}',
        'export const useBlockWatch = () => {',
        '  useEffect(',
        '    () => publicClient.watchBlockNumber({ onBlockNumber: () => undefined }),',
        '    [],',
        '  )',
        '}',
        'export const useSignature = () => {',
        '  useEffect(() => {',
        "    void signMessage(publicClient, { message: 'a' })",
        '  }, [])',
        '}',
        '',
      ].join('\n'),
      'src/useHelperReads.ts': [
        "import { useEffect } from 'react'",
        "import { getBlockNumber } from 'viem/actions'",
        "import { publicClient } from './clients'",
        'const headBlock = () => getBlockNumber(publicClient)',
        "const balance = () => publicClient.getBalance({ address: '0x' })",
        'export const useHelperReads = () => {',
        '  useEffect(() => {',
        '    void headBlock()',
        '    void balance()',
        '  }, [])',
        '}',
        '',
      ].join('\n'),
    })

    expect(
      runCli(root, base)
        .findings.filter((finding) => READ_RULES.has(finding.rule))
        .map((finding) => `${finding.path}:${finding.line} ${finding.rule}`)
        .toSorted(),
    ).toEqual([
      'src/BareRead.ts:4 agent/no-read-in-render',
      'src/ClientRead.ts:4 agent/no-read-in-render',
      'src/RenamedRead.ts:4 agent/no-read-in-render',
      'src/useEffects.ts:6 agent/no-effect-helper-io',
      'src/useHelperReads.ts:9 agent/no-effect-helper-io',
    ])
  })
})

describe('a fromThrowable wrapper called at once', () => {
  const imports = [
    "import { fromThrowable, Result, ResultAsync } from 'neverthrow'",
    'declare const decode: (value: string) => string',
    'declare const load: () => Promise<string>',
    'declare const toError: (cause: unknown) => Error',
  ]
  const liftsIn = (files: Readonly<Record<string, string>>) => {
    const { root, base } = commitRepo({
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, files)
    return runCli(root, base)
      .findings.filter((f) => f.rule === 'plugin/from-sync-for-one-shot-lift')
      .map((f) => `${f.path}:${f.line}`)
  }
  const source = (lines: ReadonlyArray<string>) =>
    [...imports, ...lines, ''].join('\n')

  it('reports one in an app, a member call, and the form over several lines, each once', () => {
    expect(
      liftsIn({
        'apps/portal/src/lifts.ts': source([
          "export const decoded = fromThrowable(() => decode('0x'), toError)()",
          "export const parsed = Result.fromThrowable(decode, toError)('0x')",
          'export const split = fromThrowable(',
          "  () => decode('0x'),",
          '  toError,',
          ')()',
        ]),
      }),
    ).toEqual([
      'apps/portal/src/lifts.ts:5',
      'apps/portal/src/lifts.ts:6',
      'apps/portal/src/lifts.ts:7',
    ])
  })

  it('does not report one on a line the change leaves alone', () => {
    const before = source([
      "export const decoded = fromThrowable(() => decode('0x'), toError)()",
    ])
    const { root, base } = commitRepo({ 'apps/portal/src/lifts.ts': before })
    write(root, {
      'apps/portal/src/lifts.ts': `${before}export const ADDED = 1\n`,
    })
    expect(
      runCli(root, base).findings.filter(
        (f) => f.rule === 'plugin/from-sync-for-one-shot-lift',
      ),
    ).toEqual([])
  })

  it('passes one with no mapper, the async form, a stored wrapper, a package that cannot import fromSync, and a test', () => {
    const once =
      "export const decoded = fromThrowable(() => decode('0x'), toError)()"
    expect(
      liftsIn({
        'apps/portal/src/kept.ts': source([
          "export const unmapped = fromThrowable(() => decode('0x'))().isOk()",
          "export const unmappedMember = Result.fromThrowable(decode)('0x')",
          'export const loaded = ResultAsync.fromThrowable(load, toError)()',
          'const safeDecode = fromThrowable(decode, toError)',
          "export const stored = safeDecode('0x')",
        ]),
        'packages/config/src/lifts.ts': source([once]),
        'apps/portal/src/lifts.test.ts': source([once]),
      }),
    ).toEqual([])
  })
})

describe('a class list glued by hand in className', () => {
  const RULE = 'plugin/cn-for-class-lists'
  const header = [
    'declare const className: string',
    'declare const count: number',
    'declare const isOpen: boolean',
    'declare const cn: (...parts: ReadonlyArray<string>) => string',
  ]
  /** The text `${name}`, for a template inside the generated source. */
  const substitution = (name: string): string => ['$', '{', name, '}'].join('')
  const glued = `<div className={\`flex ${substitution('className')}\`} />`
  const component = (body: string) =>
    [...header, `export const Box = () => ${body}`, ''].join('\n')
  const gluedIn = (files: Readonly<Record<string, string>>) => {
    const { root, base } = commitRepo({
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, files)
    const report = runCli(root, base)
    expect(report.errors).toEqual([])
    return report.findings
      .filter((finding) => finding.rule === RULE)
      .map((finding) => `${finding.path}:${finding.line}`)
  }

  it('reports a template with a caller className, a + and a join, each once', () => {
    expect(
      gluedIn({
        'apps/portal/src/Template.tsx': component(glued),
        'apps/portal/src/Plus.tsx': component(
          "<div className={'flex ' + className} />",
        ),
        'apps/portal/src/Join.tsx': component(
          "<div className={['flex', className].join(' ')} />",
        ),
      }),
    ).toEqual([
      'apps/portal/src/Join.tsx:5',
      'apps/portal/src/Plus.tsx:5',
      'apps/portal/src/Template.tsx:5',
    ])
  })

  it('does not report one on a line the change leaves alone', () => {
    const before = component(glued)
    const { root, base } = commitRepo({ 'apps/portal/src/Box.tsx': before })
    write(root, {
      'apps/portal/src/Box.tsx': `${before}export const ADDED = 1\n`,
    })
    expect(
      runCli(root, base).findings.filter((finding) => finding.rule === RULE),
    ).toEqual([])
  })

  it('passes one glued class, a ternary of strings, templates inside cn, a story and the debug app', () => {
    expect(
      gluedIn({
        'apps/portal/src/Columns.tsx': component(
          `<div className={\`grid-cols-${substitution('count')}\`} />`,
        ),
        'apps/portal/src/Toggle.tsx': component(
          "<div className={isOpen ? 'flex gap-1' : 'hidden'} />",
        ),
        'apps/portal/src/Merged.tsx': component(
          `<div className={cn('flex', \`gap-${substitution('count')}\`)} />`,
        ),
        'apps/portal/src/Box.stories.tsx': component(glued),
        'apps/manager/rhinestone-browser-debug/src/App.tsx': component(glued),
      }),
    ).toEqual([])
  })

  it('names cn as the answer where useTemplate also reports a + in className', () => {
    const { root, base } = commitRepo({
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, {
      'apps/portal/src/Plus.tsx': component(
        "<div className={'flex ' + className} />",
      ),
    })
    const report = runCli(root, base)
    const onTheLine = report.findings.filter(
      (finding) => finding.path === 'apps/portal/src/Plus.tsx',
    )
    expect(onTheLine.map((finding) => finding.rule)).toEqual(
      expect.arrayContaining([RULE, 'lint/style/useTemplate']),
    )
    expect(onTheLine.find((finding) => finding.rule === RULE)?.message).toMatch(
      /^Pass each part .* to cn\(\.\.\.\) .* for a list joined with \+, this also settles useTemplate\.$/u,
    )
  })

  it.each([
    'apps/portal/src/__mocks__/Box.tsx',
    'apps/portal/src/__tests__/Box.tsx',
    'apps/manager/.storybook/preview.tsx',
  ])('passes the glued form in the test support file %s', (path) => {
    expect(gluedIn({ [path]: component(glued) })).toEqual([])
  })
})

describe('when the tool itself cannot run', () => {
  const runRaw = (args: ReadonlyArray<string>) =>
    spawnSync(process.execPath, [join(packageDir, 'src', 'cli.ts'), ...args], {
      encoding: 'utf8',
    })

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
  /** The command's arguments for a run on `root` from `base`. */
  const cliArguments = (root: string, base: string): ReadonlyArray<string> => [
    '--experimental-strip-types',
    '--disable-warning=ExperimentalWarning',
    join(packageDir, 'src', 'cli.ts'),
    '--repo',
    root,
    '--base',
    base,
    '--json',
  ]
  /** A new system temporary folder for one run, so only that run's folders are in it. */
  const newScratch = (): string =>
    realpathSync(mkdtempSync(join(tmpdir(), 'agent-lint-tmp-')))
  const withScratch = (scratch: string): NodeJS.ProcessEnv => ({
    ...process.env,
    TMPDIR: scratch,
  })
  const foldersIn = (scratch: string, prefix: string): ReadonlyArray<string> =>
    readdirSync(scratch).filter((name) => name.startsWith(prefix))
  const SETTINGS = 'agent-lint-config-'

  it('removes the base copies it wrote once the run is over', () => {
    const { root, base } = commitRepo({
      'src/loose.ts': 'export const loose: any = "one"\n',
    })
    write(root, { 'src/loose.ts': 'export const looser: any = "one"\n' })
    const scratch = newScratch()
    const run = spawnSync(process.execPath, cliArguments(root, base), {
      encoding: 'utf8',
      env: withScratch(scratch),
    })
    expect(run.status).toBe(0)
    expect(foldersIn(scratch, 'agent-lint-base-')).toEqual([])
  })

  it('removes its settings folder after a run with no new problem and after one with an error', () => {
    const { root, base } = commitRepo({
      'src/base.ts': 'export const BASE = 1\n',
    })
    const clean = newScratch()
    const cleanRun = spawnSync(process.execPath, cliArguments(root, base), {
      encoding: 'utf8',
      env: withScratch(clean),
    })
    write(root, { 'src/loose.ts': 'export const loose: any = "one"\n' })
    const failing = newScratch()
    const failingRun = spawnSync(process.execPath, cliArguments(root, base), {
      encoding: 'utf8',
      env: withScratch(failing),
    })

    expect([cleanRun.status, failingRun.status]).toEqual([0, 1])
    expect(foldersIn(clean, SETTINGS)).toEqual([])
    expect(foldersIn(failing, SETTINGS)).toEqual([])
  })

  it('removes its settings folder when the tool itself fails during the run', () => {
    const { root, base } = commitRepo({
      'src/loose.ts': 'export const loose = "one"\n',
    })
    write(root, { 'src/loose.ts': 'export const looser = "one"\n' })
    chmodSync(join(root, 'src/loose.ts'), 0o000)
    const scratch = newScratch()
    const run = spawnSync(process.execPath, cliArguments(root, base), {
      encoding: 'utf8',
      env: withScratch(scratch),
    })
    chmodSync(join(root, 'src/loose.ts'), 0o644)

    expect(run.status).toBe(2)
    expect(run.stderr).toMatch(/^agent-lint could not run: /u)
    expect(foldersIn(scratch, SETTINGS)).toEqual([])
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

describe('an ENSjs action that sends the write itself', () => {
  const RULE = 'plugin/no-ensjs-wallet-sends'
  const sendsIn = (report: Report): ReadonlyArray<string> =>
    report.findings
      .filter((finding) => finding.rule === RULE)
      .map((finding) => `${finding.path}:${finding.line}`)

  it('reports an added sender import, renamed or reached on a namespace, and passes builders, types, the transaction manager and tests', () => {
    const { root, base } = commitRepo({
      'apps/portal/src/old.ts': [
        "import { setRecords } from '@ensdomains/ensjs/wallet/v2'",
        'export const old = setRecords',
        '',
      ].join('\n'),
    })
    write(root, {
      'apps/portal/src/old.ts': [
        "import { setRecords } from '@ensdomains/ensjs/wallet/v2'",
        'export const old = setRecords',
        'export const touched = 1',
        '',
      ].join('\n'),
      'apps/portal/src/renew.ts': [
        "import { renewName } from '@ensdomains/ensjs/wallet'",
        'export const renew = renewName',
        '',
      ].join('\n'),
      'apps/portal/src/records.ts': [
        "import { setRecords as writeRecords } from '@ensdomains/ensjs/wallet/v2'",
        'export const write = writeRecords',
        '',
      ].join('\n'),
      'apps/portal/src/namespace.ts': [
        "import * as ensWallet from '@ensdomains/ensjs/wallet/v1'",
        'declare const client: never',
        "export const write = () => ensWallet.setFuses(client, { name: 'a.eth' })",
        "export const build = () => ensWallet.setFusesWriteParameters(client, { name: 'a.eth' })",
        '',
      ].join('\n'),
      'apps/portal/src/builders.ts': [
        "import { setRecordsWriteParameters, UNLINKED_RECORD_ID } from '@ensdomains/ensjs/wallet/v2'",
        "import { makeCreateSubnameFunctionData } from '@ensdomains/ensjs/wallet/v1'",
        "import type { setResolver } from '@ensdomains/ensjs/wallet/v2'",
        'export const built = [setRecordsWriteParameters, UNLINKED_RECORD_ID, makeCreateSubnameFunctionData]',
        'export type Resolver = typeof setResolver',
        '',
      ].join('\n'),
      'packages/transaction-manager/src/send.ts': [
        "import { setRecords } from '@ensdomains/ensjs/wallet/v2'",
        'export const send = setRecords',
        '',
      ].join('\n'),
      'apps/portal/src/records.test.ts': [
        "import { setRecords } from '@ensdomains/ensjs/wallet/v2'",
        'export const mocked = setRecords',
        '',
      ].join('\n'),
    })
    const report = runCli(root, base)
    expect(report.errors).toEqual([])
    expect([...sendsIn(report)].sort()).toEqual([
      'apps/portal/src/namespace.ts:3',
      'apps/portal/src/records.ts:1',
      'apps/portal/src/renew.ts:1',
    ])
  })
})

describe('a raw wallet request that sends a transaction', () => {
  const RULE = 'plugin/no-raw-wallet-sends'
  const sendsIn = (report: Report): ReadonlyArray<string> =>
    report.findings
      .filter((finding) => finding.rule === RULE)
      .map((finding) => `${finding.path}:${finding.line}`)
  const SEND = [
    'declare const walletClient: { request(body: unknown): Promise<string> }',
    "export const send = () => walletClient.request({ method: 'eth_sendTransaction', params: [] })",
  ]

  it('reports an added sending request once, and passes one on an untouched line and one in a test', () => {
    const { root, base } = commitRepo({
      'apps/portal/src/old.ts': [...SEND, ''].join('\n'),
    })
    write(root, {
      'apps/portal/src/old.ts': [...SEND, 'export const touched = 1', ''].join(
        '\n',
      ),
      'apps/portal/src/send.ts': [...SEND, ''].join('\n'),
      'apps/portal/src/send.test.ts': [...SEND, ''].join('\n'),
    })
    const report = runCli(root, base)
    expect(report.errors).toEqual([])
    expect(sendsIn(report)).toEqual(['apps/portal/src/send.ts:2'])
  })
})

describe('batch support read anywhere but the transaction manager', () => {
  const RULE = 'lint/style/noRestrictedImports'
  const MESSAGE =
    'Read batch support from `@ens-apps/transaction-manager`: `useAtomicBatchSupport` in a component or hook, `getAtomicBatchSupport` in plain code.'
  const HOOK = [
    "import { useCapabilities } from 'wagmi'",
    'export const useBatch = () => useCapabilities()',
  ]
  const ACTION = [
    "import { getCapabilities } from 'viem/actions'",
    'export const readBatch = getCapabilities',
  ]
  const text = (lines: ReadonlyArray<string>): string => `${lines.join('\n')}\n`
  const BOTH = text([...HOOK, ...ACTION])

  /** Commits `before`, writes `after` over it: the import ban's findings. */
  const change = (
    before: Readonly<Record<string, string>>,
    after: Readonly<Record<string, string>>,
  ) => {
    const { root, base } = commitRepo({ 'README.md': 'base\n', ...before })
    write(root, after)
    return runCli(root, base)
      .findings.filter((f) => f.rule === RULE)
      .map((f) => [f.path, f.line, f.message])
  }

  it("reports an added import of wagmi's useCapabilities once", () => {
    expect(change({}, { 'src/batch.ts': text(HOOK) })).toEqual([
      ['src/batch.ts', 1, MESSAGE],
    ])
  })

  it('reports an added import of getCapabilities from viem/actions', () => {
    expect(change({}, { 'src/batch.ts': text(ACTION) })).toEqual([
      ['src/batch.ts', 1, MESSAGE],
    ])
  })

  it('reports neither on lines the change leaves alone', () => {
    expect(
      change(
        { 'src/batch.ts': BOTH },
        { 'src/batch.ts': `${BOTH}export const ADDED = 1\n` },
      ),
    ).toEqual([])
  })

  it('reports nothing in the transaction manager or in a test file', () => {
    expect(
      change(
        {},
        {
          'packages/transaction-manager/src/batch.ts': BOTH,
          'src/batch.test.ts': BOTH,
        },
      ),
    ).toEqual([])
  })

  it('keeps their own message for the write hooks and actions', () => {
    expect(
      change(
        {},
        {
          'src/write.ts': text([
            "import { useWriteContract } from 'wagmi'",
            "import { writeContract } from 'viem/actions'",
            'export const writes = [useWriteContract, writeContract]',
          ]),
        },
      ),
    ).toEqual([
      [
        'src/write.ts',
        1,
        'Send every write through the transaction manager (startTransaction), not a wagmi write hook.',
      ],
      [
        'src/write.ts',
        2,
        'Send every write through the transaction manager (startTransaction), not a viem write action.',
      ],
    ])
  })

  it('reports nothing for methods and strings of that name that import no capabilities read', () => {
    const honest = {
      'src/useTorch.ts': text([
        'export const canUseTorch = (stream: MediaStream): boolean => {',
        '  const [track] = stream.getVideoTracks()',
        '  const capabilities = track?.getCapabilities()',
        "  return capabilities !== undefined && 'torch' in capabilities",
        '}',
      ]),
      'src/cameraFacing.ts': text([
        'export const backCameraIds = async (): Promise<ReadonlyArray<string>> => {',
        '  const devices = await navigator.mediaDevices.enumerateDevices()',
        '  return devices',
        "    .filter((device): device is InputDeviceInfo => device.kind === 'videoinput')",
        "    .filter((device) => device.getCapabilities().facingMode?.includes('environment'))",
        '    .map((device) => device.deviceId)',
        '}',
      ]),
      'src/walletMethodPolicy.ts': text([
        'const WALLET_ONLY_METHODS: ReadonlySet<string> = new Set([',
        "  'wallet_sendCalls',",
        "  'wallet_getCapabilities',",
        '])',
        'export const isWalletOnlyMethod = (method: string): boolean =>',
        '  WALLET_ONLY_METHODS.has(method)',
      ]),
      'src/logRpcFailure.ts': text([
        'type Logger = { readonly warn: (event: string, details: unknown) => void }',
        'export const logRpcFailure = (logger: Logger, method: string): void =>',
        "  method === 'wallet_getCapabilities'",
        "    ? logger.warn('wallet_getCapabilities', { retry: false })",
        '    : logger.warn(method, { retry: true })',
      ]),
      'src/roleCapabilities.ts': text([
        "type Role = 'owner' | 'manager'",
        'type RoleTable = { readonly getCapabilities: (role: Role) => ReadonlyArray<string> }',
        'export const canEditRecords = (roles: RoleTable, role: Role): boolean =>',
        "  roles.getCapabilities(role).includes('setRecords')",
      ]),
      'src/featureMatrix.ts': text([
        'export class FeatureMatrix {',
        '  constructor(private readonly features: ReadonlyMap<string, ReadonlyArray<string>>) {}',
        '  getCapabilities(name: string): ReadonlyArray<string> {',
        '    return this.features.get(name) ?? []',
        '  }',
        '  supports(name: string, feature: string): boolean {',
        '    return this.getCapabilities(name).includes(feature)',
        '  }',
        '}',
      ]),
      'src/mocks/devConnector.ts': text([
        'export const answerDevRequest = async (method: string): Promise<unknown> => {',
        '  switch (method) {',
        "    case 'wallet_getCapabilities':",
        "      return { '0x1': { atomic: { status: 'supported' } } }",
        '    default:',
        '      return null',
        '  }',
        '}',
      ]),
    }
    const { root, base } = commitRepo({ 'README.md': 'base\n' })
    write(root, honest)
    const report = runCli(root, base)
    expect(report.errors).toEqual([])
    expect(
      report.findings.filter(
        (f) => f.rule === RULE || f.message.includes('batch support'),
      ),
    ).toEqual([])
  })
})

describe('cn is the one class helper', () => {
  const RULE = 'lint/style/noRestrictedImports'
  const MESSAGE =
    "Join and merge classes with cn from the app's src/lib/utils.ts; it is the one class helper."
  const COMPONENT = 'apps/portal/src/components/Card.tsx'
  const CN_FILE = 'apps/portal/src/lib/utils.ts'
  const text = (lines: ReadonlyArray<string>): string => `${lines.join('\n')}\n`

  /** Commits `before`, writes `after` over it: the import ban's findings. */
  const change = (
    before: Readonly<Record<string, string>>,
    after: Readonly<Record<string, string>>,
  ) => {
    const { root, base } = commitRepo({ 'README.md': 'base\n', ...before })
    write(root, after)
    return runCli(root, base)
      .findings.filter((finding) => finding.rule === RULE)
      .map((finding) => [
        finding.path,
        finding.line,
        finding.severity,
        finding.message,
      ])
  }

  it('reports an added import of clsx in a component once', () => {
    expect(
      change(
        {},
        {
          [COMPONENT]: text([
            "import { clsx } from 'clsx'",
            'export const classes = clsx',
          ]),
        },
      ),
    ).toEqual([[COMPONENT, 1, 'error', MESSAGE]])
  })

  it.each([
    "import clsx from 'clsx'",
    "import * as classList from 'clsx'",
    "import { twMerge } from 'tailwind-merge'",
    "import { cx } from 'class-variance-authority'",
    "import cn2 from 'classnames'",
    "export { clsx } from 'clsx'",
    "import { twMerge, type ConfigExtension } from 'tailwind-merge'",
    "import type * as Clsx from 'clsx'",
    "import { clsx } from 'clsx/lite'",
    "import clsx from 'clsx/lite'",
    "import { twMerge } from 'tailwind-merge/es5'",
    "import { createClassGroupUtils } from 'tailwind-merge/unstable-do-not-import'",
    "import bind from 'classnames/bind'",
    "import { cx } from 'class-variance-authority/types'",
  ])('reports an added `%s` once', (line) => {
    expect(change({}, { [COMPONENT]: text([line]) })).toEqual([
      [COMPONENT, 1, 'error', MESSAGE],
    ])
  })

  it('reports nothing on an existing import the change leaves alone', () => {
    const before = text([
      "import { clsx } from 'clsx'",
      'export const classes = clsx',
    ])
    expect(
      change(
        { [COMPONENT]: before },
        { [COMPONENT]: `${before}export const ADDED = 1\n` },
      ),
    ).toEqual([])
  })

  it('reports nothing for the class types, cva and VariantProps, or cn itself', () => {
    expect(
      change(
        {},
        {
          [COMPONENT]: text([
            "import type { ClassValue } from 'clsx'",
            "import { type ClassValue as Classes } from 'clsx'",
            "import type { ClassNameValue } from 'tailwind-merge'",
            "import type { ClassDictionary } from 'clsx'",
            "import { type ClassArray } from 'clsx'",
            "import type { ConfigExtension } from 'tailwind-merge'",
            "import type { ClassValue as LiteClasses } from 'clsx/lite'",
            "import type { Config } from 'tailwind-merge/es5'",
            "import type { AnyConfig } from 'tailwind-merge/unstable-do-not-import'",
            "import type { ClassProp } from 'class-variance-authority/types'",
            "import { cva, type VariantProps } from 'class-variance-authority'",
            "import { cn } from '@/lib/utils'",
            'export const variants = cva(cn())',
            'export type Props = VariantProps<typeof variants> & {',
            '  readonly a: ClassValue',
            '  readonly b: Classes',
            '  readonly c: ClassNameValue',
            '  readonly d: ClassDictionary',
            '  readonly e: ClassArray',
            '  readonly f: ConfigExtension',
            '  readonly g: LiteClasses',
            '  readonly h: Config',
            '  readonly i: AnyConfig',
            '  readonly j: ClassProp',
            '}',
          ]),
        },
      ),
    ).toEqual([])
  })

  it('reports nothing for a class library added to a file that defines cn', () => {
    expect(
      change(
        {},
        {
          [CN_FILE]: text([
            "import { type ClassValue, clsx } from 'clsx'",
            "import { twMerge } from 'tailwind-merge'",
            'export const cn = (...inputs: ReadonlyArray<ClassValue>) => twMerge(clsx(inputs))',
          ]),
        },
      ),
    ).toEqual([])
  })

  it.each([
    ['packages/transaction-manager/src/lib/utils.ts', 'error'],
    ['apps/portal/.storybook/src/lib/utils.ts', 'warning'],
    ['e2e/src/lib/utils.ts', 'warning'],
    ['packages/test-utils/src/lib/utils.ts', 'warning'],
  ])(
    'reports no class library in a file that defines cn at %s, and still the bans of test files',
    (path, severity) => {
      expect(
        change(
          {},
          {
            [path]: text([
              "import { type ClassValue, clsx } from 'clsx'",
              "import { twMerge } from 'tailwind-merge'",
              "import styled from 'styled-components'",
              "import { queryOptions } from '@tanstack/react-query'",
              'export const cn = (...inputs: ReadonlyArray<ClassValue>) => twMerge(clsx(inputs))',
              'export const all = [styled, queryOptions]',
            ]),
          },
        ),
      ).toEqual([
        [path, 3, severity, 'Style with Tailwind utilities.'],
        [
          path,
          4,
          severity,
          'Build query options with resultQueryOptions from @ens-apps/utils around a ResultFn fetcher.',
        ],
      ])
    },
  )

  it("still reports the rule's other bans in a file that defines cn", () => {
    expect(
      change(
        {},
        {
          [CN_FILE]: text([
            "import { useWriteContract } from 'wagmi'",
            "import styled from 'styled-components'",
            "import { useCapabilities } from 'wagmi'",
            "import styles from './utils.module.css'",
            "import { queryOptions } from '@tanstack/react-query'",
            'export const all = [useWriteContract, styled, useCapabilities, styles, queryOptions]',
          ]),
        },
      ),
    ).toEqual([
      [
        CN_FILE,
        1,
        'error',
        'Send every write through the transaction manager (startTransaction), not a wagmi write hook.',
      ],
      [CN_FILE, 2, 'error', 'Style with Tailwind utilities.'],
      [
        CN_FILE,
        3,
        'error',
        'Read batch support from `@ens-apps/transaction-manager`: `useAtomicBatchSupport` in a component or hook, `getAtomicBatchSupport` in plain code.',
      ],
      [CN_FILE, 4, 'error', 'Style with Tailwind utilities, not CSS Modules.'],
      [
        CN_FILE,
        5,
        'error',
        'Build query options with resultQueryOptions from @ens-apps/utils around a ResultFn fetcher.',
      ],
    ])
  })

  it('reports an added import of clsx in a test file, as a warning', () => {
    expect(
      change(
        {},
        {
          'apps/portal/src/components/Card.test.tsx': text([
            "import { clsx } from 'clsx'",
            'export const classes = clsx',
          ]),
        },
      ),
    ).toEqual([
      ['apps/portal/src/components/Card.test.tsx', 1, 'warning', MESSAGE],
    ])
  })
})

describe('agent/no-escaping-rejection on wagmi, Response.json and the clipboard', () => {
  const RULE = 'agent/no-escaping-rejection'
  const SOURCE = 'apps/portal/src/wallet.ts'
  const HEADER = [
    "import { fromPromise } from 'neverthrow'",
    "import { type Config, writeContract } from '@wagmi/core'",
    'const toError = (cause: unknown) => new Error(String(cause))',
  ].join('\n')
  /** An unlifted wagmi action whose promise the file throws away. */
  const dropped = (name: string): string =>
    [
      `const ${name} = async (config: Config) => await writeContract(config, { functionName: 'approve' })`,
      `export const ${name}Now = (config: Config) => { void ${name}(config) }`,
    ].join('\n')

  /** A repo whose base holds a dropped wagmi action, with @wagmi/core declared and neverthrow linked in. */
  const wagmiRepo = (): { readonly root: string; readonly base: string } => {
    const repo = commitRepo({
      '.gitignore': 'node_modules\n',
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          lib: ['ES2022', 'DOM'],
          types: [],
        },
        include: ['apps'],
      }),
      [SOURCE]: `${HEADER}\n${dropped('approveOld')}\n`,
    })
    write(repo.root, {
      'node_modules/@wagmi/core/package.json': JSON.stringify({
        name: '@wagmi/core',
        types: 'index.d.ts',
      }),
      'node_modules/@wagmi/core/index.d.ts': [
        'export type Config = { readonly chains: ReadonlyArray<unknown> }',
        'export declare function writeContract(config: Config, parameters: { readonly functionName: string }): Promise<string>',
        '',
      ].join('\n'),
    })
    symlinkSync(
      realpathSync(join(packageDir, 'node_modules', 'neverthrow')),
      join(repo.root, 'node_modules', 'neverthrow'),
    )
    return repo
  }

  /** Writes `lines` below the header of `path`: this rule's findings, as path, line and source. */
  const added = (
    lines: ReadonlyArray<string>,
    path = 'apps/portal/src/added.ts',
  ): ReadonlyArray<string> => {
    const { root, base } = wagmiRepo()
    write(root, { [path]: [HEADER, ...lines, ''].join('\n') })
    return runCli(root, base)
      .findings.filter((f) => f.rule === RULE)
      .map(
        (f) =>
          `${f.path}:${f.line} ${/rejection of (.+?) leave/u.exec(f.message)?.[1]}`,
      )
  }

  it('reports a dropped wagmi action added unlifted once, and not the one already there', () => {
    const { root, base } = wagmiRepo()
    write(root, {
      [SOURCE]: `${HEADER}\n${dropped('approveOld')}\n${dropped('approveNew')}\n`,
    })
    const found = runCli(root, base).findings.filter((f) => f.rule === RULE)
    expect(found.map((f) => [f.path, f.line])).toEqual([[SOURCE, 6]])
    expect(found[0]?.message).toMatch(
      /^This await lets a rejection of a wagmi action leave/u,
    )
    expect(found[0]?.message).toMatch(/fromPromise\(call, toError\).*catch it/u)
  })

  it('reports Response.json awaited bare and dropped, not lifted or handed to the caller', () => {
    expect(
      added([
        'const readBody = async (response: Response) => await response.json()',
        'export const start = (response: Response) => { void readBody(response) }',
        'const readLifted = async (response: Response) => await response.json()',
        'export const lifted = (response: Response) => { void fromPromise(readLifted(response), toError) }',
        'export const handedOn = async (response: Response) => await response.json()',
      ]),
    ).toEqual(['apps/portal/src/added.ts:4 Response.json'])
  })

  it('reports no json read of a Request', () => {
    expect(
      added([
        'const readRequest = async (request: Request) => await request.json()',
        'export const start = (request: Request) => { void readRequest(request) }',
      ]),
    ).toEqual([])
  })

  it('reports a clipboard write awaited bare and dropped, not one with .catch', () => {
    expect(
      added([
        'export const copy = (text: string) => { void (async () => { await navigator.clipboard.writeText(text) })() }',
        'export const copyCaught = (text: string) => { void (async () => { await navigator.clipboard.writeText(text).catch(() => undefined) })() }',
      ]),
    ).toEqual(['apps/portal/src/added.ts:4 the clipboard'])
  })

  it('reports no wagmi action in a mutationFn, which TanStack expects to throw', () => {
    expect(
      added([
        "export const approval = { mutationFn: async (config: Config) => await writeContract(config, { functionName: 'approve' }) }",
      ]),
    ).toEqual([])
  })

  it('reports a body read chained on fetch once, as fetch', () => {
    expect(
      added([
        'export const load = async (url: string) => await fetch(url).then((response) => response.json())',
        'export const loadNow = (url: string) => { void (async () => (await (await fetch(url)).json()) as unknown)() }',
      ]),
    ).toEqual([
      'apps/portal/src/added.ts:4 fetch',
      'apps/portal/src/added.ts:5 fetch',
    ])
  })

  it('reports none of them in a test file, which the rule leaves alone', () => {
    expect(
      added(
        [
          'export const copy = (text: string) => { void (async () => { await navigator.clipboard.writeText(text) })() }',
          dropped('approve'),
        ],
        'apps/portal/src/added.test.ts',
      ),
    ).toEqual([])
  })
})

describe('a bare wagmi client getter in a flow whose Result type is inferred', () => {
  const RULES: ReadonlySet<string> = new Set([
    'agent/safe-client-accessor-inferred',
    'plugin/safe-client-accessor',
  ])
  const HEADER = [
    "import { getPublicClient, getWalletClient } from '@wagmi/core'",
    "import { err, errAsync, fromPromise, ok, okAsync, type ResultAsync } from 'neverthrow'",
    "import { config } from './config.ts'",
    'const toError = (cause: unknown) => new Error(String(cause))',
  ]
  const INFERRED = [
    'export const chainOf = () => {',
    '  const client = getPublicClient(config)',
    '  return okAsync(client?.chain.id)',
    '}',
  ]

  /** Commits a repo with neverthrow linked in and wagmi's getters declared, then writes `after` over it: the findings of the two rules, with their messages. */
  const changeWithMessages = (
    after: Readonly<Record<string, string>>,
    before: Readonly<Record<string, string>> = {},
  ): ReadonlyArray<{ readonly at: string; readonly message: string }> => {
    const { root, base } = commitRepo({
      ...before,
      '.gitignore': 'node_modules\n',
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          allowImportingTsExtensions: true,
          noEmit: true,
        },
        include: ['src'],
      }),
      'src/wagmi.d.ts': [
        "declare module '@wagmi/core' {",
        '  export type Config = { readonly id: string }',
        '  export type Client = { readonly chain: { readonly id: number } }',
        '  export const getPublicClient: (config: Config) => Client | undefined',
        '  export const getWalletClient: (config: Config) => Promise<Client>',
        '}',
        "declare module '@wagmi/core/actions' {",
        "  export { getPublicClient, getWalletClient } from '@wagmi/core'",
        '}',
        '',
      ].join('\n'),
      'src/config.ts':
        "import type { Config } from '@wagmi/core'\nexport const config: Config = { id: 'app' }\n",
    })
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(
      realpathSync(join(packageDir, 'node_modules', 'neverthrow')),
      join(root, 'node_modules', 'neverthrow'),
    )
    write(root, after)
    return runCli(root, base)
      .findings.filter((finding) => RULES.has(finding.rule))
      .map((finding) => ({
        at: `${finding.path}:${finding.line} ${finding.rule}`,
        message: finding.message,
      }))
  }

  const change = (
    after: Readonly<Record<string, string>>,
    before: Readonly<Record<string, string>> = {},
  ): ReadonlyArray<string> =>
    changeWithMessages(after, before).map((finding) => finding.at)

  const file = (lines: ReadonlyArray<string>): string =>
    [...HEADER, ...lines, ''].join('\n')

  it('reports a getter in an arrow whose inferred return is a ResultAsync, once', () => {
    expect(change({ 'src/chain.ts': file(INFERRED) })).toEqual([
      'src/chain.ts:6 agent/safe-client-accessor-inferred',
    ])
  })

  it('reports nothing for the same getter on a line the change leaves alone', () => {
    expect(
      change(
        { 'src/chain.ts': file([...INFERRED, 'export const SECOND = 2']) },
        { 'src/chain.ts': file(INFERRED) },
      ),
    ).toEqual([])
  })

  it('leaves a function whose ResultAsync return is written, and an arrow inside it, to the plugin', () => {
    expect(
      change({
        'src/chain.ts': file([
          'export const chainOf = (): ResultAsync<number | undefined, never> => {',
          '  const client = getPublicClient(config)',
          '  return okAsync(client?.chain.id)',
          '}',
          'export const later = (): ResultAsync<() => unknown, never> =>',
          '  okAsync(() => okAsync(getPublicClient(config)))',
        ]),
      }),
    ).toEqual([
      'src/chain.ts:6 plugin/safe-client-accessor',
      'src/chain.ts:10 plugin/safe-client-accessor',
    ])
  })

  it('passes a getter lifted with fromPromise', () => {
    expect(
      change({
        'src/chain.ts': file([
          'export const walletOf = () => fromPromise(getWalletClient(config), toError)',
        ]),
      }),
    ).toEqual([])
  })

  it('passes the accessor itself: the client as ok beside an err', () => {
    expect(
      change({
        'src/chain.ts': file([
          'export const publicClient = () => {',
          '  const client = getPublicClient(config)',
          "  return client === undefined ? err(new Error('no client')) : ok(client)",
          '}',
        ]),
      }),
    ).toEqual([])
  })

  it('passes a getter in a function whose inferred return is a plain promise of a client', () => {
    expect(
      change({
        'src/chain.ts': file([
          'export const walletOf = async () => getWalletClient(config)',
        ]),
      }),
    ).toEqual([])
  })

  it.each([
    [
      'okAsync beside errAsync',
      [
        'export const clientOf = () => {',
        '  const client = getPublicClient(config)',
        "  return client ? okAsync(client) : errAsync(new Error('no client'))",
        '}',
      ],
    ],
    [
      'okAsync beside err',
      [
        'export const clientOf = () => {',
        '  const client = getPublicClient(config)',
        "  if (!client) return err(new Error('no client'))",
        '  return okAsync(client)',
        '}',
      ],
    ],
    [
      'the error returned through a helper',
      [
        "const missingClient = () => err(new Error('no client'))",
        'export const clientOf = () => {',
        '  const client = getPublicClient(config)',
        '  if (!client) return missingClient()',
        '  return ok(client)',
        '}',
      ],
    ],
    [
      'the client inside an object given to ok',
      [
        'export const clientOf = (chainId: number) => {',
        '  const client = getPublicClient(config)',
        "  return client === undefined ? err(new Error('no client')) : ok({ client, chainId })",
        '}',
      ],
    ],
  ])('passes the accessor itself with %s', (_form, lines) => {
    expect(change({ 'src/chain.ts': file(lines) })).toEqual([])
  })

  it('reports a getter imported from @wagmi/core/actions, and says what to write for each getter', () => {
    expect(
      changeWithMessages({
        'src/chain.ts': [
          "import { getPublicClient, getWalletClient } from '@wagmi/core/actions'",
          "import { err, ok, okAsync } from 'neverthrow'",
          "import { config } from './config.ts'",
          'export const chainOf = () => okAsync(getPublicClient(config)?.chain.id)',
          'export const signerOf = async () => {',
          '  const wallet = await getWalletClient(config)',
          "  return wallet.chain.id > 0 ? ok(wallet.chain.id) : err(new Error('no chain'))",
          '}',
          '',
        ].join('\n'),
      }),
    ).toEqual([
      {
        at: 'src/chain.ts:4 agent/safe-client-accessor-inferred',
        message:
          'Take the client from the safe accessor, which yields a Result: `safeGetClient` from `@/lib/wagmi/helpers` in the Manager and the Portal, or a function of your own that returns the client in `ok` and its absence as an error.',
      },
      {
        at: 'src/chain.ts:6 agent/safe-client-accessor-inferred',
        message:
          'Lift this getter into the Result with fromPromise, so that its rejection, such as no wallet connected, becomes an error value; or take the client from a function of your own that does so.',
      },
    ])
  })

  it('reports nothing in a test file', () => {
    expect(change({ 'src/chain.test.ts': file(INFERRED) })).toEqual([])
  })
})

describe('test support folders are test kinds', () => {
  const EMPTY_CATCH =
    'export const run = (task: () => void): void => {\n  try {\n    task()\n  } catch {}\n}\n'

  it.each([
    [
      'apps/manager/src/features/f/__mocks__/run.ts',
      'apps/manager/src/features/f/run.ts',
    ],
    ['packages/utils/src/f/__tests__/run.ts', 'packages/utils/src/f/run.ts'],
    ['apps/manager/.storybook/run.ts', 'apps/manager/run.ts'],
  ])(
    'does not report a source rule in %s, but does beside it in %s',
    (support, source) => {
      const { root, base } = commitRepo({
        'apps/manager/src/base.ts': 'export const BASE = 1\n',
      })
      write(root, { [support]: EMPTY_CATCH, [source]: EMPTY_CATCH })

      const report = runCli(root, base)

      expect(report.errors).toEqual([])
      expect(
        report.findings
          .filter((finding) => finding.rule === 'plugin/no-empty-catch')
          .map((finding) => [finding.path, finding.severity]),
      ).toEqual([[source, 'error']])
      expect(
        report.findings
          .filter((finding) => finding.path === support)
          .every((finding) => finding.severity === 'warning'),
      ).toBe(true)
    },
  )
})

describe('plugin/error-class-from-tagged-error', () => {
  const RULE = 'plugin/error-class-from-tagged-error'

  const ruleFindings = (
    report: Report,
  ): ReadonlyArray<readonly [string, number]> =>
    report.findings
      .filter((finding) => finding.rule === RULE)
      .map((finding) => [finding.path, finding.line] as const)

  it('reports a plain Error, globalThis.Error or TypeError subclass the change adds to the Portal', () => {
    const { root, base } = commitRepo({
      'apps/portal/src/base.ts': 'export const BASE = 1\n',
    })
    write(root, {
      'apps/portal/src/errors.ts': [
        'export class FooError extends Error {}',
        'export class GlobalFooError extends globalThis.Error {}',
        'export class FooTypeError extends TypeError {}',
        '',
      ].join('\n'),
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(ruleFindings(report)).toEqual([
      ['apps/portal/src/errors.ts', 1],
      ['apps/portal/src/errors.ts', 2],
      ['apps/portal/src/errors.ts', 3],
    ])
  })

  it('does not report a plain Error subclass on a line the change does not touch', () => {
    const { root, base } = commitRepo({
      'apps/portal/src/errors.ts': 'export class FooError extends Error {}\n',
    })
    write(root, {
      'apps/portal/src/errors.ts':
        'export class FooError extends Error {}\nexport const NEXT = 2\n',
    })

    expect(ruleFindings(runCli(root, base))).toEqual([])
  })

  it('passes a TaggedError, another base, an interface, a test, packages/config and the TaggedError base file', () => {
    const { root, base } = commitRepo({
      'apps/portal/src/base.ts': 'export const BASE = 1\n',
    })
    write(root, {
      'apps/portal/src/tagged.ts': [
        "import { TaggedError } from '@ens-apps/utils/neverthrow'",
        "import { HTTPException } from 'hono/http-exception'",
        "export class FooError extends TaggedError('FooError')<{ cause: unknown }> {}",
        'export class NotFound extends HTTPException {}',
        'export interface ErrorShape extends Error {',
        '  readonly code: number',
        '}',
        '',
      ].join('\n'),
      'apps/portal/src/errors.test.ts':
        'export class FooError extends Error {}\n',
      'packages/config/src/errors.ts':
        'export class NetworkConfigError extends Error {}\n',
      'packages/utils/src/neverthrow/error-classes.ts':
        'export class YieldableError extends globalThis.Error {}\n',
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(ruleFindings(report)).toEqual([])
  })
})

describe('a module-level constant computed from numbers', () => {
  const RULE = 'plugin/constants-upper-snake'
  const ONE_DAY = 'export const oneDayMs = 24 * 60 * 60 * 1000'
  const BASE = {
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
      },
      include: ['src'],
    }),
    'src/units.ts': [
      'export const WEI_PER_ETH = 10n ** 18n',
      'export const LIMITS = { max: 3 } as const',
      'export const DAY_SECONDS = 86_400',
      '',
    ].join('\n'),
  }

  /** Commits `before` over BASE, writes `after` over it: this rule's findings, with their paths, lines and reasons. */
  const change = (
    before: Readonly<Record<string, string>>,
    after: Readonly<Record<string, string>>,
  ) => {
    const { root, base } = commitRepo({ ...BASE, ...before })
    write(root, after)
    return runCli(root, base)
      .findings.filter((f) => f.rule === RULE)
      .map((f) => [f.path, f.line, f.reason])
  }

  it('reports a constant of milliseconds added under a lower-case name, once', () => {
    expect(change({}, { 'src/time.ts': `${ONE_DAY}\n` })).toEqual([
      ['src/time.ts', 1, 'changed-line'],
    ])
  })

  it('reports a fee built from BigInt and an UPPER_SNAKE constant', () => {
    expect(
      change(
        {},
        {
          'src/fee.ts': [
            "import { WEI_PER_ETH } from './units'",
            'export const fee = BigInt(5) * WEI_PER_ETH',
            '',
          ].join('\n'),
        },
      ),
    ).toEqual([['src/fee.ts', 2, 'changed-line']])
  })

  it('reports nothing for the same constant on a line the change leaves alone', () => {
    expect(
      change(
        { 'src/time.ts': `${ONE_DAY}\n` },
        {
          'src/time.ts': `${ONE_DAY}\nexport const ONE_HOUR_MS = 60 * 60 * 1000\n`,
        },
      ),
    ).toEqual([])
  })

  it('reports nothing for a string, another call, a member, a lower-case operand or a constant in a function', () => {
    expect(
      change(
        {},
        {
          'src/passing.ts': [
            "import { DAY_SECONDS, LIMITS } from './units'",
            'declare const offset: number',
            "export const label = 60 * Number('2')",
            "export const text = 60 * 60 + ' seconds'",
            'export const third = Math.floor(10 / 3)',
            'export const doubled = LIMITS.max * 2',
            'export const shifted = offset * 2',
            'export const ONE_WEEK_SECONDS = 7 * DAY_SECONDS',
            'export const later = () => {',
            '  const twoMinutesMs = 2 * 60 * 1000',
            '  return twoMinutesMs',
            '}',
            '',
          ].join('\n'),
        },
      ),
    ).toEqual([])
  })

  it('reports nothing for a local in a class expression, or in a block, loop or case at the top of a file', () => {
    expect(
      change(
        {},
        {
          'src/locals.ts': [
            'declare const enabled: boolean',
            'declare const mode: string',
            'export const Cache = class {',
            '  static {',
            '    const sizeBytes = 2 * 1024',
            '    console.log(sizeBytes)',
            '  }',
            '}',
            'if (enabled) {',
            '  const debugDelayMs = 2 * 1000',
            '  console.log(debugDelayMs)',
            '}',
            'for (const item of [1, 2]) {',
            '  const scaled = 2 * 1000',
            '  console.log(item, scaled)',
            '}',
            'switch (mode) {',
            "  case 'slow':",
            '    const pollMs = 2 * 1000',
            '    console.log(pollMs)',
            '    break',
            '  default:',
            '    const retries = 3',
            '    console.log(retries)',
            '}',
            '',
          ].join('\n'),
        },
      ),
    ).toEqual([])
  })

  it('reports nothing in a test file, which the rule leaves out', () => {
    expect(change({}, { 'src/time.test.ts': `${ONE_DAY}\n` })).toEqual([])
  })
})

describe('a state of two variants, or one a generic holds', () => {
  const RULE = 'agent/match-state-variants'
  const CONFIG = JSON.stringify({
    compilerOptions: {
      strict: true,
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
    },
    include: ['src'],
  })
  const WITH_MATCH = JSON.stringify({ dependencies: { 'ts-pattern': '5' } })
  const panel = (rows: ReadonlyArray<string>): string =>
    [
      'const Spinner = () => <span />',
      "export const Panel = ({ status }: { readonly status: 'idle' | 'running' }) => (",
      '  <div>',
      ...rows,
      '  </div>',
      ')',
      '',
    ].join('\n')
  const SPINNER = "    {status === 'running' ? <Spinner /> : <b />}"

  /** Runs a change that writes `after` over `before`: this rule's findings and their reasons. */
  const change = (
    before: Readonly<Record<string, string>>,
    after: Readonly<Record<string, string>>,
  ) => {
    const { root, base } = commitRepo({
      'tsconfig.json': CONFIG,
      'package.json': WITH_MATCH,
      ...before,
    })
    write(root, after)
    return runCli(root, base)
      .findings.filter((f) => f.rule === RULE)
      .map((f) => [f.path, f.line, f.reason])
  }

  it("reports a ternary render added on a state of 'idle' | 'running', once", () => {
    expect(
      change(
        { 'src/Panel.tsx': panel([]) },
        { 'src/Panel.tsx': panel([SPINNER]) },
      ),
    ).toEqual([['src/Panel.tsx', 4, 'changed-line']])
  })

  it('reports nothing for it in a package whose package.json lists no ts-pattern', () => {
    expect(
      change(
        { 'src/Panel.tsx': panel([]) },
        { 'package.json': '{}', 'src/Panel.tsx': panel([SPINNER]) },
      ),
    ).toEqual([])
  })

  it('reports nothing for a ternary child that renders one variant or nothing, as for a lone &&', () => {
    expect(
      change(
        { 'src/Panel.tsx': panel([]) },
        {
          'src/Panel.tsx': panel([
            "    {status === 'running' ? <Spinner /> : null}",
          ]),
        },
      ),
    ).toEqual([])
  })

  it('reports a ternary with a null branch passed as an argument', () => {
    expect(
      change(
        { 'src/base.ts': 'export const BASE = 1\n' },
        {
          'src/preview.ts': [
            "declare const state: { readonly step: 'select' } | { readonly step: 'crop'; readonly file: string }",
            'declare const useObjectUrl: (file: string | null) => string',
            "export const previewUrl = useObjectUrl(state.step === 'crop' ? state.file : null)",
            '',
          ].join('\n'),
        },
      ),
    ).toEqual([['src/preview.ts', 3, 'changed-line']])
  })

  it('reports nothing for a lone && render on it', () => {
    expect(
      change(
        { 'src/Panel.tsx': panel([]) },
        {
          'src/Panel.tsx': panel(["    {status === 'running' && <Spinner />}"]),
        },
      ),
    ).toEqual([])
  })

  it('reports nothing for the same render on a line the change leaves alone', () => {
    expect(
      change(
        { 'src/Panel.tsx': panel([SPINNER]) },
        { 'src/Panel.tsx': `export const other = 1\n${panel([SPINNER])}` },
      ),
    ).toEqual([])
  })

  it("reports a value typed by a generic whose constraint is 'a' | 'b' | 'c'", () => {
    expect(
      change(
        { 'src/base.ts': 'export const BASE = 1\n' },
        {
          'src/pick.ts':
            "export const pick = <S extends 'a' | 'b' | 'c'>(value: S) =>\n  value === 'a' ? 1 : 2\n",
        },
      ),
    ).toEqual([['src/pick.ts', 2, 'changed-line']])
  })

  it("reports nothing for a two-variant type field, nor for 'asc' | 'desc'", () => {
    expect(
      change(
        { 'src/base.ts': 'export const BASE = 1\n' },
        {
          'src/sort.ts': [
            "declare const field: { readonly type: 'text' | 'email' }",
            "declare const order: 'asc' | 'desc'",
            "export const isEmail = field.type === 'email' ? 1 : 2",
            "export const sign = order === 'asc' ? 1 : -1",
            '',
          ].join('\n'),
        },
      ),
    ).toEqual([])
  })

  it('reports nothing in a test file, which the rule leaves out', () => {
    expect(
      change(
        { 'src/Panel.tsx': panel([]) },
        { 'src/Panel.test.tsx': panel([SPINNER]) },
      ),
    ).toEqual([])
  })
})

describe('an abbreviated name', () => {
  const RULE = 'agent/no-vague-names'
  const BASE = {
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
        lib: ['ES2022', 'DOM'],
      },
      include: ['src'],
    }),
    'src/libraries.d.ts': [
      "declare module 'node:http' {",
      '  export type RequestListener = (req: { readonly url?: string }, res: { end(body: string): void }) => void',
      '  export function createServer(listener: RequestListener): unknown',
      '}',
      "declare module 'drizzle-orm' {",
      '  export function desc(column: string): string',
      '}',
      "declare module 'hono' {",
      '  export interface Context {',
      '    readonly req: { readonly url: string }',
      '  }',
      '}',
      '',
    ].join('\n'),
    'src/existing.ts': 'export const idx = 0\n',
  }

  /** Commits BASE, writes `after` over it: this rule's findings, with their paths, lines and messages. */
  const change = (after: Readonly<Record<string, string>>) => {
    const { root, base } = commitRepo(BASE)
    write(root, after)
    return runCli(root, base)
      .findings.filter((f) => f.rule === RULE)
      .map((f) => [f.path, f.line, f.message])
  }

  it('reports a new abbreviated name once, with its full word', () => {
    expect(change({ 'src/added.ts': 'export const idx = 0\n' })).toEqual([
      [
        'src/added.ts',
        1,
        '`idx` is an abbreviation. Write it out as `index`, or name the value for its meaning in the domain.',
      ],
    ])
  })

  it('reports an abbreviated parameter', () => {
    expect(
      change({
        'src/added.ts':
          'export const read = (opts: { readonly id: string }) => opts.id\n',
      }).map(([path, line]) => [path, line]),
    ).toEqual([['src/added.ts', 1]])
  })

  it('reports nothing for an abbreviated name on an untouched line', () => {
    expect(
      change({
        'src/existing.ts': 'export const total = 1\nexport const idx = 0\n',
      }),
    ).toEqual([])
  })

  it('reports, in a linted file, nothing for a name the code does not choose, an idiom or a full word', () => {
    expect(
      change({
        'src/added.ts': [
          "import { createServer } from 'node:http'",
          "import { desc } from 'drizzle-orm'",
          "import type { Context } from 'hono'",
          "export const newestFirst = desc('createdAt')",
          'export const path = (context: Context) => context.req.url',
          'export const url = ({ req }: Context) => req.url',
          "export const server = createServer((req, response) => response.end(req.url ?? ''))",
          'export const sum = (values: readonly number[]) => values.reduce((acc, value) => acc + value, 0)',
          'export const focus = (el: HTMLElement) => el.focus()',
          'export const run = (ctx: { readonly id: string }) => ctx.id',
          'export const show = (message: string, index: number) => message.at(index)',
          "export const direction = (desc: boolean) => (desc ? 'desc' : 'asc')",
          'export const cfg = 1',
          '',
        ].join('\n'),
      }).map(([path, line]) => [path, line]),
    ).toEqual([['src/added.ts', 13]])
  })

  it('reports nothing for a name read from its own property, a package callback or a declared module, typed or not', () => {
    expect(
      change({
        'src/forms.ts': [
          "import type { Context } from 'hono'",
          "import { onLine } from 'logger'",
          "import { register } from 'ts-source-lib'",
          'export const handle = (c: Context) => {',
          '  const req = c.req',
          '  return req.url',
          '}',
          'export const watch = () =>',
          '  onLine((line: { readonly msg: string }) => {',
          '    const msg = line.msg',
          '    return msg',
          '  })',
          'register((req, opts) => [req, opts])',
          '',
        ].join('\n'),
        'src/legacy.d.ts': [
          "declare module 'legacy-signer' {",
          '  export function sign(msg: string, opts?: { readonly hex: boolean }): string',
          '}',
          '',
        ].join('\n'),
        'loose/handle.ts': [
          'export const handle = (c: { readonly req: { readonly url: string } }): string => {',
          '  const req = c.req',
          '  return req.url',
          '}',
          '',
        ].join('\n'),
      }),
    ).toEqual([])
  })

  it('leaves a mock in a __mocks__ folder alone', () => {
    expect(
      change({
        'src/__mocks__/client.ts': 'export const resp = { ok: true }\n',
      }),
    ).toEqual([])
  })

  it('leaves test files alone, as the rule did before', () => {
    expect(change({ 'src/added.test.ts': 'export const idx = 0\n' })).toEqual(
      [],
    )
  })
})

describe('an effect on a mutation that a use…Mutation hook made', () => {
  const RULES: ReadonlySet<string> = new Set([
    'agent/no-effect-on-mutation-result',
    'plugin/no-effect-on-mutation-state',
  ])

  /** A repo whose base declares query-core's mutation results, a hook in its own file and `before` as src/Dialog.tsx. */
  const mutationRepo = (
    before: ReadonlyArray<string>,
  ): { readonly root: string; readonly base: string } =>
    commitRepo({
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
      // TanStack's results as query-core declares them.
      'src/tanstack.d.ts': [
        "declare module '@tanstack/query-core' {",
        '  export interface MutationObserverBaseResult<TData> { data: TData | undefined; error: Error | null; isError: boolean; isSuccess: boolean; isPending: boolean; mutate: () => void }',
        '  export interface QueryObserverBaseResult<TData> { data: TData | undefined; error: Error | null; isError: boolean }',
        '}',
        "type MutationResult = import('@tanstack/query-core').MutationObserverBaseResult<number>",
        'declare const useEffect: (effect: () => void, dependencies: ReadonlyArray<unknown>) => void',
        'declare const useMutation: (options: object) => MutationResult',
        "declare const useProfile: () => import('@tanstack/query-core').QueryObserverBaseResult<string>",
        'declare const toast: (text: string) => void',
        'interface RefObject<T> { current: T }',
        'declare const useRef: <T>(initial: T) => RefObject<T>',
        'declare const useLayoutEffect: typeof useEffect',
        '',
      ].join('\n'),
      'src/useSaveProfileMutation.ts':
        'export const useSaveProfileMutation = (): MutationResult => useMutation({})\n',
      'src/Dialog.tsx': before.join('\n'),
    })

  const head = [
    "import { useSaveProfileMutation } from './useSaveProfileMutation'",
    'export const Dialog = () => {',
    '  const save = useSaveProfileMutation()',
  ]
  const tail = ['  return null', '}', '']
  const savedEffect = [
    "  useEffect(() => { if (save.isSuccess) toast('saved') }, [save.isSuccess])",
  ]

  const found = (root: string, base: string): ReadonlyArray<string> =>
    runCli(root, base)
      .findings.filter((finding) => RULES.has(finding.rule))
      .map((finding) => `${finding.path}:${finding.line} ${finding.rule}`)

  it("reports an added effect on a hook's isSuccess once", () => {
    const { root, base } = mutationRepo([...head, ...tail])
    write(root, {
      'src/Dialog.tsx': [...head, ...savedEffect, ...tail].join('\n'),
    })

    expect(found(root, base)).toEqual([
      'src/Dialog.tsx:4 agent/no-effect-on-mutation-result',
    ])
  })

  it('reports nothing for the same effect on a line the change leaves alone', () => {
    const { root, base } = mutationRepo([...head, ...savedEffect, ...tail])
    write(root, {
      'src/Dialog.tsx': [
        ...head,
        ...savedEffect,
        '  toast("open")',
        ...tail,
      ].join('\n'),
    })

    expect(found(root, base)).toEqual([])
  })

  it("reports an effect on a hook's destructured error", () => {
    const { root, base } = mutationRepo([...head, ...tail])
    write(root, {
      'src/Dialog.tsx': [
        ...head,
        '  const { error } = useSaveProfileMutation()',
        '  useEffect(() => { if (error) toast(error.message) }, [error])',
        ...tail,
      ].join('\n'),
    })

    expect(found(root, base)).toEqual([
      'src/Dialog.tsx:5 agent/no-effect-on-mutation-result',
    ])
  })

  it('leaves an effect on a mutation useMutation( made in the same function to the plugin', () => {
    const { root, base } = mutationRepo([...head, ...tail])
    write(root, {
      'src/Dialog.tsx': [
        ...head,
        '  const local = useMutation({})',
        "  useEffect(() => { if (local.isSuccess) toast('saved') }, [local.isSuccess])",
        ...tail,
      ].join('\n'),
    })

    expect(found(root, base)).toEqual([
      'src/Dialog.tsx:5 plugin/no-effect-on-mutation-state',
    ])
  })

  it("passes an effect on a hook's isPending and on a query's data", () => {
    const { root, base } = mutationRepo([...head, ...tail])
    write(root, {
      'src/Dialog.tsx': [
        ...head,
        '  const profile = useProfile()',
        "  useEffect(() => { if (save.isPending) toast('saving') }, [save.isPending])",
        '  useEffect(() => { if (profile.data) toast(profile.data) }, [profile.data])',
        ...tail,
      ].join('\n'),
    })

    expect(found(root, base)).toEqual([])
  })

  it('passes focus and scrolling through a ref, which needs the node on the page', () => {
    const { root, base } = mutationRepo([...head, ...tail])
    write(root, {
      'src/SaveError.tsx': [
        'export const SaveError = ({ mutation }: { readonly mutation: MutationResult }) => {',
        '  const alertRef = useRef<HTMLParagraphElement | null>(null)',
        '  useEffect(() => {',
        '    if (mutation.error !== null) alertRef.current?.focus()',
        '  }, [mutation.error])',
        '  return null',
        '}',
        '',
      ].join('\n'),
      'src/Dialog.tsx': [
        ...head,
        '  const profile = useProfile()',
        '  const alertRef = useRef<HTMLParagraphElement | null>(null)',
        '  const rowRef = useRef<HTMLLIElement | null>(null)',
        '  useLayoutEffect(() => {',
        '    if (save.isError) alertRef.current?.focus({ preventScroll: true })',
        '  }, [save.isError])',
        '  useEffect(() => {',
        "    if (save.data !== undefined && profile.data === String(save.data)) rowRef.current?.scrollIntoView({ block: 'nearest' })",
        '  }, [save.data, profile.data])',
        ...tail,
      ].join('\n'),
    })

    expect(found(root, base)).toEqual([])
  })

  it('reports focus through a ref beside a toast', () => {
    const { root, base } = mutationRepo([...head, ...tail])
    write(root, {
      'src/Dialog.tsx': [
        ...head,
        '  const alertRef = useRef<HTMLParagraphElement | null>(null)',
        '  useEffect(() => {',
        "    if (save.isError) { alertRef.current?.focus(); toast('failed') }",
        '  }, [save.isError])',
        ...tail,
      ].join('\n'),
    })

    expect(found(root, base)).toEqual([
      'src/Dialog.tsx:5 agent/no-effect-on-mutation-result',
    ])
  })

  it('reports nothing in a test file', () => {
    const { root, base } = mutationRepo([...head, ...tail])
    write(root, {
      'src/Dialog.test.tsx': [...head, ...savedEffect, ...tail].join('\n'),
    })

    expect(found(root, base)).toEqual([])
  })
})

describe('readonly fields: three inline types that pass', () => {
  const readonlyFindings = (report: Report): ReadonlyArray<string> =>
    report.findings
      .filter((finding) => finding.rule === 'plugin/readonly-members')
      .map((finding) => `${finding.path}:${finding.line} ${finding.severity}`)

  it('passes an error payload, a type that checks an as const value and a ref stand-in, and reports the plain field beside each', () => {
    const { root, base } = commitRepo({
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, {
      'src/errors.ts': [
        "import { TaggedError } from '@ens-apps/utils/neverthrow'",
        "export class ReadBalanceError extends TaggedError('ReadBalanceError')<{ cause: unknown }> {}",
        'export const readOwner = (input: { owner: string }) => input.owner',
        '',
      ].join('\n'),
      'src/labels.ts': [
        'export const labels = {',
        "  set: { title: 'Set' },",
        '} as const satisfies Record<string, { title: string }>',
        'export const plainLabels = {',
        "  set: { title: 'Set' },",
        '} satisfies Record<string, { title: string }>',
        '',
      ].join('\n'),
      'src/slots.test.ts': [
        'export const slots = [] as { current: unknown }[]',
        'export const count = (state: { total: number }) => state.total',
        '',
      ].join('\n'),
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect([...readonlyFindings(report)].sort()).toEqual([
      'src/errors.ts:3 error',
      'src/labels.ts:6 error',
      'src/slots.test.ts:2 warning',
    ])
  })
})

describe('no-shared-mutation: a React ref known by its type, a browser object by EventTarget', () => {
  const RULE = 'agent/no-shared-mutation'
  // The declarations these files use, in the shape @types/react 19 gives them.
  const REACT_TYPES = [
    'export = React',
    'export as namespace React',
    'declare namespace React {',
    '  interface RefObject<T> { current: T }',
    '  interface MutableRefObject<T> { current: T }',
    '  function useRef<T>(initialValue: T): RefObject<T>',
    '  interface SyntheticEvent<T = Element> { currentTarget: EventTarget & T; target: EventTarget }',
    '  interface ChangeEvent<T = Element> extends SyntheticEvent<T> { target: EventTarget & T }',
    '  interface UIEvent<T = Element> extends SyntheticEvent<T> {}',
    '}',
    '',
  ].join('\n')
  const IMPORT =
    "import { type ChangeEvent, type MutableRefObject, type RefObject, type UIEvent, useRef } from 'react'"
  const PASSING = [
    'export const countAll = (names: ReadonlyArray<string>) => names.reduce((counts, name) => counts.set(name, (counts.get(name) ?? 0) + 1), new Map<string, number>())',
    'export const reversed = (values: ReadonlyArray<number>) => values.reduceRight<number[]>((list, value) => { list.push(value); return list }, [])',
    'export const byId = (rows: ReadonlyArray<{ id: string }>) => rows.reduce<Record<string, { id: string }>>((index, row) => { index[row.id] = row; return index }, {})',
    'export const useLoop = () => { const animationRef = useRef({ startMs: 0, origin: 0 }); return (startMs: number) => { const animation = animationRef.current; animation.startMs = startMs; animationRef.current.origin = 1 } }',
    'export const resetScroll = (props: { readonly scrollRef: RefObject<{ top: number }> }) => { props.scrollRef.current.top = 0 }',
    'export const bump = (countRef: MutableRefObject<{ count: number }> | null) => { if (countRef !== null) countRef.current.count += 1 }',
    "export const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => { event.target.value = '' }",
    'export const handleScroll = (event: UIEvent<HTMLDivElement>) => { event.currentTarget.scrollTop = 0 }',
    "export const clearInput = (event: ChangeEvent<HTMLInputElement>) => { const input = event.target; input.value = '' }",
  ]
  const REPORTED = [
    'export const nextPage = (pagination: { current: { page: number } }) => { pagination.current.page += 1 }',
    'export const showPage = (pagination: { current: { page: number } }) => { const shown = pagination.current; shown.page = 1 }',
    'const counter = { current: { count: 0 } }; export const count = () => { counter.current.count += 1 }',
    'export const twoSteps = (countRef: RefObject<{ count: number }>) => { const held = countRef.current; const again = held; again.count = 1 }',
    'export const later = (countRef: RefObject<{ count: number }>) => { const held = countRef.current; return () => { held.count = 1 } }',
    "export const clearHash = (options: { url: URL }) => { options.url.hash = '' }",
    "export const post = (options: { init: RequestInit }) => { options.init.method = 'POST' }",
    "export const clearTarget = (event: { target: { value: string } }) => { event.target.value = '' }",
  ]

  it('passes the reduce, ref and event-target forms and reports the look-alikes', () => {
    const { root, base } = commitRepo({
      '.gitignore': 'node_modules\n',
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'ES2022',
          lib: ['ES2023', 'DOM'],
          module: 'ESNext',
          moduleResolution: 'bundler',
        },
        include: ['src'],
      }),
      'src/index.ts': 'export {}\n',
    })
    write(root, {
      'node_modules/@types/react/index.d.ts': REACT_TYPES,
      'src/passing.ts': `${[IMPORT, ...PASSING].join('\n')}\n`,
      'src/reported.ts': `${[IMPORT, ...REPORTED].join('\n')}\n`,
    })

    const report = runCli(root, base)
    const found = report.findings
      .filter((finding) => finding.rule === RULE)
      .map((finding) => `${finding.path}:${finding.line}`)

    expect(report.errors).toEqual([])
    expect(found).toEqual(
      REPORTED.map((_, index) => `src/reported.ts:${index + 2}`),
    )
  })
})

describe('an effect on a same-function mutation that only moves focus or scrolls', () => {
  const PLUGIN = 'plugin/no-effect-on-mutation-state'

  const pluginFindings = (
    files: Readonly<Record<string, string>>,
  ): ReadonlyArray<string> => {
    const { root, base } = commitRepo({
      'src/base.ts': 'export const BASE = 1\n',
    })
    write(root, files)
    return runCli(root, base)
      .findings.filter((finding) => finding.rule === PLUGIN)
      .map((finding) => `${finding.path}:${finding.line}`)
  }

  const header = [
    "import { useMutation } from '@tanstack/react-query'",
    "import { useEffect, useRef, useState } from 'react'",
    'declare const save: () => Promise<string>',
  ]

  it('passes focus on an error alert and a saved row scrolled into view', () => {
    expect(
      pluginFindings({
        'src/Dialog.tsx': [
          ...header,
          'export const Dialog = ({ shown }: { readonly shown: string }) => {',
          '  const mutation = useMutation({ mutationFn: save })',
          '  const alertRef = useRef<HTMLParagraphElement>(null)',
          '  const rowRef = useRef<HTMLLIElement>(null)',
          '  useEffect(() => {',
          '    if (mutation.error !== null) alertRef.current?.focus()',
          '  }, [mutation.error])',
          '  useEffect(() => {',
          "    if (mutation.data === shown) rowRef.current?.scrollIntoView({ block: 'nearest' })",
          '  }, [mutation.data, shown])',
          '  return <li ref={rowRef}><p ref={alertRef}>{shown}</p></li>',
          '}',
          '',
        ].join('\n'),
      }),
    ).toEqual([])
  })

  it('reports focus beside setting state', () => {
    expect(
      pluginFindings({
        'src/Dialog.tsx': [
          ...header,
          'export const Dialog = () => {',
          '  const mutation = useMutation({ mutationFn: save })',
          '  const alertRef = useRef<HTMLParagraphElement>(null)',
          '  const [isShown, setShown] = useState(false)',
          '  useEffect(() => {',
          '    if (mutation.isError) { alertRef.current?.focus(); setShown(true) }',
          '  }, [mutation.isError])',
          '  return isShown ? <p ref={alertRef}>failed</p> : null',
          '}',
          '',
        ].join('\n'),
      }),
    ).toEqual(['src/Dialog.tsx:8'])
  })

  it("passes a child's effect focusing a ref its parent made", () => {
    expect(
      pluginFindings({
        'src/Alert.tsx': [
          ...header,
          "import type { RefObject } from 'react'",
          'export const Alert = ({ alertRef }: { readonly alertRef: RefObject<HTMLParagraphElement | null> }) => {',
          '  const mutation = useMutation({ mutationFn: save })',
          '  useEffect(() => {',
          '    if (mutation.isError) alertRef.current?.focus()',
          '  }, [mutation.isError, alertRef])',
          '  return <button type="button" onClick={() => mutation.mutate()}>Save</button>',
          '}',
          '',
        ].join('\n'),
      }),
    ).toEqual([])
  })

  it('reports focus beside navigate, and a click on the ref', () => {
    expect(
      pluginFindings({
        'src/Dialog.tsx': [
          ...header,
          'declare const useNavigate: () => (to: string) => void',
          'export const Dialog = () => {',
          '  const mutation = useMutation({ mutationFn: save })',
          '  const navigate = useNavigate()',
          '  const linkRef = useRef<HTMLAnchorElement>(null)',
          '  useEffect(() => {',
          "    if (mutation.isSuccess) setTimeout(() => { linkRef.current?.focus(); navigate('/done') })",
          '  }, [mutation.isSuccess, navigate])',
          '  useEffect(() => {',
          '    if (mutation.isSuccess) linkRef.current?.click()',
          '  }, [mutation.isSuccess])',
          '  return <a ref={linkRef} href="/done">done</a>',
          '}',
          '',
        ].join('\n'),
      }),
    ).toEqual(['src/Dialog.tsx:9', 'src/Dialog.tsx:12'])
  })
})

describe('plugin/no-hand-written-page-links', () => {
  const RULE = 'plugin/no-hand-written-page-links'

  const findingsAfter = (
    before: Readonly<Record<string, string>>,
    after: Readonly<Record<string, string>>,
  ): Report => {
    const { root, base } = commitRepo(before)
    write(root, after)
    return runCli(root, base)
  }

  const ruleFindings = (report: Report): ReadonlyArray<string> =>
    report.findings
      .filter((finding) => finding.rule === RULE)
      .map((finding) => `${finding.path}:${finding.line}`)

  /** The text of a `${…}` placeholder around an expression, for code inside a string. */
  const placeholder = (expression: string): string => `${'$'}{${expression}}`

  const component = (anchor: string): string =>
    ['export const Links = () => (', `  ${anchor}`, ')', ''].join('\n')

  it('reports an anchor to a page of the app that the change adds, once and by this rule only', () => {
    const report = findingsAfter(
      { 'apps/manager/src/base.ts': 'export const BASE = 1\n' },
      {
        'apps/manager/src/Links.tsx': component(
          '<a href="/dashboard">Dashboard</a>',
        ),
      },
    )

    expect(report.errors).toEqual([])
    expect(
      report.findings
        .filter((finding) => finding.path === 'apps/manager/src/Links.tsx')
        .map((finding) => `${finding.rule} ${finding.line}`),
    ).toEqual([`${RULE} 2`])
    expect(
      report.findings.find((finding) => finding.rule === RULE)?.message,
    ).toContain('the typed `Link` with `reloadDocument`')
  })

  it('does not report the same anchor on a line the change does not touch', () => {
    const report = findingsAfter(
      {
        'apps/manager/src/Links.tsx': component(
          '<a href="/dashboard">Dashboard</a>',
        ),
      },
      {
        'apps/manager/src/Links.tsx': `${component('<a href="/dashboard">Dashboard</a>')}export const NEXT = 2\n`,
      },
    )

    expect(ruleFindings(report)).toEqual([])
  })

  it('reports a page path with a fragment, a built query or written into window.location', () => {
    const report = findingsAfter(
      { 'apps/portal/src/base.ts': 'export const BASE = 1\n' },
      {
        'apps/manager/src/Reading.tsx': component(
          '<a href="/library#reading-list">Reading list</a>',
        ),
        'apps/portal/src/Catalogue.tsx': [
          'declare const name: string',
          'export const Catalogue = () => (',
          `  <a href={\`/catalogue?title=${placeholder('encodeURIComponent(name)')}\`}>Catalogue</a>`,
          ')',
          '',
        ].join('\n'),
        'apps/manager/src/leave.ts': [
          'export const leave = (): void => {',
          "  window.location.href = '/garden-plans'",
          '}',
          '',
        ].join('\n'),
      },
    )

    expect(report.errors).toEqual([])
    expect([...ruleFindings(report)].sort()).toEqual([
      'apps/manager/src/Reading.tsx:2',
      'apps/manager/src/leave.ts:2',
      'apps/portal/src/Catalogue.tsx:3',
    ])
  })

  it('passes a file, an asset preload, a deep link, another origin, an anchor on the page, a download and the router', () => {
    const report = findingsAfter(
      { 'apps/portal/src/base.ts': 'export const BASE = 1\n' },
      {
        'apps/portal/src/Links.tsx': [
          'declare const name: string',
          'declare const url: string',
          'declare const Link: (props: { readonly to: string; readonly children: string }) => null',
          'export const Links = () => (',
          '  <div>',
          '    <link rel="preload" href="/art/sunrise.svg" as="image" />',
          '    <a href="/">Home</a>',
          '    <a href="https://ens.domains">Site</a>',
          '    <a href="//cdn.example/x">Cdn</a>',
          '    <a href="/favicon.ico">Icon</a>',
          '    <a href="/terms.pdf">Terms</a>',
          '    <a href="#names">Names</a>',
          '    <a href="/export/names" download>Export</a>',
          `    <a href={\`/og/${placeholder('name')}\`}>Image</a>`,
          '    <a href={url}>Url</a>',
          '    <Link to="/dashboard">Dashboard</Link>',
          '  </div>',
          ')',
          'export const openWallet = (): void => window.location.assign(url)',
          '',
        ].join('\n'),
        'apps/portal/src/Links.test.tsx': component(
          '<a href="/dashboard">Dashboard</a>',
        ),
        'apps/portal/src/Links.stories.tsx': component(
          '<a href="/dashboard">Dashboard</a>',
        ),
        'packages/ui/src/Links.tsx': component(
          '<a href="/dashboard">Dashboard</a>',
        ),
      },
    )

    expect(report.errors).toEqual([])
    expect(ruleFindings(report)).toEqual([])
  })

  it('passes a page path in a mock file and a fixture file', () => {
    const report = findingsAfter(
      { 'apps/manager/src/base.ts': 'export const BASE = 1\n' },
      {
        'apps/manager/src/NameRow.mock.ts':
          "export const openDashboard = (): void => window.location.assign('/dashboard')\n",
        'apps/manager/src/Row.fixture.ts': [
          'export const leave = (): void => {',
          "  window.location.href = '/dashboard'",
          '}',
          '',
        ].join('\n'),
      },
    )

    expect(report.errors).toEqual([])
    expect(ruleFindings(report)).toEqual([])
  })

  it('passes each path that is not a page by its first segment, and reports a page that only begins like one', () => {
    const prefixes = [
      'api',
      '.well-known',
      'cdn-cgi',
      'og',
      'rpc',
      'bundler',
      'paymaster',
      'orchestrator',
      'assets',
      'icons',
      'client',
    ]
    const report = findingsAfter(
      { 'apps/portal/src/base.ts': 'export const BASE = 1\n' },
      {
        'apps/portal/src/NotPages.tsx': [
          'export const NotPages = () => (',
          '  <div>',
          ...prefixes.map(
            (prefix) => `    <a href="/${prefix}/target">${prefix}</a>`,
          ),
          '    <a href="/apiary">Apiary</a>',
          '  </div>',
          ')',
          "export const signOut = (): void => window.location.assign('/api/auth/logout')",
          '',
        ].join('\n'),
      },
    )

    expect(report.errors).toEqual([])
    expect(ruleFindings(report)).toEqual([
      `apps/portal/src/NotPages.tsx:${prefixes.length + 3}`,
    ])
  })

  it('passes an anchor in a class error boundary and reports the same anchor in a function component', () => {
    const report = findingsAfter(
      { 'apps/manager/src/base.ts': 'export const BASE = 1\n' },
      {
        'apps/manager/src/ErrorBoundary.tsx': [
          "import { Component, type ReactNode } from 'react'",
          'type BoundaryProps = { readonly children: ReactNode }',
          'type BoundaryState = { readonly failed: boolean }',
          'export class AppErrorBoundary extends Component<BoundaryProps, BoundaryState> {',
          '  state: BoundaryState = { failed: false }',
          '  static getDerivedStateFromError(): BoundaryState {',
          '    return { failed: true }',
          '  }',
          '  render() {',
          '    return this.state.failed ? <a href="/dashboard">Back</a> : this.props.children',
          '  }',
          '}',
          '',
        ].join('\n'),
        'apps/manager/src/ErrorFallback.tsx': component(
          '<a href="/dashboard">Back</a>',
        ),
      },
    )

    expect(report.errors).toEqual([])
    expect(ruleFindings(report)).toEqual([
      'apps/manager/src/ErrorFallback.tsx:2',
    ])
  })
})

describe('the compiler stage holds changed code to strict mode', () => {
  /** A repo with one package of `compilerOptions`, its TypeScript linked in. */
  const compiledRepo = (
    compilerOptions: Readonly<Record<string, boolean>>,
    files: Readonly<Record<string, string>> = {},
  ): { readonly root: string; readonly base: string } => {
    const repo = commitRepo({
      ...files,
      '.gitignore': 'node_modules\n',
      'package.json': '{}',
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          noUncheckedIndexedAccess: true,
          ...compilerOptions,
        },
        include: ['src'],
      }),
      'src/base.ts': 'export const BASE = 1\n',
    })
    mkdirSync(join(repo.root, 'node_modules'))
    symlinkSync(
      realpathSync(join(packageDir, 'node_modules', 'typescript')),
      join(repo.root, 'node_modules', 'typescript'),
    )
    return repo
  }

  const compilerFindings = (report: Report): ReadonlyArray<string> =>
    report.findings
      .filter((finding) => /^TS\d+$/u.test(finding.rule))
      .map((finding) => `${finding.path}:${finding.line} ${finding.rule}`)

  const UNTYPED_PARAMETER = 'export function keep(value) {}\n'

  it('reports an implicit any a change adds where the tsconfig turns strict mode off', () => {
    const { root, base } = compiledRepo({ strict: false })
    write(root, {
      'src/keep.ts': UNTYPED_PARAMETER,
      'src/twice.ts': 'export const twice = (count: number) => count * 2\n',
    })

    const { report, status } = runCliWithStatus(root, base)

    expect(report.errors).toEqual([])
    expect(compilerFindings(report)).toEqual(['src/keep.ts:1 TS7006'])
    expect(status).toBe(1)
  })

  it('leaves the same code alone on a line the change does not touch', () => {
    const { root, base } = compiledRepo(
      { strict: false },
      { 'src/keep.ts': UNTYPED_PARAMETER },
    )
    write(root, {
      'src/keep.ts': `${UNTYPED_PARAMETER}export const ADDED = 2\n`,
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(compilerFindings(report)).toEqual([])
  })

  it('reports a missing null check where the tsconfig keeps strict mode but turns null checks off', () => {
    const { root, base } = compiledRepo({
      strict: true,
      strictNullChecks: false,
    })
    write(root, {
      'src/size.ts':
        'export const size = (text: string | null): number => text.length\n',
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(compilerFindings(report)).toEqual(['src/size.ts:1 TS18047'])
  })

  /** The plain-text report the command prints for `root`, measured from `base`. */
  const reportText = (root: string, base: string): string =>
    spawnSync(
      process.execPath,
      [
        '--experimental-strip-types',
        '--disable-warning=ExperimentalWarning',
        join(packageDir, 'src', 'cli.ts'),
        '--repo',
        root,
        '--base',
        base,
      ],
      { encoding: 'utf8' },
    ).stdout

  it.each([
    {
      kind: 'an implicit any',
      code: 'TS7006',
      source: UNTYPED_PARAMETER,
    },
    {
      kind: 'an index that gives an implicit any',
      code: 'TS7053',
      source:
        "const labels = { one: 'first' }\nexport const labelOf = (key: string): string => labels[key]\n",
    },
    {
      kind: 'a module without types',
      code: 'TS7016',
      source:
        "import untyped from 'untyped-lib'\nexport const value: number = untyped\n",
    },
    {
      kind: 'a possibly null value',
      code: 'TS18047',
      source:
        'export const size = (text: string | null): number => text.length\n',
    },
    {
      kind: 'a caught value of type unknown',
      code: 'TS18046',
      source: [
        'export const reasonOf = (run: () => void): string => {',
        '  try {',
        '    run()',
        "    return ''",
        '  } catch (error) {',
        '    return error.message',
        '  }',
        '}',
        '',
      ].join('\n'),
    },
    {
      kind: 'a property with no initializer',
      code: 'TS2564',
      source: 'export class Box {\n  size: number\n}\n',
    },
    {
      kind: 'an untyped this',
      code: 'TS2683',
      source:
        'export function label(prefix: string): string {\n  return prefix + this.name\n}\n',
    },
  ])(
    "says what to write instead for $kind, and gives no other kind's hint",
    ({ code, source }) => {
      const { root, base } = compiledRepo({ strict: false })
      write(root, {
        'src/added.ts': source,
        'node_modules/untyped-lib/package.json':
          '{ "name": "untyped-lib", "main": "index.js" }',
        'node_modules/untyped-lib/index.js': 'module.exports = 1\n',
      })

      const text = reportText(root, base)

      const own = COMPILER_HINTS.filter((entry) => entry.codes.includes(code))
      expect(own).toHaveLength(1)
      expect(text).toContain(` ${code} `)
      for (const entry of COMPILER_HINTS) {
        expect(text.includes(entry.hint)).toBe(entry.codes.includes(code))
      }
    },
  )

  it('does not compile a package whose tsconfig is strict', () => {
    const { root, base } = compiledRepo({ strict: true })
    write(root, { 'src/keep.ts': UNTYPED_PARAMETER })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(compilerFindings(report)).toEqual([])
  })
})

describe('an exported function that returns a plain value', () => {
  const RULE = 'agent/exported-plain-return-type'
  const TSCONFIG = JSON.stringify({
    compilerOptions: {
      strict: true,
      target: 'ES2022',
      lib: ['ES2023', 'DOM'],
      module: 'ESNext',
      moduleResolution: 'bundler',
    },
    include: ['src'],
  })
  const PASSING = [
    'export const isWide = (width: number): boolean => width > 1',
    "export const isText = (value: unknown): value is string => typeof value === 'string'",
    'export const isTall: (height: number) => boolean = (height) => height > 1',
    'export const toPair = (count: number) => ({ count })',
    'export const later = (count: number) => Promise.resolve(count > 1)',
    'export const Button = () => null',
  ]

  it('reports one added with no return type, a function declaration too, and passes the stated, the other kinds and test files', () => {
    const { root, base } = commitRepo({
      '.gitignore': 'node_modules\n',
      'tsconfig.json': TSCONFIG,
      'src/old.ts': 'export const isOld = (count: number) => count > 1\n',
    })
    write(root, {
      'src/old.ts':
        'export const isOld = (count: number) => count > 1\nexport const limit = 2\n',
      'src/open.ts': 'export const isOpen = (count: number) => count > 1\n',
      'src/label.ts':
        'export function label(count: number) {\n  return String(count)\n}\n',
      'src/passing.ts': `${PASSING.join('\n')}\n`,
      'src/open.test.ts':
        'export const isShut = (count: number) => count > 1\n',
    })

    const report = runCli(root, base)
    const found = report.findings
      .filter((finding) => finding.rule === RULE)
      .map((finding) => `${finding.path}:${finding.line}`)

    expect(report.errors).toEqual([])
    expect(found.toSorted()).toEqual(['src/label.ts:1', 'src/open.ts:1'])
    expect(
      report.findings.find((finding) => finding.rule === RULE)?.message,
    ).toContain("State this exported function's return type")
  })
})

describe('a Drizzle table imported outside the database folder', () => {
  const RULE = 'agent/tables-through-registry'
  const WORKER = 'workers/api-worker'
  const BASE = {
    [`${WORKER}/package.json`]: JSON.stringify({
      name: 'worker',
      imports: { '#*': './src/*' },
    }),
    [`${WORKER}/tsconfig.json`]: JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
        allowImportingTsExtensions: true,
        noEmit: true,
      },
      include: ['src'],
    }),
    [`${WORKER}/node_modules/drizzle-orm/package.json`]: JSON.stringify({
      name: 'drizzle-orm',
      exports: {
        '.': { types: './index.d.ts' },
        './pg-core': { types: './pg-core/index.d.ts' },
      },
    }),
    [`${WORKER}/node_modules/drizzle-orm/index.d.ts`]: [
      'export declare class Relations<T = unknown> { private readonly table: T }',
      'export declare const relations: <T>(table: T, config: () => object) => Relations<T>',
      '',
    ].join('\n'),
    [`${WORKER}/node_modules/drizzle-orm/pg-core/index.d.ts`]: [
      'export type TableConfig = { readonly name: string; readonly columns: object }',
      'export declare class PgTable<T extends TableConfig = TableConfig> {',
      '  private readonly config: T',
      "  readonly _: { readonly name: T['name'] }",
      '}',
      'export type AnyPgTable = PgTable',
      "export type PgTableWithColumns<T extends TableConfig> = PgTable<T> & T['columns']",
      'export declare const pgTable: <N extends string, C extends object>(name: N, columns: C) => PgTableWithColumns<{ name: N; columns: C }>',
      'export declare class PgEnum<V extends ReadonlyArray<string>> { readonly enumValues: V }',
      'export declare const pgEnum: <const V extends ReadonlyArray<string>>(name: string, values: V) => PgEnum<V>',
      "export declare const text: (name: string) => { readonly kind: 'text' }",
      '',
    ].join('\n'),
    [`${WORKER}/src/core/database/schema/auth.ts`]: [
      "import { relations } from 'drizzle-orm'",
      "import { pgTable, text } from 'drizzle-orm/pg-core'",
      "export const shelves = pgTable('shelves', { address: text('address') })",
      'export const shelvesRelations = relations(shelves, () => ({}))',
      '',
    ].join('\n'),
    [`${WORKER}/src/core/database/schema/notifications.ts`]: [
      "import { pgEnum, pgTable, text } from 'drizzle-orm/pg-core'",
      "export const deliveryStatus = pgEnum('delivery_status', ['sent', 'failed'])",
      "export type DeliveryStatus = 'sent' | 'failed'",
      "export const deliveries = pgTable('deliveries', { status: text('status') })",
      '',
    ].join('\n'),
    [`${WORKER}/src/core/database/schema/index.ts`]: [
      "export * from './auth.ts'",
      "export * from './notifications.ts'",
      '',
    ].join('\n'),
    [`${WORKER}/src/core/database/index.ts`]: [
      "import type { AnyPgTable } from 'drizzle-orm/pg-core'",
      "import * as schema from './schema/index.ts'",
      'export const TABLE: {',
      '  [K in keyof typeof schema as (typeof schema)[K] extends AnyPgTable ? K : never]: (typeof schema)[K]',
      '} = schema',
      "export * as schema from './schema/index.ts'",
      '',
    ].join('\n'),
    [`${WORKER}/src/services/existing.ts`]: [
      "import { shelves } from '#core/database/schema/auth.js'",
      'export const existing = shelves',
      '',
    ].join('\n'),
  }

  /** Commits BASE, writes `after` over it: this rule's findings, as path and line. */
  const change = (after: Readonly<Record<string, string>>) => {
    const { root, base } = commitRepo(BASE)
    write(root, after)
    return runCli(root, base)
      .findings.filter((f) => f.rule === RULE)
      .map((f) => [f.path, f.line])
  }

  it('reports a table imported from its schema file, once', () => {
    expect(
      change({
        [`${WORKER}/src/services/favorites.ts`]: [
          "import { deliveries } from '#core/database/schema/notifications.js'",
          'export const column = deliveries',
          '',
        ].join('\n'),
      }),
    ).toEqual([[`${WORKER}/src/services/favorites.ts`, 1]])
  })

  it('reports no import already there on lines the change leaves alone', () => {
    expect(
      change({
        [`${WORKER}/src/services/existing.ts`]: `${BASE[`${WORKER}/src/services/existing.ts`]}export const ADDED = 1\n`,
      }),
    ).toEqual([])
  })

  it('reports a relative path, a renamed import and a namespace import of one schema file', () => {
    expect(
      change({
        [`${WORKER}/src/services/relative.ts`]: [
          "import { shelves as people } from '../core/database/schema/auth.ts'",
          'export const column = people',
          '',
        ].join('\n'),
        [`${WORKER}/src/services/namespace.ts`]: [
          "import * as notifications from '#core/database/schema/notifications.js'",
          'export const column = notifications',
          '',
        ].join('\n'),
      }),
    ).toEqual([
      [`${WORKER}/src/services/namespace.ts`, 1],
      [`${WORKER}/src/services/relative.ts`, 1],
    ])
  })

  it('passes TABLE, schema, types, an enum, a relations() value, the schema index and the database folder', () => {
    expect(
      change({
        [`${WORKER}/src/services/registry.ts`]: [
          "import { schema, TABLE } from '#core/database/index.js'",
          'const { shelves } = schema',
          'export const columns = [TABLE.shelves, schema.deliveries, shelves]',
          '',
        ].join('\n'),
        [`${WORKER}/src/services/types.ts`]: [
          "import type { DeliveryStatus } from '#core/database/schema/notifications.js'",
          "import { type shelves, shelvesRelations } from '#core/database/schema/auth.js'",
          "import { deliveryStatus } from '#core/database/schema/notifications.js'",
          "export const status: DeliveryStatus = 'sent'",
          'export type Shelves = typeof shelves',
          'export const values = [shelvesRelations, deliveryStatus]',
          '',
        ].join('\n'),
        [`${WORKER}/src/services/barrel.ts`]: [
          "import * as schema from '#core/database/schema/index.js'",
          "import { shelves } from '#core/database/schema/index.js'",
          'export const columns = [schema.shelves, shelves]',
          '',
        ].join('\n'),
        [`${WORKER}/src/core/database/schema/favorites.ts`]: [
          "import { pgTable, text } from 'drizzle-orm/pg-core'",
          "import { shelves } from './auth.ts'",
          "export const favorites = pgTable('favorites', { user_id: text('user_id') })",
          'export const owner = shelves',
          '',
        ].join('\n'),
        [`${WORKER}/src/services/accounts.test.ts`]: [
          "import { shelves } from '#core/database/schema/auth.js'",
          'export const column = shelves',
          '',
        ].join('\n'),
      }),
    ).toEqual([])
  })
})

describe('a Vitest suite in a file not named *.test.ts', () => {
  const RULE = 'agent/test-file-name'
  const SUITE = [
    "describe('flow', () => {",
    "  it('adds', () => {",
    '    expect(1 + 1).toBe(2)',
    '  })',
    '})',
    '',
  ].join('\n')
  const FROM_VITEST = "import { describe, expect, it } from 'vitest'\n"
  const BASE = { 'src/base.ts': 'export const BASE = 1\n' }

  const ruleFindings = (report: Report) =>
    report.findings
      .filter((f) => f.rule === RULE)
      .map((f) => [f.path, f.line, f.severity])

  it('reports an added spec file that imports its suite from Vitest, once', () => {
    const { root, base } = commitRepo({
      ...BASE,
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          module: 'ESNext',
          moduleResolution: 'bundler',
        },
        include: ['src'],
      }),
    })
    write(root, { 'src/flow.spec.ts': `${FROM_VITEST}${SUITE}${SUITE}` })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(ruleFindings(report)).toEqual([['src/flow.spec.ts', 2, 'error']])
    expect(report.findings.find((f) => f.rule === RULE)?.message).toBe(
      'Name this file flow.test.ts: a file holding a Vitest suite is named *.test.ts or *.test.tsx; type tests and benchmarks keep their own names.',
    )
  })

  it('fails the run for a Vitest suite added in a spec file, a test kind', () => {
    const { root, base } = commitRepo(BASE)
    write(root, { 'src/x.spec.ts': `${FROM_VITEST}${SUITE}` })

    const { report, status } = runCliWithStatus(root, base)

    expect(ruleFindings(report)).toEqual([['src/x.spec.ts', 2, 'error']])
    expect(status).toBe(1)
  })

  it('passes the run for a Playwright spec of the same name', () => {
    const { root, base } = commitRepo(BASE)
    write(root, {
      'src/x.spec.ts': [
        "import { expect, test } from '@playwright/test'",
        "test('opens', async ({ page }) => {",
        "  await page.goto('/')",
        "  await expect(page).toHaveTitle('ENS')",
        '})',
        '',
      ].join('\n'),
    })

    const { report, status } = runCliWithStatus(root, base)

    expect(report.errors).toEqual([])
    expect(ruleFindings(report)).toEqual([])
    expect(status).toBe(0)
  })

  it('reports a suite on globals, as globals: true gives them', () => {
    const { root, base } = commitRepo(BASE)
    write(root, { 'src/flow.spec.ts': SUITE })

    expect(ruleFindings(runCli(root, base))).toEqual([
      ['src/flow.spec.ts', 1, 'error'],
    ])
  })

  it.each([
    ['a test file', { 'src/flow.test.ts': `${FROM_VITEST}${SUITE}` }],
    [
      "a Playwright spec on Playwright's test",
      {
        'e2e/tests/flow.spec.ts': [
          "import { expect, test } from '@playwright/test'",
          "test.describe('flow', () => {",
          "  test('opens', async ({ page }) => {",
          "    await expect(page).toHaveTitle('ENS')",
          '  })',
          '})',
          "test('loads', async ({ page }) => {",
          "  await page.goto('/')",
          '})',
          '',
        ].join('\n'),
      },
    ],
    [
      'a suite helper that calls describe inside a function',
      {
        'src/test-utils/sharedSuite.ts': `${FROM_VITEST}export const runSharedSuite = () => {\n${SUITE}}\n`,
      },
    ],
    [
      'a setup file with a module-level beforeEach',
      {
        'src/test-utils/setup.ts':
          "import { beforeEach, vi } from 'vitest'\nbeforeEach(() => {\n  vi.restoreAllMocks()\n})\n",
      },
    ],
    [
      'a type test',
      {
        'src/types.test-d.ts':
          "import { expectTypeOf, test } from 'vitest'\ntest('types', () => {\n  expectTypeOf(1).toBeNumber()\n})\n",
      },
    ],
    [
      'a type test named *.spec-d.ts',
      {
        'src/types.spec-d.ts':
          "import { describe, expectTypeOf, test } from 'vitest'\ndescribe('types', () => {\n  test('numbers', () => {\n    expectTypeOf(1).toBeNumber()\n  })\n})\n",
      },
    ],
    [
      'a benchmark named *.bench.ts',
      {
        'src/parse.bench.ts':
          "import { bench, describe } from 'vitest'\ndescribe('parse', () => {\n  bench('parses', () => {\n    JSON.parse('{}')\n  })\n})\n",
      },
    ],
    [
      'a benchmark named *.benchmark.ts',
      {
        'src/parse.benchmark.ts':
          "import { bench, describe } from 'vitest'\ndescribe('parse', () => {\n  bench('parses', () => {\n    JSON.parse('{}')\n  })\n})\n",
      },
    ],
    [
      'a script on node:test',
      {
        'scripts/check.ts':
          "import { describe, it } from 'node:test'\ndescribe('check', () => {\n  it('runs', () => {})\n})\n",
      },
    ],
  ] as const)('passes %s', (_, files) => {
    const { root, base } = commitRepo(BASE)
    write(root, files)

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(ruleFindings(report)).toEqual([])
  })

  it.each([
    ['mybench.ts', 'mybench.test.ts'],
    ['contest.ts', 'contest.test.ts'],
  ] as const)(
    'reports %s, a name that only looks like an exempt one',
    (name, testName) => {
      const { root, base } = commitRepo(BASE)
      write(root, { [`src/${name}`]: `${FROM_VITEST}${SUITE}` })

      const report = runCli(root, base)

      expect(ruleFindings(report)).toEqual([[`src/${name}`, 2, 'error']])
      expect(report.findings.find((f) => f.rule === RULE)?.message).toBe(
        `Name this file ${testName}: a file holding a Vitest suite is named *.test.ts or *.test.tsx; type tests and benchmarks keep their own names.`,
      )
    },
  )

  it('reports a test file renamed to a name without .test., as an error', () => {
    const { root, base } = commitRepo({
      ...BASE,
      'src/flow.test.ts': `${FROM_VITEST}${SUITE}`,
    })
    renameSync(join(root, 'src/flow.test.ts'), join(root, 'src/flow.ts'))

    const { report, status } = runCliWithStatus(root, base)

    expect(ruleFindings(report)).toEqual([['src/flow.ts', 2, 'error']])
    expect(status).toBe(1)
  })

  it('passes a stray suite already in a file the change only edits', () => {
    const { root, base } = commitRepo({
      ...BASE,
      'src/flow.ts': `${FROM_VITEST}${SUITE}`,
    })
    write(root, {
      'src/flow.ts': `${FROM_VITEST}${SUITE}export const ADDED = 2\n`,
    })

    const report = runCli(root, base)

    expect(report.errors).toEqual([])
    expect(ruleFindings(report)).toEqual([])
  })
})
