import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ESLint } from 'eslint'
import { afterAll, describe, expect, it } from 'vitest'
import { runBiome } from '../src/biome.ts'
import { withoutDoubleReports } from '../src/doubleReports.ts'
import { untypedEslintConfig } from '../src/eslintConfig.ts'
import { biomeBin } from '../src/paths.ts'
import { runtimeBiomeConfig } from '../src/runtimeConfig.ts'
import type { Diagnostic } from '../src/types.ts'

const KEY_PLUGIN = 'plugin/no-literal-query-keys'
const TANSTACK_RULE = '@tanstack/query/prefer-query-options'
const TYPED_KEY =
  'Prefer referencing a queryKey from a queryOptions() result instead of typing it manually.'

/** A finding on one line of `text`, spanning `spanned` at its first occurrence after `after`. */
const findingAt = (
  text: string,
  spanned: string,
  finding: Pick<Diagnostic, 'tool' | 'rule' | 'message'>,
  after = 0,
): Diagnostic => {
  const offset = text.indexOf(spanned, after)
  const lineStart = text.lastIndexOf('\n', offset) + 1
  const line = text.slice(0, offset).split('\n').length
  const before = text.slice(lineStart, offset)
  const column =
    (finding.tool === 'biome' ? Array.from(before).length : before.length) + 1
  const width =
    finding.tool === 'biome' ? Array.from(spanned).length : spanned.length
  return {
    ...finding,
    path: 'src/refresh.ts',
    line,
    endLine: line,
    column,
    endColumn: column + width,
  }
}

const pluginAt = (text: string, spanned: string, after = 0): Diagnostic =>
  findingAt(
    text,
    spanned,
    { tool: 'biome', rule: KEY_PLUGIN, message: 'Take the key.' },
    after,
  )

const typedKeyAt = (text: string, spanned: string, after = 0): Diagnostic =>
  findingAt(
    text,
    spanned,
    { tool: 'eslint', rule: TANSTACK_RULE, message: TYPED_KEY },
    after,
  )

/** Biome's findings left when both tools' findings are the change's own. */
const kept = (
  text: string,
  biome: ReadonlyArray<Diagnostic>,
  eslint: ReadonlyArray<Diagnostic>,
): ReadonlyArray<Diagnostic> =>
  withoutDoubleReports({
    counted: [...biome, ...eslint],
    preExisting: [],
    texts: new Map([['src/refresh.ts', text]]),
  }).counted.filter((finding) => finding.tool === 'biome')

describe('withoutDoubleReports', () => {
  it('drops the plugin finding on the key of a filter TanStack reports', () => {
    const text =
      "queryClient.invalidateQueries({ queryKey: ['names', { name }] })\n"
    expect(
      kept(
        text,
        [pluginAt(text, "['names', { name }]")],
        [typedKeyAt(text, "{ queryKey: ['names', { name }] }")],
      ),
    ).toEqual([])
  })

  it('drops it for a key given by position, where both span the array', () => {
    const text = "queryClient.getQueryData(['names'] as const)\n"
    expect(
      kept(
        text,
        [pluginAt(text, "['names'] as const")],
        [typedKeyAt(text, "['names'] as const")],
      ),
    ).toEqual([])
  })

  it('matches the key after simple members and over several lines', () => {
    const text =
      "queryClient.invalidateQueries({\n  refetchType: 'all',\n  queryKey: [\n    'names',\n  ],\n})\n"
    const objectStart = text.indexOf('{')
    const typedKey: Diagnostic = {
      tool: 'eslint',
      rule: TANSTACK_RULE,
      message: TYPED_KEY,
      path: 'src/refresh.ts',
      line: 1,
      endLine: 6,
      column: objectStart + 1,
      endColumn: 2,
    }
    const array: Diagnostic = {
      tool: 'biome',
      rule: KEY_PLUGIN,
      message: 'Take the key.',
      path: 'src/refresh.ts',
      line: 3,
      endLine: 5,
      column: 13,
      endColumn: 4,
    }
    expect(kept(text, [array], [typedKey])).toEqual([])
  })

  it('keeps the other key on the same line, which TanStack does not report', () => {
    const text =
      "useQueryClient().invalidateQueries({ queryKey: ['names'] }); client.invalidateQueries({ queryKey: ['names'] })\n"
    const second = text.indexOf('client.invalidateQueries')
    const plugin = [
      pluginAt(text, "['names']"),
      pluginAt(text, "['names']", second),
    ]
    expect(
      kept(text, plugin, [typedKeyAt(text, "{ queryKey: ['names'] }")]),
    ).toEqual([plugin[1]])
  })

  it("keeps a key that only sits inside the filter, and drops the filter's own key after a predicate", () => {
    const text =
      "invalidateQueries({ predicate: (query) => isMatch(query, { queryKey: ['a', 'b'] }), queryKey: ['names'] })\n"
    const nested = pluginAt(text, "['a', 'b']")
    const own = pluginAt(text, "['names']")
    const filter = typedKeyAt(text, text.slice(text.indexOf('{'), -2))
    expect(kept(text, [nested, own], [filter])).toEqual([nested])
  })

  it("drops the filter's own key after comments that hold quotes, brackets and parentheses", () => {
    const text = [
      'queryClient.invalidateQueries({',
      "  // don't refetch the inactive ones (see [names])",
      "  type: 'active',",
      "  /* the group's key ( */ queryKey: ['names'],",
      '})',
      '',
    ].join('\n')
    const filter: Diagnostic = {
      tool: 'eslint',
      rule: TANSTACK_RULE,
      message: TYPED_KEY,
      path: 'src/refresh.ts',
      line: 1,
      endLine: 5,
      column: text.indexOf('{') + 1,
      endColumn: 2,
    }
    expect(kept(text, [pluginAt(text, "['names']")], [filter])).toEqual([])
  })

  it('keeps the key when the span TanStack reports is no filter object', () => {
    const text = "queryClient.invalidateQueries({ queryKey: ['names'] })\n"
    const plugin = [pluginAt(text, "['names']")]
    expect(
      kept(text, plugin, [typedKeyAt(text, "queryKey: ['names'] }")]),
    ).toEqual(plugin)
  })

  it("keeps the plugin finding next to TanStack's message on inline options", () => {
    const text = "useQuery({ queryKey: ['me'], queryFn })\n"
    const plugin = [pluginAt(text, "['me']")]
    const inlineOptions = {
      ...typedKeyAt(text, "{ queryKey: ['me'], queryFn }"),
      message:
        'Prefer using queryOptions() or infiniteQueryOptions() to co-locate queryKey and queryFn.',
    }
    expect(kept(text, plugin, [inlineOptions])).toEqual(plugin)
  })

  it('counts columns as each tool does, after a character outside the BMP', () => {
    const text = "/* 🔑 */ client.getQueryData(['names'])\n"
    expect(
      kept(
        text,
        [pluginAt(text, "['names']")],
        [typedKeyAt(text, "['names']")],
      ),
    ).toEqual([])
  })

  it('keeps a finding in another file, or one whose text is unknown', () => {
    const text = "client.getQueryData(['names'])\n"
    const elsewhere = { ...pluginAt(text, "['names']"), path: 'src/other.ts' }
    expect(kept(text, [elsewhere], [typedKeyAt(text, "['names']")])).toEqual([
      elsewhere,
    ])
  })
})

describe('withoutDoubleReports and the findings already there', () => {
  const text = "export const parse = () => err(new Error('not a number'))\n"
  const typed = findingAt(text, "new Error('not a number')", {
    tool: 'eslint',
    rule: 'agent/tagged-error-channel',
    message: 'Use a TaggedError class.',
  })
  const plugin = findingAt(text, "new Error('not a number')", {
    tool: 'biome',
    rule: 'plugin/no-bare-error-value',
    message: 'Use a TaggedError class.',
  })
  const texts = new Map([['src/refresh.ts', text]])

  it("drops a plugin finding already there whose fault the change's own or an old finding reports", () => {
    expect(
      withoutDoubleReports({ counted: [typed], preExisting: [plugin], texts })
        .preExisting,
    ).toEqual([])
    expect(
      withoutDoubleReports({ counted: [], preExisting: [plugin, typed], texts })
        .preExisting,
    ).toEqual([typed])
  })

  it('keeps a new plugin finding whose twin is not reported or is one already there', () => {
    expect(
      withoutDoubleReports({ counted: [plugin], preExisting: [], texts })
        .counted,
    ).toEqual([plugin])
    expect(
      withoutDoubleReports({ counted: [plugin], preExisting: [typed], texts })
        .counted,
    ).toEqual([plugin])
  })
})

const ERROR_RULE = 'agent/tagged-error-channel'
const BARE_ERROR = 'plugin/no-bare-error-value'
const TAGGED_ERRORS = 'plugin/tagged-errors'

/** A finding of `rule` spanning `spanned` at its first occurrence after `after`. */
const ruleAt = (rule: string, text: string, spanned: string, after = 0) =>
  findingAt(
    text,
    spanned,
    {
      tool: rule.startsWith('plugin/') ? 'biome' : 'eslint',
      rule,
      message: 'Use a TaggedError class.',
    },
    after,
  )

describe('withoutDoubleReports on a bare Error or a string in a Result error channel', () => {
  it("keeps only the typed rule's finding on err(new Error(…)), where both plugins report too", () => {
    const text = "export const parse = () => err(new Error('not a number'))\n"
    const typed = ruleAt(ERROR_RULE, text, "new Error('not a number')")
    expect(
      kept(
        text,
        [
          ruleAt(BARE_ERROR, text, "new Error('not a number')"),
          ruleAt(TAGGED_ERRORS, text, "err(new Error('not a number'))"),
        ],
        [typed],
      ),
    ).toEqual([])
  })

  it('drops the plugin finding on a bare Error or a string that the mapper returns', () => {
    const texts = [
      [
        'fromPromise(load(), (cause) => new Error(String(cause)))\n',
        'new Error(String(cause))',
      ],
      [
        "fromPromise(load(), (cause) => (cause instanceof Error ? cause : new Error('load')))\n",
        "new Error('load')",
      ],
      [
        "fromPromise(load(), function (cause) {\n  if (cause === null) return new TypeError('none')\n  return new RangeError('far')\n})\n",
        "new RangeError('far')",
      ],
      ["fromPromise(load(), () => 'load failed')\n", "() => 'load failed'"],
    ] as const
    for (const [text, bare] of texts) {
      const mapperStart = text.search(/\(cause\) =>|function|\(\) =>/u)
      const mapper: Diagnostic = {
        ...ruleAt(
          ERROR_RULE,
          text,
          text.slice(mapperStart, text.lastIndexOf(')')),
        ),
        endLine: text.split('\n').length - 1,
        endColumn: (text.split('\n').at(-2) ?? '').length,
      }
      expect(kept(text, [ruleAt(BARE_ERROR, text, bare)], [mapper])).toEqual([])
    }
  })

  it("matches an argument whose plugin span takes in the list's trailing comma", () => {
    const text =
      "export const parse = () =>\n  err(\n    new Error('not a number'),\n  )\n"
    const typed = ruleAt(ERROR_RULE, text, "new Error('not a number')")
    const plugins = [
      ruleAt(BARE_ERROR, text, "new Error('not a number'),"),
      { ...ruleAt(TAGGED_ERRORS, text, 'err('), endLine: 4, endColumn: 4 },
    ]
    expect(kept(text, plugins, [typed])).toEqual([])
  })

  it('keeps a bare Error the mapper only logs, or that a function inside it returns', () => {
    const logged =
      "fromPromise(load(), (cause) => { report(new Error('x')); return 'load failed' })\n"
    const nested =
      "fromPromise(load(), (cause) => { const make = () => { return new Error('x') }; return make().message })\n"
    for (const text of [logged, nested]) {
      const mapper = ruleAt(
        ERROR_RULE,
        text,
        text.slice(text.indexOf('(cause)'), -2),
      )
      const bare = [ruleAt(BARE_ERROR, text, "new Error('x')")]
      expect(kept(text, bare, [mapper])).toEqual(bare)
    }
  })

  it('keeps the bare Error plugin on a used-up err beside another fault the typed rule reports on the same line', () => {
    const text =
      "export const both = [err(new Error('a')).isErr(), fromPromise(load(), (cause) => cause)] as const\n"
    const bare = ruleAt(BARE_ERROR, text, "new Error('a')")
    expect(
      kept(
        text,
        [bare, ruleAt(TAGGED_ERRORS, text, "err(new Error('a'))")],
        [ruleAt(ERROR_RULE, text, '(cause) => cause')],
      ),
    ).toEqual([bare])
  })

  it('keeps one plugin on err(new Error(…)) where the typed rule is silent, on one line or several', () => {
    const oneLine = "export const used = err(new Error('a')).isErr()\n"
    const bareOnOneLine = ruleAt(BARE_ERROR, oneLine, "new Error('a')")
    expect(
      kept(
        oneLine,
        [bareOnOneLine, ruleAt(TAGGED_ERRORS, oneLine, "err(new Error('a'))")],
        [],
      ),
    ).toEqual([bareOnOneLine])
    const severalLines =
      "export const used = errAsync(\n  new Error('b'),\n).isErr()\n"
    const bareOnSeveralLines = ruleAt(
      BARE_ERROR,
      severalLines,
      "new Error('b'),",
    )
    const call = {
      ...ruleAt(TAGGED_ERRORS, severalLines, 'errAsync('),
      endLine: 3,
      endColumn: 2,
    }
    expect(kept(severalLines, [bareOnSeveralLines, call], [])).toEqual([
      bareOnSeveralLines,
    ])
  })

  it('keeps the bare Error a mapper returns under as, which hands on another type', () => {
    const text =
      "fromPromise(load(), (cause) => (cause === null ? 'none' : (new Error('x') as LoadError)))\n"
    const mapper = ruleAt(
      ERROR_RULE,
      text,
      text.slice(text.indexOf('(cause)'), -2),
    )
    const bare = [ruleAt(BARE_ERROR, text, "new Error('x')")]
    expect(kept(text, bare, [mapper])).toEqual(bare)
  })

  it("keeps the plugins' findings where only another rule reports the same span", () => {
    const text = "export const parse = () => err(new Error('x'))\n"
    const plugins = [ruleAt(BARE_ERROR, text, "new Error('x')")]
    expect(
      kept(text, plugins, [ruleAt('agent/no-throw', text, "new Error('x')")]),
    ).toEqual(plugins)
  })
})

const CHAIN_RULE = 'agent/independent-query-errors'
const CHAIN_PLUGIN = 'plugin/no-or-grouped-query-states'

describe('withoutDoubleReports on query errors joined with ||', () => {
  it("keeps only the typed rule's finding on a chain of a plain pair and a copied name", () => {
    for (const chain of [
      'fuses.isError || kind.isError || isResourceError',
      '(fuses.isError || kind.isError) || isResourceError',
      'isResourceError || (fuses.error || kind.error)',
    ]) {
      const text = `if (${chain}) return null\n`
      const pair = chain.match(/fuses\.\w+ \|\| kind\.\w+/u)?.[0] ?? ''
      expect(
        kept(
          text,
          [ruleAt(CHAIN_PLUGIN, text, pair)],
          [ruleAt(CHAIN_RULE, text, chain)],
        ),
      ).toEqual([])
    }
  })

  it('keeps the plain pair of another chain on the same line', () => {
    const text =
      'const failed = (fuses.isError || kind.isError) && (isResourceError || names.error)\n'
    const pair = [ruleAt(CHAIN_PLUGIN, text, 'fuses.isError || kind.isError')]
    expect(
      kept(text, pair, [
        ruleAt(CHAIN_RULE, text, 'isResourceError || names.error'),
      ]),
    ).toEqual(pair)
  })

  it('keeps a plain pair inside a call that is one operand of the chain', () => {
    const text =
      'const failed = isResourceError || show(fuses.isError || kind.isError) || names.error\n'
    const pair = [ruleAt(CHAIN_PLUGIN, text, 'fuses.isError || kind.isError')]
    const chain = ruleAt(
      CHAIN_RULE,
      text,
      'isResourceError || show(fuses.isError || kind.isError) || names.error',
    )
    expect(kept(text, pair, [chain])).toEqual(pair)
  })
})

/** The second reader's probe files: a client the file makes, a client passed in, and a qk key. */
const PROBES: Readonly<Record<string, string>> = {
  'src/useLedgerRefresh.ts': [
    "import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'",
    "import { queryOptions, useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query'",
    "const ledgerQueryKey = createQueryKey<'ledger', { readonly name: string }>('ledger')",
    'const readLedger = async (name: string): Promise<string> => name',
    'export const ledgerQueryOptions = (name: string) =>',
    '  queryOptions({',
    '    queryKey: ledgerQueryKey({ name }),',
    '    queryFn: ({ queryKey: [, { name: keyName }] }) => readLedger(keyName),',
    '  })',
    'export const typedLedgerQueryOptions = (name: string) =>',
    "  queryOptions({ queryKey: ['ledger', { name }], queryFn: () => readLedger(name) })",
    'export const useLedger = (name: string) => {',
    '  const queryClient = useQueryClient()',
    '  const inline = useQuery({',
    "    queryKey: ['ledger', { name }],",
    '    queryFn: () => readLedger(name),',
    '  })',
    "  const fetchingCount = useIsFetching({ queryKey: ['ledger', { name }] })",
    "  const refreshLongKey = () => queryClient.invalidateQueries({ queryKey: ['ledger', { name }] })",
    "  const cachedLongKey = queryClient.getQueryData(['ledger', { name }])",
    "  const removeLongKey = () => queryClient.removeQueries({ queryKey: ['ledger', name] })",
    "  const seedGroupKey = () => queryClient.setQueryData(['ledger'], 'seed')",
    "  const refreshGroupTyped = () => queryClient.invalidateQueries({ queryKey: ['ledger'] })",
    '  const refreshGroupByPredicate = () =>',
    '    queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === ledgerQueryKey.key })',
    '  const refreshOne = () => queryClient.invalidateQueries({ queryKey: ledgerQueryKey({ name }) })',
    '  const cachedOne = queryClient.getQueryData(ledgerQueryOptions(name).queryKey)',
    '  return { inline, fetchingCount, refreshLongKey, cachedLongKey, removeLongKey, seedGroupKey, refreshGroupTyped, refreshGroupByPredicate, refreshOne, cachedOne }',
    '}',
    '',
  ].join('\n'),
  'src/refreshLedger.ts': [
    "import type { QueryClient } from '@tanstack/react-query'",
    'export const refreshLedger = (queryClient: QueryClient, name: string) =>',
    '  Promise.all([',
    "    queryClient.invalidateQueries({ queryKey: ['ledger', { name }] }),",
    "    queryClient.invalidateQueries({ queryKey: ['ledger'] }),",
    "    Promise.resolve(queryClient.getQueryData(['ledger', { name }])),",
    "    Promise.resolve(queryClient.getQueryData(['ledger'])),",
    '  ])',
    '',
  ].join('\n'),
  'src/useMigrationRefresh.ts': [
    "import { $qk } from '@ens-apps/utils/tanstack-query/queryKey'",
    "import { useQueryClient } from '@tanstack/react-query'",
    'export const useMigrationRefresh = () => {',
    '  const queryClient = useQueryClient()',
    "  const refreshTyped = () => queryClient.invalidateQueries({ queryKey: [{ $scope: 'migration' }] })",
    "  const refreshThroughHelper = () => queryClient.invalidateQueries({ queryKey: $qk({ $scope: 'migration' }) })",
    '  return { refreshTyped, refreshThroughHelper }',
    '}',
    '',
  ].join('\n'),
}

/** Every key finding left, as `path:line who`: the plugin, or TanStack's typed-key message. */
const EXPECTED_KEY_FINDINGS = [
  'src/refreshLedger.ts:4 plugin',
  'src/refreshLedger.ts:5 plugin',
  'src/refreshLedger.ts:6 plugin',
  'src/refreshLedger.ts:7 plugin',
  'src/useLedgerRefresh.ts:11 plugin',
  'src/useLedgerRefresh.ts:15 plugin',
  'src/useLedgerRefresh.ts:18 tanstack',
  'src/useLedgerRefresh.ts:19 tanstack',
  'src/useLedgerRefresh.ts:20 tanstack',
  'src/useLedgerRefresh.ts:21 tanstack',
  'src/useLedgerRefresh.ts:22 tanstack',
  'src/useLedgerRefresh.ts:23 tanstack',
  'src/useMigrationRefresh.ts:5 tanstack',
]

const EFFECT_PLUGIN = 'plugin/no-effect-data-fetching'

const effectPluginAt = (text: string, spanned: string): Diagnostic =>
  findingAt(text, spanned, {
    tool: 'biome',
    rule: EFFECT_PLUGIN,
    message: 'Never fetch data in useEffect.',
  })

const helperReadAt = (text: string, spanned: string): Diagnostic =>
  findingAt(text, spanned, {
    tool: 'eslint',
    rule: 'agent/no-effect-helper-io',
    message:
      'This call fetches data from an effect (fetchOwnerName > fetch). Read the data through TanStack Query.',
  })

describe('withoutDoubleReports on a read through a helper in an effect', () => {
  it("keeps only the typed rule's finding where the helper's result goes into state", () => {
    for (const body of [
      "void fetchOwnerName('a').then(setOwner)",
      "const load = async () => { setOwner(await fetchOwnerName('a')) }; void load()",
      "window.addEventListener('focus', () => { void fetchOwnerName('a').then(setOwner) })",
    ]) {
      const effect = `useEffect(() => { ${body} }, [])`
      const text = `${effect}\n`
      expect(
        kept(
          text,
          [effectPluginAt(text, effect)],
          [helperReadAt(text, "fetchOwnerName('a')")],
        ),
      ).toEqual([])
    }
  })

  it('keeps the plugin finding where the effect also reads in place or through another reader', () => {
    for (const other of [
      "void fetch('/names')",
      'void publicClient.getBlockNumber()',
      'void cached.json()',
      'void getNames().then(setNames)',
    ]) {
      const effect = `useEffect(() => { void fetchOwnerName('a').then(setOwner); ${other} }, [])`
      const text = `${effect}\n`
      const plugin = [effectPluginAt(text, effect)]
      expect(
        kept(text, plugin, [helperReadAt(text, "fetchOwnerName('a')")]),
      ).toEqual(plugin)
    }
  })

  it('keeps the plugin finding on another effect, and where the typed rule names a transaction', () => {
    const first = 'useEffect(() => { void getNames().then(setNames) }, [])'
    const text = `${first}\nuseEffect(() => { void fetchOwnerName('a').then(setOwner) }, [])\n`
    const plugin = [effectPluginAt(text, first)]
    expect(
      kept(text, plugin, [helperReadAt(text, "fetchOwnerName('a')")]),
    ).toEqual(plugin)
    const single = "useEffect(() => { void getRenewal('a').then(setStep) }, [])"
    const singleText = `${single}\n`
    const singlePlugin = [effectPluginAt(singleText, single)]
    expect(
      kept(singleText, singlePlugin, [
        findingAt(singleText, "getRenewal('a')", {
          tool: 'eslint',
          rule: 'agent/no-effect-helper-io',
          message:
            'This call starts a transaction from an effect (getRenewal > startTransaction).',
        }),
      ]),
    ).toEqual(singlePlugin)
  })
})

describe("withoutDoubleReports on the second reader's probes", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-lint-keys-')))
  const config = runtimeBiomeConfig()
  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(config.dir, { recursive: true, force: true })
  })

  it('leaves one finding on every typed key and none on the forms that pass', async () => {
    for (const [path, text] of Object.entries(PROBES)) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    const paths = Object.keys(PROBES)
    const biome = runBiome({
      biome: biomeBin,
      config: config.path,
      cwd: root,
      files: paths,
    }).diagnostics.filter((finding) => finding.rule === KEY_PLUGIN)
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: true,
      overrideConfig: [...untypedEslintConfig(root)],
    })
    const results = await Promise.all(
      paths.map(async (path) => ({
        path,
        messages: (
          await eslint.lintText(PROBES[path] ?? '', {
            filePath: join(root, path),
          })
        )[0]?.messages,
      })),
    )
    const typedKeys = results.flatMap(({ path, messages = [] }) =>
      messages
        .filter(
          (message) =>
            message.ruleId === TANSTACK_RULE && message.message === TYPED_KEY,
        )
        .map(
          (message): Diagnostic => ({
            tool: 'eslint',
            rule: TANSTACK_RULE,
            path,
            line: message.line,
            endLine: message.endLine ?? message.line,
            ...(message.endColumn === undefined
              ? {}
              : { column: message.column, endColumn: message.endColumn }),
            message: message.message,
          }),
        ),
    )
    const remaining = withoutDoubleReports({
      counted: [...biome, ...typedKeys],
      preExisting: [],
      texts: new Map(Object.entries(PROBES)),
    }).counted.filter((finding) => finding.tool === 'biome')
    expect(biome.length).toBe(13)
    expect(
      [
        ...remaining.map((finding) => `${finding.path}:${finding.line} plugin`),
        ...typedKeys.map(
          (finding) => `${finding.path}:${finding.line} tanstack`,
        ),
      ].toSorted(),
    ).toEqual(EXPECTED_KEY_FINDINGS)
  })
})
