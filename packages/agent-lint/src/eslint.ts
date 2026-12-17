import { join, relative } from 'node:path'
import { ESLint, type Linter } from 'eslint'
import type { CheckerRun } from './biome.ts'
import { eslintConfig, untypedEslintConfig } from './eslintConfig.ts'
import { splitByTsconfig, uncoveredReason } from './tsconfigCoverage.ts'
import type { Diagnostic, UntypedFile } from './types.ts'

const TYPED = /\.[cm]?tsx?$/u

/** A file outside every tsconfig has no type information to check against. */
const NOT_IN_A_PROJECT = /was not found by the project service|not included in/u

/** A disable comment for a rule this config does not load is not the change's problem. */
const UNKNOWN_RULE = /^Definition for rule '.+' was not found\.?$/u

/**
 * prefer-query-options also asks for a factory around one-element scope keys
 * used for invalidation, which the STYLEGUIDE writes inline itself.
 */
const SKIPPED_MESSAGES: ReadonlySet<string> = new Set([
  '@tanstack/query/prefer-query-options:preferQueryOptionsQueryKey',
])

/** What one ESLint pass found, and the files it linted without type information. */
type PassRun = CheckerRun & { readonly untyped: ReadonlyArray<UntypedFile> }

/** What the ESLint step found, and the files it linted without type information. */
export type EslintRun = CheckerRun & {
  /**
   * TypeScript files that no tsconfig.json covers (repo-relative). ESLint
   * reads types through a tsconfig, and for a file outside every one the
   * project service rebuilds every program it holds before it gives up. These
   * get the rules that need no types.
   */
  readonly untyped: ReadonlyArray<UntypedFile>
  /** What the same rules found on the base versions of the files. */
  readonly base: EslintBase
}

/**
 * The problems ESLint found on base versions, at each file's new path, the
 * files whose base version it checked and parsed, and those it could not parse.
 */
export type EslintBase = {
  readonly diagnostics: ReadonlyArray<Diagnostic>
  readonly measured: ReadonlyArray<string>
  readonly unparsed: ReadonlyArray<string>
}

/** Why a file the coverage check placed in a project got no types after all. */
const NO_PROJECT_FOUND =
  "typescript-eslint's project service found no project for it"

const toRun = (
  root: string,
  results: ReadonlyArray<ESLint.LintResult>,
): PassRun => {
  const messages = results.flatMap((result) =>
    result.messages.map((message) => ({
      path: relative(root, result.filePath),
      message,
    })),
  )
  return {
    diagnostics: messages.flatMap(
      ({ path, message }): ReadonlyArray<Diagnostic> =>
        message.fatal === true ||
        message.ruleId === null ||
        UNKNOWN_RULE.test(message.message) ||
        SKIPPED_MESSAGES.has(`${message.ruleId}:${message.messageId ?? ''}`)
          ? []
          : [
              {
                tool: 'eslint',
                rule: message.ruleId,
                path,
                line: message.line,
                endLine: Math.max(
                  message.line,
                  message.endLine ?? message.line,
                ),
                ...(message.endColumn === undefined
                  ? {}
                  : { column: message.column, endColumn: message.endColumn }),
                message: message.message,
              },
            ],
    ),
    errors: messages.flatMap(({ path, message }) =>
      message.fatal === true && !NOT_IN_A_PROJECT.test(message.message)
        ? [`eslint could not parse ${path}: ${message.message}`]
        : [],
    ),
    // A file the project service rejects after all has no types either.
    untyped: messages.flatMap(({ path, message }) =>
      message.fatal === true && NOT_IN_A_PROJECT.test(message.message)
        ? [{ path, reason: NO_PROJECT_FOUND }]
        : [],
    ),
  }
}

/** Drops the files the config tells ESLint to ignore, which it would skip without a word. */
const withoutIgnored = async (
  eslint: ESLint,
  root: string,
  files: ReadonlyArray<string>,
): Promise<ReadonlyArray<string>> => {
  const ignored = await Promise.all(
    files.map((file) => eslint.isPathIgnored(join(root, file))),
  )
  return files.filter((_, index) => ignored[index] !== true)
}

const eslintWith = (
  root: string,
  config: ReadonlyArray<Linter.Config>,
): ESLint =>
  new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [...config],
    errorOnUnmatchedPattern: false,
    warnIgnored: false,
  })

/** ESLint refuses an empty list of files. */
const lint = async (
  eslint: ESLint,
  files: ReadonlyArray<string>,
): Promise<ReadonlyArray<ESLint.LintResult>> =>
  files.length === 0 ? [] : eslint.lintFiles([...files])

/**
 * Lints the base text of each file that has one at the file's own path, after
 * the head pass, in the same ESLint instance: typescript-eslint's project
 * service then takes the base text into the program it already holds, so only
 * these files are checked again. One file at a time, so each lint reads its
 * own text. A base version that does not parse is left out of `measured`.
 */
const lintBase = async (
  eslint: ESLint,
  root: string,
  files: ReadonlyArray<string>,
  baseTexts: ReadonlyMap<string, string>,
): Promise<EslintBase> => {
  const withBase = files.flatMap((path) => {
    const text = baseTexts.get(path)
    return text === undefined ? [] : [{ path, text }]
  })
  const results = await withBase.reduce<
    Promise<ReadonlyArray<ESLint.LintResult>>
  >(
    async (earlier, { path, text }) => [
      ...(await earlier),
      ...(await eslint.lintText(text, { filePath: join(root, path) })),
    ],
    Promise.resolve([]),
  )
  const isUnparsed = (result: ESLint.LintResult): boolean =>
    result.messages.some((message) => message.fatal === true)
  const parsed = results.filter((result) => !isUnparsed(result))
  return {
    diagnostics: toRun(root, parsed).diagnostics,
    measured: parsed.map((result) => relative(root, result.filePath)),
    unparsed: results
      .filter(isUnparsed)
      .map((result) => relative(root, result.filePath)),
  }
}

const NO_BASE: EslintBase = { diagnostics: [], measured: [], unparsed: [] }

/**
 * Runs the agent ESLint rules over the TypeScript files among `files`: with
 * types on those a tsconfig.json covers, then without types, and without the
 * rules that read them, on the rest, which come back in `untyped`. Then the
 * same rules on the base text of each of those files that `baseTexts` holds.
 */
export const runEslint = async (opts: {
  readonly root: string
  readonly files: ReadonlyArray<string>
  /** Each changed file's base version, by its new path. */
  readonly baseTexts?: ReadonlyMap<string, string>
}): Promise<EslintRun> => {
  const typed = opts.files.filter((f) => TYPED.test(f))
  if (typed.length === 0) {
    return { diagnostics: [], errors: [], untyped: [], base: NO_BASE }
  }
  const eslint = eslintWith(opts.root, eslintConfig(opts.root))
  const { covered, uncovered } = splitByTsconfig(
    opts.root,
    await withoutIgnored(eslint, opts.root, typed),
  )
  const withTypes = toRun(opts.root, await lint(eslint, covered))
  const untyped: ReadonlyArray<UntypedFile> = [
    ...uncovered.map((path) => ({
      path,
      reason: uncoveredReason(opts.root, path),
    })),
    ...withTypes.untyped.filter((file) => !uncovered.includes(file.path)),
  ]
  const untypedPaths = untyped.map((file) => file.path)
  const untypedEslint = eslintWith(opts.root, untypedEslintConfig(opts.root))
  const withoutTypes = toRun(opts.root, await lint(untypedEslint, untypedPaths))
  const baseTexts = opts.baseTexts ?? new Map<string, string>()
  const typedBase = await lintBase(
    eslint,
    opts.root,
    covered.filter((path) => !untypedPaths.includes(path)),
    baseTexts,
  )
  const untypedBase = await lintBase(
    untypedEslint,
    opts.root,
    untypedPaths,
    baseTexts,
  )
  return {
    diagnostics: [...withTypes.diagnostics, ...withoutTypes.diagnostics],
    errors: [...withTypes.errors, ...withoutTypes.errors],
    untyped,
    base: {
      diagnostics: [...typedBase.diagnostics, ...untypedBase.diagnostics],
      measured: [...typedBase.measured, ...untypedBase.measured],
      unparsed: [...typedBase.unparsed, ...untypedBase.unparsed],
    },
  }
}
