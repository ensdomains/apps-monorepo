import { dirname } from 'node:path'
import type { SelfFix } from './fixes.ts'
import type { Finding, RatedFinding, UntypedFile } from './types.ts'

const REASON_NOTE: Readonly<Record<Finding['reason'], string>> = {
  'changed-line': '',
  'file-rule': ' (whole-file rule on a new or renamed file)',
  'count-rose':
    ' (off the changed lines, but this file has more of these than at the base)',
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

/** The plain-text report an agent reads after a run. */
export const formatReport = (input: {
  readonly base: string
  readonly checked: number
  readonly findings: ReadonlyArray<RatedFinding>
  readonly errors: ReadonlyArray<string>
  readonly untyped: ReadonlyArray<UntypedFile>
  readonly selfFixes?: ReadonlyArray<SelfFix>
}): string => {
  const fixes = input.selfFixes ?? []
  const fixedRules = new Set(fixes.map((fix) => fix.rule))
  const byPath = Map.groupBy(input.findings, (f) => f.path)
  const listed = Map.groupBy(
    input.findings.filter((f) => !fixedRules.has(f.rule)),
    (f) => f.path,
  )
  const warnings = input.findings.filter((f) => f.severity === 'warning')
  const failing = input.findings.length - warnings.length
  const head =
    input.findings.length === 0
      ? `agent-lint: no new problems in ${input.checked} changed file(s) since ${input.base.slice(0, 9)}.`
      : `agent-lint: ${input.findings.length} new problem(s) in ${byPath.size} file(s) since ${input.base.slice(0, 9)}: ${failing} error(s), ${warnings.length} warning(s).`
  const body = [...listed.entries()].flatMap(([path, findings]) => [
    '',
    path,
    ...findings.map(
      (f) =>
        `  ${String(f.line).padStart(5)}  ${f.severity.padEnd(7)}  ${f.rule}  ${f.message.split('\n')[0] ?? ''}${REASON_NOTE[f.reason]}${f.note === undefined ? '' : ` [${f.note}]`}`,
    ),
  ])
  const fixSections = fixes.flatMap((fix) => {
    const ofRule = input.findings.filter((f) => f.rule === fix.rule)
    return [
      '',
      `${fix.rule}: ${fix.findings} finding(s) in ${new Set(ofRule.map((f) => f.path)).size} file(s), which Biome fixes by itself. Run this from any folder; it changes only what this rule reports:`,
      `  ${fix.command}`,
      ...ofRule.map((f) => `  ${f.path}:${f.line}  ${f.severity}`),
    ]
  })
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
        ]
  return [
    head,
    ...untypedNotice(input.untyped),
    ...body,
    ...fixSections,
    ...warningNote,
    ...errors,
    ...footer,
  ].join('\n')
}
