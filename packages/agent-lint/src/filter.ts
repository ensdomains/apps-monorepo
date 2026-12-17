import type {
  BaseCounts,
  BaseFindings,
  BaseLines,
  ChangedFile,
  Diagnostic,
  Finding,
  LineRange,
  Selection,
  Tool,
} from './types.ts'

const SEP = '\u0000'

export const toolPathKey = (tool: Tool, path: string): string =>
  `${tool}${SEP}${path}`

export const countKey = (
  d: Pick<Diagnostic, 'tool' | 'rule' | 'path'>,
): string => `${d.tool}${SEP}${d.rule}${SEP}${d.path}`

/**
 * A finding belongs to the line it starts on: a one-line edit inside a long
 * existing construct does not make the change answer for all of it. The
 * per-file count still catches a new problem added inside old code.
 */
const touches = (d: Diagnostic, range: LineRange): boolean =>
  d.line >= range.start && d.line <= range.end

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** A whole-file rule judges new names only: an added file, or a rename that changed the name. */
const hasNewName = (file: ChangedFile): boolean =>
  file.status === 'added' ||
  (file.status === 'renamed' &&
    baseName(file.oldPath ?? '') !== baseName(file.path))

const baseCountFor = (
  base: BaseCounts | undefined,
  d: Diagnostic,
): number | undefined =>
  base?.measured.has(toolPathKey(d.tool, d.path)) === true
    ? (base.counts.get(countKey(d)) ?? 0)
    : undefined

/** A Biome diagnostic that says the file did not parse. */
export const isParseFailure = (d: Pick<Diagnostic, 'rule'>): boolean =>
  /^(?:parse|syntax)(?:\/|$)/u.test(d.rule)

/**
 * Puts together what each stage found on the base versions. A file is
 * measured for a stage when that stage checked its base version and no stage
 * found that version unparseable.
 */
export const baseFindingsFrom = (input: {
  readonly stages: ReadonlyArray<{
    readonly tool: Tool
    readonly measured: ReadonlyArray<string>
    readonly diagnostics: ReadonlyArray<Diagnostic>
  }>
  readonly unparsed: ReadonlySet<string>
}): BaseFindings => ({
  measured: new Set(
    input.stages.flatMap(({ tool, measured }) =>
      measured
        .filter((path) => !input.unparsed.has(path))
        .map((path) => toolPathKey(tool, path)),
    ),
  ),
  diagnostics: input.stages.flatMap(({ diagnostics }) => diagnostics),
})

/** Whether a base finding sits in the base lines a hunk replaced. */
const isInBaseLines = (d: Diagnostic, lines: BaseLines): boolean =>
  d.line >= lines.start && d.line < lines.start + lines.count

/**
 * Whether the findings of one rule on one hunk's lines were all there before:
 * the base was checked for this tool and file, the hunk replaced base lines,
 * and those lines held at least as many findings of the rule. Anything less
 * certain (no base run, a base that did not parse, a pure insertion, a range
 * that does not say what it replaced, more findings than before) counts.
 */
const wereThereBefore = (
  onRange: ReadonlyArray<Diagnostic>,
  range: LineRange,
  base: BaseFindings | undefined,
): boolean => {
  const first = onRange[0]
  const replaced = range.replaces
  if (first === undefined || replaced === undefined || base === undefined) {
    return false
  }
  if (replaced.count === 0) return false
  if (!base.measured.has(toolPathKey(first.tool, first.path))) return false
  const before = base.diagnostics.filter(
    (old) => countKey(old) === countKey(first) && isInBaseLines(old, replaced),
  )
  return onRange.length <= before.length
}

const NOTHING: Selection = { counted: [], preExisting: [] }

const findingsForGroup = (
  group: ReadonlyArray<Diagnostic>,
  file: ChangedFile | undefined,
  fileLevelRules: ReadonlySet<string>,
  base: BaseCounts | undefined,
  baseFindings: BaseFindings | undefined,
): Selection => {
  const first = group[0]
  if (first === undefined) return NOTHING
  if (fileLevelRules.has(first.rule)) {
    return file !== undefined && hasNewName(file)
      ? {
          counted: group.map((d): Finding => ({ ...d, reason: 'file-rule' })),
          preExisting: [],
        }
      : NOTHING
  }
  const ranges = file?.ranges ?? []
  // Each finding belongs to the first range that holds it.
  const rangeOf = (d: Diagnostic): number =>
    ranges.findIndex((range) => touches(d, range))
  const onLines = group.filter((d) => rangeOf(d) !== -1)
  const byRange = ranges.map((range, index) => ({
    range,
    onRange: onLines.filter((d) => rangeOf(d) === index),
  }))
  const old = byRange.flatMap(({ range, onRange }) =>
    wereThereBefore(onRange, range, baseFindings) ? onRange : [],
  )
  const added = onLines.filter((d) => !old.includes(d))
  const elsewhere = group.filter((d) => !onLines.includes(d))
  const atBase = baseCountFor(base, first)
  const rise = atBase === undefined ? 0 : group.length - atBase
  const isUnexplained = rise > added.length && elsewhere.length > 0
  const note = `${atBase} at the base, ${group.length} now`
  return {
    counted: [
      ...added.map((d): Finding => ({ ...d, reason: 'changed-line' })),
      ...(isUnexplained
        ? elsewhere.map((d): Finding => ({ ...d, reason: 'count-rose', note }))
        : []),
    ],
    preExisting: old.map((d): Finding => ({ ...d, reason: 'changed-line' })),
  }
}

const byPlace = (a: Finding, b: Finding): number =>
  a.path.localeCompare(b.path) ||
  a.line - b.line ||
  a.rule.localeCompare(b.rule)

/**
 * Picks out the problems a change added: those on lines it added or changed,
 * whole-file problems in files it added or renamed, and, where the base was
 * counted, problems elsewhere in a file whose count of that rule went up.
 * Problems that were already there are left out: those off the changed lines,
 * and, where `baseFindings` holds the base version's problems, those on a
 * changed line whose hunk replaced base lines with the same problem. The
 * latter come back in `preExisting`.
 */
export const selectAdded = (input: {
  readonly diagnostics: ReadonlyArray<Diagnostic>
  readonly changed: ReadonlyArray<ChangedFile>
  readonly fileLevelRules: ReadonlySet<string>
  readonly base?: BaseCounts
  readonly baseFindings?: BaseFindings
}): Selection => {
  const files = new Map(input.changed.map((f) => [f.path, f]))
  const groups = Map.groupBy(input.diagnostics, countKey)
  const selections = [...groups.values()].map((group) => {
    const path = group[0]?.path
    return findingsForGroup(
      group,
      path === undefined ? undefined : files.get(path),
      input.fileLevelRules,
      input.base,
      input.baseFindings,
    )
  })
  return {
    counted: selections.flatMap((s) => s.counted).toSorted(byPlace),
    preExisting: selections.flatMap((s) => s.preExisting).toSorted(byPlace),
  }
}

/** The problems `selectAdded` counts. */
export const selectNew = (
  input: Parameters<typeof selectAdded>[0],
): ReadonlyArray<Finding> => selectAdded(input).counted
