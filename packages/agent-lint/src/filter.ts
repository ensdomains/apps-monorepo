import { flaggedText } from './flagged.ts'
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
  readonly texts: ReadonlyMap<string, string>
}): BaseFindings => ({
  measured: new Set(
    input.stages.flatMap(({ tool, measured }) =>
      measured
        .filter((path) => !input.unparsed.has(path))
        .map((path) => toolPathKey(tool, path)),
    ),
  ),
  diagnostics: input.stages.flatMap(({ diagnostics }) => diagnostics),
  texts: input.texts,
})

/** Whether a base finding sits in the base lines a hunk replaced. */
const isInBaseLines = (d: Diagnostic, lines: BaseLines): boolean =>
  d.line >= lines.start && d.line < lines.start + lines.count

/** The name in backticks that a message of a COMPONENT_RULES rule starts with. */
const COMPONENT_NAME = /^`([^`]+)`/u

/** Rules whose message starts with the name of the component it is about, in backticks. */
const COMPONENT_RULES: ReadonlySet<string> = new Set([
  'agent/max-component-props',
])

/**
 * The rules of COMPONENT_RULES that leave out every finding on a component
 * the measured base version of its file already had a finding of the same
 * rule for, matched by name: a component over the limit before the change
 * may take another prop. Without a rule here, each prop such a component
 * gains is reported.
 */
const GROWS_PAST_BASE_RULES: ReadonlySet<string> = new Set([
  'agent/max-component-props',
])

const componentOf = (d: Diagnostic): string | undefined =>
  COMPONENT_RULES.has(d.rule) ? COMPONENT_NAME.exec(d.message)?.[1] : undefined

/**
 * What makes two findings of one rule the same: the message, with the name
 * of the component it is about masked as identifiers are, and the masked
 * flagged text.
 */
const identityOf = (
  d: Diagnostic,
  text: string | undefined,
): string | undefined => {
  const flagged = text === undefined ? undefined : flaggedText(d, text)
  const message = COMPONENT_RULES.has(d.rule)
    ? d.message.replace(COMPONENT_NAME, '`_`')
    : d.message
  return flagged === undefined ? undefined : `${message}${SEP}${flagged}`
}

/**
 * The findings of one rule in one file, of GROWS_PAST_BASE_RULES, on a
 * component the measured base version of the file had a finding of that rule
 * for, by the component's name.
 */
const onComponentsOverAtBase = (
  group: ReadonlyArray<Diagnostic>,
  base: BaseFindings | undefined,
): ReadonlyArray<Diagnostic> => {
  const first = group[0]
  if (
    first === undefined ||
    !GROWS_PAST_BASE_RULES.has(first.rule) ||
    base?.measured.has(toolPathKey(first.tool, first.path)) !== true
  ) {
    return []
  }
  const atBase = new Set(
    base.diagnostics
      .filter((old) => countKey(old) === countKey(first))
      .map(componentOf),
  )
  return group.filter((d) => {
    const component = componentOf(d)
    return component !== undefined && atBase.has(component)
  })
}

const OVER_AT_BASE_NOTE = 'its component already had this problem at the base'

/**
 * The findings of one rule on one hunk's lines that were there before: each
 * matches a distinct base finding of the same rule, in the base lines the hunk
 * replaced, with the same message and the same flagged text once identifiers
 * are masked. A base finding accounts for one head finding at most. Anything
 * less certain counts: no base run, a base that did not parse, a pure
 * insertion, a range that does not say what it replaced, a finding with no
 * span or no known text, or no distinct twin left.
 */
const matchedToBase = (
  onRange: ReadonlyArray<Diagnostic>,
  range: LineRange,
  base: BaseFindings | undefined,
  headText: string | undefined,
): ReadonlyArray<Diagnostic> => {
  const first = onRange[0]
  const replaced = range.replaces
  if (first === undefined || replaced === undefined || base === undefined) {
    return []
  }
  if (replaced.count === 0) return []
  if (!base.measured.has(toolPathKey(first.tool, first.path))) return []
  const baseText = base.texts.get(first.path)
  const twins = base.diagnostics
    .filter(
      (old) =>
        countKey(old) === countKey(first) && isInBaseLines(old, replaced),
    )
    .map((old) => identityOf(old, baseText))
  return onRange.reduce<{
    readonly used: ReadonlySet<number>
    readonly matched: ReadonlyArray<Diagnostic>
  }>(
    (acc, d) => {
      const identity = identityOf(d, headText)
      const twin =
        identity === undefined
          ? -1
          : twins.findIndex(
              (other, index) => other === identity && !acc.used.has(index),
            )
      return twin === -1
        ? acc
        : { used: new Set([...acc.used, twin]), matched: [...acc.matched, d] }
    },
    { used: new Set(), matched: [] },
  ).matched
}

/**
 * Rules whose verdict on a line depends on the file's own text only, so the
 * base version as the tool lints it judges each line as the true base did:
 * a finding of theirs on lines the change left alone counts when the base
 * had none there. test/filter.test.ts keeps every rule that reads comments
 * either here or named with why it is not.
 */
export const OWN_TEXT_RULES: ReadonlySet<string> = new Set([
  'agent/max-component-props',
  'agent/no-arbitrary-tailwind',
  'agent/no-wrapper-query-hook',
  'agent/one-exported-component',
])

const UNTOUCHED_NOTE =
  'this line did not change, but at the base it had no such problem: another edit of the change caused it, such as a removed or changed comment'

/** Where a hunk ends: its last new line and its last base line, or the line before where it has none. */
type HunkEnd = { readonly head: number; readonly base: number | undefined }

const lastLine = (lines: BaseLines): number =>
  lines.count === 0 ? lines.start : lines.start + lines.count - 1

const hunkEnds = (file: ChangedFile): ReadonlyArray<HunkEnd> => [
  ...file.ranges.map((range) => ({
    head: range.end,
    base: range.replaces === undefined ? undefined : lastLine(range.replaces),
  })),
  ...(file.deletions ?? []).map((deletion) => ({
    head: deletion.after,
    base: lastLine(deletion),
  })),
]

/**
 * The base line that a line of the new version the change left alone was,
 * counted from the last hunk above it; undefined when that hunk does not say
 * which base lines it replaced.
 */
export const baseLineOf = (
  file: ChangedFile,
  line: number,
): number | undefined => {
  const above = hunkEnds(file)
    .filter((end) => end.head < line)
    .reduce<HunkEnd>((last, end) => (end.head >= last.head ? end : last), {
      head: 0,
      base: 0,
    })
  return above.base === undefined ? undefined : above.base + line - above.head
}

/** No hunk changed, added or removed a line within the finding's lines. */
const isUntouched = (file: ChangedFile, diagnostic: Diagnostic): boolean =>
  !file.ranges.some(
    (range) =>
      range.start <= diagnostic.endLine && diagnostic.line <= range.end,
  ) &&
  !(file.deletions ?? []).some(
    (deletion) =>
      diagnostic.line <= deletion.after && deletion.after < diagnostic.endLine,
  )

/**
 * The findings on lines the change left alone that the measured base version
 * did not have at the same base line, with the same flagged text.
 */
const newOnUntouchedLines = (
  elsewhere: ReadonlyArray<Diagnostic>,
  file: ChangedFile | undefined,
  base: BaseFindings | undefined,
  headText: string | undefined,
): ReadonlyArray<Diagnostic> => {
  const first = elsewhere[0]
  const baseText = first === undefined ? undefined : base?.texts.get(first.path)
  if (
    first === undefined ||
    file === undefined ||
    baseText === undefined ||
    base?.measured.has(toolPathKey(first.tool, first.path)) !== true
  ) {
    return []
  }
  const atBase = base.diagnostics.filter(
    (old) => countKey(old) === countKey(first),
  )
  return elsewhere.filter((diagnostic) => {
    const line = baseLineOf(file, diagnostic.line)
    const identity = identityOf(diagnostic, headText)
    return (
      isUntouched(file, diagnostic) &&
      line !== undefined &&
      identity !== undefined &&
      !atBase.some(
        (old) => old.line === line && identityOf(old, baseText) === identity,
      )
    )
  })
}

const NOTHING: Selection = { counted: [], preExisting: [] }

const findingsForGroup = (
  group: ReadonlyArray<Diagnostic>,
  file: ChangedFile | undefined,
  fileLevelRules: ReadonlySet<string>,
  base: BaseCounts | undefined,
  baseFindings: BaseFindings | undefined,
  headText: string | undefined,
  isOwnTextRule: boolean,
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
    matchedToBase(onRange, range, baseFindings, headText),
  )
  const added = onLines.filter((d) => !old.includes(d))
  const elsewhere = group.filter((d) => !onLines.includes(d))
  const atBase = baseCountFor(base, first)
  const rise = atBase === undefined ? 0 : group.length - atBase
  const isUnexplained = rise > added.length && elsewhere.length > 0
  const note = `${atBase} at the base, ${group.length} now`
  const untouched =
    isOwnTextRule && !isUnexplained
      ? newOnUntouchedLines(elsewhere, file, baseFindings, headText)
      : []
  return {
    counted: [
      ...added.map((d): Finding => ({ ...d, reason: 'changed-line' })),
      ...(isUnexplained
        ? elsewhere.map((d): Finding => ({ ...d, reason: 'count-rose', note }))
        : []),
      ...untouched.map(
        (d): Finding => ({
          ...d,
          reason: 'new-on-untouched-line',
          note: UNTOUCHED_NOTE,
        }),
      ),
    ],
    preExisting: old.map((d): Finding => ({ ...d, reason: 'changed-line' })),
  }
}

const byPlace = (a: Finding, b: Finding): number =>
  a.path.localeCompare(b.path) ||
  a.line - b.line ||
  (a.column ?? 0) - (b.column ?? 0) ||
  a.rule.localeCompare(b.rule)

/**
 * Picks out the problems a change added: those on lines it added or changed,
 * whole-file problems in files it added or renamed, and, where the base was
 * counted, problems elsewhere in a file whose count of that rule went up,
 * and, for `ownTextRules`, problems on lines the change left alone that the
 * base version did not have there. Problems that were already there are left out: those off the changed lines,
 * and, where `baseFindings` holds the base version's problems and
 * `headTexts` the changed files' texts, those on a changed line that match a
 * distinct problem in the base lines their hunk replaced, and those of a
 * GROWS_PAST_BASE_RULES rule on a component the base version already had one
 * for. Those of both kinds on changed lines come back in `preExisting`.
 */
export const selectAdded = (input: {
  readonly diagnostics: ReadonlyArray<Diagnostic>
  readonly changed: ReadonlyArray<ChangedFile>
  readonly fileLevelRules: ReadonlySet<string>
  /** Rules whose findings on untouched lines are compared with the base: see OWN_TEXT_RULES. */
  readonly ownTextRules?: ReadonlySet<string>
  readonly base?: BaseCounts
  readonly baseFindings?: BaseFindings
  /** The changed files' texts, by path, to read what each finding flags. */
  readonly headTexts?: ReadonlyMap<string, string>
}): Selection => {
  const files = new Map(input.changed.map((f) => [f.path, f]))
  const groups = Map.groupBy(input.diagnostics, countKey)
  const selections = [...groups.values()].map((group) => {
    const path = group[0]?.path
    const file = path === undefined ? undefined : files.get(path)
    const overAtBase = onComponentsOverAtBase(group, input.baseFindings)
    const selection = findingsForGroup(
      group.filter((d) => !overAtBase.includes(d)),
      file,
      input.fileLevelRules,
      input.base,
      input.baseFindings,
      path === undefined ? undefined : input.headTexts?.get(path),
      input.ownTextRules?.has(group[0]?.rule ?? '') === true,
    )
    return {
      counted: selection.counted,
      preExisting: [
        ...selection.preExisting,
        ...overAtBase
          .filter((d) =>
            (file?.ranges ?? []).some((range) => touches(d, range)),
          )
          .map(
            (d): Finding => ({
              ...d,
              reason: 'changed-line',
              note: OVER_AT_BASE_NOTE,
            }),
          ),
      ],
    }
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
