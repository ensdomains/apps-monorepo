import { dirname } from 'node:path'
import { compilerHints } from './compilerHints.ts'
import type { SelfFix } from './fixes.ts'
import type { Finding, RatedFinding, Tool, UntypedFile } from './types.ts'

/**
 * The one stage not run on the base version: a second compile of each package
 * at the base would cost as much as the first.
 */
export const COMPILER_WITHOUT_BASE: Tool = 'tsc'

const REASON_NOTE: Readonly<Record<Finding['reason'], string>> = {
  'changed-line': '',
  'file-rule': ' (whole-file rule on a new or renamed file)',
  'count-rose':
    ' (off the changed lines, but this file has more of these than at the base)',
  'new-on-untouched-line': ' (off the changed lines)',
}

/** The files ESLint linted without type information, counted per folder, each with why. */
export type UntypedSummary = {
  readonly count: number
  readonly folders: ReadonlyArray<{
    readonly folder: string
    readonly count: number
  }>
  readonly files: ReadonlyArray<UntypedFile>
}

/** Counts the untyped files per folder, the folder with most files first. */
export const summarizeUntyped = (
  files: ReadonlyArray<UntypedFile>,
): UntypedSummary => ({
  count: files.length,
  folders: [...Map.groupBy(files, (file) => dirname(file.path))]
    .map(([folder, inFolder]) => ({ folder, count: inFolder.length }))
    .sort((a, b) => b.count - a.count || a.folder.localeCompare(b.folder)),
  files,
})

/** Names every file linted without types, and why, one line each. */
const untypedNotice = (
  files: ReadonlyArray<UntypedFile>,
): ReadonlyArray<string> =>
  files.length === 0
    ? []
    : [
        `agent-lint linted ${files.length} changed file(s) without type information, so the ESLint rules that read types did not run on them:`,
        ...files.map((file) => `  ${file.path}: ${file.reason}`),
      ]

/** Names every changed file it did not lint, and why, one line each. */
const skippedNotice = (
  files: ReadonlyArray<UntypedFile>,
): ReadonlyArray<string> =>
  files.length === 0
    ? []
    : [
        `agent-lint did not lint ${files.length} changed file(s):`,
        ...files.map((file) => `  ${file.path}: ${file.reason}`),
      ]

/**
 * The report's first line: a check that could not finish comes first, so the
 * report never says there are no new problems when a check did not run.
 */
const headLine = (input: {
  readonly base: string
  readonly checked: number
  readonly findings: ReadonlyArray<RatedFinding>
  readonly errors: ReadonlyArray<string>
  readonly files: number
  readonly warnings: number
}): string => {
  const since = input.base.slice(0, 9)
  if (input.errors.length > 0) {
    return `agent-lint could not finish ${input.errors.length} check(s), so this report is incomplete: ${input.findings.length} new problem(s) in ${input.files} file(s) since ${since} in the checks that ran.`
  }
  if (input.findings.length === 0) {
    return `agent-lint: no new problems in ${input.checked} changed file(s) since ${since}.`
  }
  return `agent-lint: ${input.findings.length} new problem(s) in ${input.files} file(s) since ${since}: ${input.findings.length - input.warnings} error(s), ${input.warnings} warning(s).`
}

/** The plain-text report an agent reads after a run. */
export const formatReport = (input: {
  readonly base: string
  readonly checked: number
  readonly findings: ReadonlyArray<RatedFinding>
  readonly errors: ReadonlyArray<string>
  readonly untyped: ReadonlyArray<UntypedFile>
  /** Changed files it did not lint at all, each with why. */
  readonly skipped?: ReadonlyArray<UntypedFile>
  readonly selfFixes?: ReadonlyArray<SelfFix>
  /** Findings on changed lines the base already had; named, not counted as problems. */
  readonly preExisting?: ReadonlyArray<Finding>
}): string => {
  const fixes = input.selfFixes ?? []
  const isFixedByCommand = (f: Finding): boolean =>
    fixes.some((fix) => fix.rule === f.rule && fix.paths.includes(f.path))
  const byPath = Map.groupBy(input.findings, (f) => f.path)
  const listed = Map.groupBy(
    input.findings.filter((f) => !isFixedByCommand(f)),
    (f) => f.path,
  )
  const warnings = input.findings.filter((f) => f.severity === 'warning')
  const head = headLine({
    ...input,
    files: byPath.size,
    warnings: warnings.length,
  })
  const body = [...listed.entries()].flatMap(([path, findings]) => [
    '',
    path,
    ...findings.map(
      (f) =>
        `  ${String(f.line).padStart(5)}  ${f.severity.padEnd(7)}  ${f.rule}  ${f.message.split('\n')[0] ?? ''}${REASON_NOTE[f.reason]}${f.note === undefined ? '' : ` [${f.note}]`}`,
    ),
  ])
  const fixSections = fixes.flatMap((fix) => {
    const ofRule = input.findings.filter(
      (f) => f.rule === fix.rule && fix.paths.includes(f.path),
    )
    return [
      '',
      `${fix.rule}: ${fix.findings} finding(s) in ${fix.paths.length} file(s), which Biome fixes by itself. These files had no such finding before the change, so the command sorts only class lists the change wrote. Run it from any folder:`,
      `  ${fix.command}`,
      ...ofRule.map((f) => `  ${f.path}:${f.line}  ${f.severity}`),
    ]
  })
  const preExisting = input.preExisting ?? []
  const preExistingNote =
    preExisting.length === 0
      ? []
      : [
          `${preExisting.length} finding(s) on the changed lines were already there before the change and are not counted:`,
          ...preExisting.map((f) => `  ${f.path}:${f.line}  ${f.rule}`),
        ]
  const compilerNote = input.findings.some(
    (f) => f.tool === COMPILER_WITHOUT_BASE,
  )
    ? [
        '',
        'The compiler stage (TS codes) is not run on the base version, so it still counts every finding on a changed line, also one that was there before.',
      ]
    : []
  const warningNote =
    warnings.length === 0
      ? []
      : [
          '',
          'Warnings are findings in tests, mocks, stories and their helpers: they do not fail the run, but fix the ones on the lines you added or changed.',
        ]
  const errors =
    input.errors.length === 0
      ? []
      : [
          '',
          'agent-lint could not finish a check:',
          ...input.errors.map((e) => `  ${e}`),
        ]
  const footer =
    input.findings.length === 0
      ? []
      : [
          '',
          'Fix these by rewriting the code; do not add a suppression comment (biome-ignore, eslint-disable, @ts-expect-error).',
          'If a rule is wrong for this case, raise it with the owner, naming the file, the line and why; there is no ignore comment.',
          'For a compiler finding (a TS code), handle the possibly undefined value,',
          "  for example `const [first = fallback] = list`, `list.at(0)` or `match?.[1] ?? ''`.",
          ...compilerHints(input.findings),
        ]
  return [
    head,
    ...preExistingNote,
    ...skippedNotice(input.skipped ?? []),
    ...untypedNotice(input.untyped),
    ...body,
    ...fixSections,
    ...compilerNote,
    ...warningNote,
    ...errors,
    ...footer,
  ].join('\n')
}
