import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { baseExportsSettings } from './baseExports.ts'
import { type CheckerRun, runBiome } from './biome.ts'
import { withoutDoubleReports } from './doubleReports.ts'
import { runEslint } from './eslint.ts'
import {
  baseFindingsFrom,
  countKey,
  isParseFailure,
  OWN_TEXT_RULES,
  selectAdded,
  toolPathKey,
} from './filter.ts'
import { selfFixes } from './fixes.ts'
import { changedFiles, fileAt, repoRoot, resolveBase } from './git.ts'
import { withGuidance } from './guidance.ts'
import { biomeBin } from './paths.ts'
import { withPrerequisites } from './prerequisites.ts'
import {
  COMPILER_WITHOUT_BASE,
  formatReport,
  summarizeUntyped,
} from './report.ts'
import {
  removeRuntimeBiomeConfig,
  runtimeBiomeConfig,
} from './runtimeConfig.ts'
import { exitCode, rate } from './severity.ts'
import { startFolder } from './startFolder.ts'
import { checkText } from './text.ts'
import { runStrictTsc } from './tsc.ts'
import type { BaseCounts, ChangedFile, UntypedFile } from './types.ts'

const USAGE = `Usage: agent-lint [--repo <dir>] [--base <ref>] [--json]

Checks the lines a change adds or modifies against the agent rules. A finding
in source code is an error and fails the run (exit 1); one in tests, mocks,
stories and their helpers is a warning and does not.
  --repo  the checkout to check (default: the current directory)
  --base  the branch or commit the change is measured from (default: origin/main);
          the check starts where HEAD split from it
  --json  print the findings as JSON instead of text`

const LINTABLE = /\.(?:[cm]?[jt]sx?|jsonc?|css|graphql)$/u

/** Rules that judge a whole file, so they apply to every added or renamed file. */
const FILE_LEVEL_RULES: ReadonlySet<string> = new Set([
  'lint/style/useFilenamingConvention',
  'agent/test-file-name',
])

const SCRIPT = /\.[cm]?[jt]sx?$/u

/** Each changed file's base version, by its new path; an added file has none. */
const baseTextsOf = (
  root: string,
  base: string,
  files: ReadonlyArray<ChangedFile>,
): ReadonlyMap<string, string> =>
  new Map(
    files.flatMap((file) => {
      if (file.status === 'added') return []
      const content = fileAt(root, base, file.oldPath ?? file.path)
      return content === undefined ? [] : [[file.path, content] as const]
    }),
  )

/**
 * Lints each file's base version with Biome: the versions are written under a
 * scratch folder at their new paths, and the folder is removed afterwards.
 */
const biomeAtBase = (
  texts: ReadonlyMap<string, string>,
  config: string,
): { readonly run: CheckerRun; readonly paths: ReadonlyArray<string> } => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lint-base-'))
  try {
    for (const [path, content] of texts) {
      const target = join(dir, path)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, content)
    }
    const paths = [...texts.keys()]
    return {
      run: runBiome({ biome: biomeBin, config, cwd: dir, files: paths }),
      paths,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const baseCounts = (
  run: CheckerRun,
  measuredPaths: ReadonlyArray<string>,
): BaseCounts => ({
  measured: new Set(measuredPaths.map((p) => toolPathKey('biome', p))),
  counts: new Map(
    [...Map.groupBy(run.diagnostics, countKey)].map(([key, ds]) => [
      key,
      ds.length,
    ]),
  ),
})

const main = async (): Promise<number> => {
  const { values } = parseArgs({
    options: {
      repo: { type: 'string' },
      base: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  })
  if (values.help) {
    process.stdout.write(`${USAGE}\n`)
    return 0
  }
  const root = repoRoot(
    startFolder({
      repo: values.repo,
      cwd: process.cwd(),
      typedIn: process.env.INIT_CWD,
    }),
  )
  const base = resolveBase(root, values.base)
  const config = runtimeBiomeConfig()
  try {
    const outcome = await check({
      root,
      base,
      json: values.json,
      biomeConfigPath: config.path,
    })
    // A printed fix command names the config, so it stays for that command.
    if (!outcome.printsFixCommand) removeRuntimeBiomeConfig(config.dir)
    return outcome.code
  } catch (error) {
    removeRuntimeBiomeConfig(config.dir)
    throw error
  }
}

/** A link counts whether or not what it points at exists. */
const isSymbolicLink = (root: string, path: string): boolean =>
  lstatSync(join(root, path), { throwIfNoEntry: false })?.isSymbolicLink() ===
  true

/** Checks the change from `base` and prints the report. */
const check = async (input: {
  readonly root: string
  readonly base: string
  readonly json: boolean
  readonly biomeConfigPath: string
}): Promise<{ readonly code: number; readonly printsFixCommand: boolean }> => {
  const { root, base, biomeConfigPath } = input
  const lintable = changedFiles(root, base).filter((f) => LINTABLE.test(f.path))
  // A link is not linted: what it points at may lie outside the repository.
  const skipped: ReadonlyArray<UntypedFile> = lintable
    .filter((f) => isSymbolicLink(root, f.path))
    .map((f) => ({ path: f.path, reason: 'a symbolic link' }))
  const changed = lintable.filter(
    (f) => !skipped.some((link) => link.path === f.path),
  )
  const paths = changed.map((f) => f.path)

  const head = runBiome({
    biome: biomeBin,
    config: biomeConfigPath,
    cwd: root,
    files: paths,
  })
  const baseTexts = baseTextsOf(root, base, changed)
  const { run: atBase, paths: copiedPaths } = biomeAtBase(
    baseTexts,
    biomeConfigPath,
  )
  const headTexts: ReadonlyMap<string, string> = new Map(
    paths.flatMap((path) =>
      existsSync(join(root, path))
        ? [[path, readFileSync(join(root, path), 'utf8')] as const]
        : [],
    ),
  )
  const text = [...headTexts].flatMap(([path, content]) =>
    SCRIPT.test(path) ? checkText(path, content) : [],
  )
  const textBase = [...baseTexts].filter(([path]) => SCRIPT.test(path))
  const [eslint, strict] = await Promise.all([
    runEslint({
      root,
      files: paths,
      baseTexts,
      settings: baseExportsSettings(root, baseTexts),
    }),
    runStrictTsc({ root, changed }),
  ])
  const exists = (path: string): boolean => existsSync(join(root, path))
  const baseFindings = baseFindingsFrom({
    stages: [
      {
        tool: 'biome',
        measured: copiedPaths,
        diagnostics: atBase.diagnostics,
      },
      {
        tool: 'eslint',
        measured: eslint.base.measured,
        diagnostics: eslint.base.diagnostics,
      },
      {
        tool: 'text',
        measured: textBase.map(([path]) => path),
        diagnostics: textBase.flatMap(([path, content]) =>
          checkText(path, content),
        ),
      },
    ],
    unparsed: new Set([
      ...atBase.diagnostics.filter(isParseFailure).map((d) => d.path),
      ...eslint.base.unparsed,
    ]),
    texts: baseTexts,
  })
  const selection = selectAdded({
    diagnostics: withPrerequisites(
      [
        ...head.diagnostics,
        ...eslint.diagnostics,
        ...strict.diagnostics,
        ...text,
      ],
      exists,
    ),
    changed,
    fileLevelRules: FILE_LEVEL_RULES,
    ownTextRules: OWN_TEXT_RULES,
    base: baseCounts(
      { ...atBase, diagnostics: withPrerequisites(atBase.diagnostics, exists) },
      copiedPaths,
    ),
    baseFindings: {
      ...baseFindings,
      diagnostics: withPrerequisites(baseFindings.diagnostics, exists),
    },
    headTexts,
  })
  // One finding for a fault that a plugin and an ESLint rule both report,
  // judged after the comparison with the base, which sees every finding.
  const reported = withoutDoubleReports({ ...selection, texts: headTexts })
  const findings = rate(reported.counted).map(withGuidance)
  const preExisting = reported.preExisting.map(withGuidance)
  const errors = [
    ...head.errors,
    ...atBase.errors,
    ...eslint.errors,
    ...strict.errors,
  ]
  // A file with no base version is all the change's own.
  const isCleanAtBase = (rule: string, path: string): boolean =>
    !baseTexts.has(path) ||
    (baseFindings.measured.has(toolPathKey('biome', path)) &&
      !atBase.diagnostics.some((d) => d.rule === rule && d.path === path))
  const fixes = selfFixes({
    isCleanAtBase,
    findings,
    biome: biomeBin,
    config: biomeConfigPath,
    root,
  })
  const summary = {
    base,
    checked: changed.length,
    findings,
    errors,
    selfFixes: fixes,
  }
  const json = {
    ...summary,
    preExisting: preExisting.map((f) => ({ ...f, preExisting: true })),
    notComparedWithBase: [COMPILER_WITHOUT_BASE],
    skipped,
    untyped: summarizeUntyped(eslint.untyped),
  }
  process.stdout.write(
    input.json
      ? `${JSON.stringify(json, null, 2)}\n`
      : `${formatReport({ ...summary, preExisting, skipped, untyped: eslint.untyped })}\n`,
  )
  return {
    code: exitCode({ findings, errors }),
    printsFixCommand: fixes.length > 0,
  }
}

/** One line for a failure of the tool itself, which is not a finding. */
const failureLine = (error: unknown): string =>
  `agent-lint could not run: ${(error instanceof Error ? error.message : String(error)).split('\n')[0] ?? ''}\n`

process.exitCode = await main().catch((error: unknown) => {
  process.stderr.write(failureLine(error))
  return 2
})
