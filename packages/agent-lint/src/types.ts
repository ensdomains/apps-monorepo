/**
 * The lines of the base version a hunk replaced: `count` lines from `start`
 * (1-based). A pure insertion replaced none: its count is 0.
 */
export type BaseLines = { readonly start: number; readonly count: number }

/**
 * An inclusive, 1-based range of lines in the new version of a file, and the
 * base lines its hunk replaced. A range that does not say which base lines it
 * replaced is matched to none, so every finding on it counts.
 */
export type LineRange = {
  readonly start: number
  readonly end: number
  readonly replaces?: BaseLines
}

export type FileStatus = 'added' | 'modified' | 'renamed'

/**
 * Base lines a hunk removed and added nothing for, and the line of the new
 * version they followed (0 at its start).
 */
export type Deletion = BaseLines & { readonly after: number }

/**
 * A file the change touches, with the lines it added or changed, and the
 * hunks that only removed lines, when it has any.
 */
export type ChangedFile = {
  readonly path: string
  readonly status: FileStatus
  readonly oldPath?: string
  readonly ranges: ReadonlyArray<LineRange>
  readonly deletions?: ReadonlyArray<Deletion>
}

export type Tool = 'biome' | 'eslint' | 'tsc' | 'text'

/**
 * One problem a checker reported, located by repo-relative path and lines.
 * `column` and `endColumn` bound its span on `line` and `endLine`, 1-based,
 * the end excluded, in the tool's own units (code points for Biome, UTF-16
 * code units for ESLint and the text checks); a tool that gives no span
 * leaves them out.
 */
export type Diagnostic = {
  readonly tool: Tool
  readonly rule: string
  readonly path: string
  readonly line: number
  readonly endLine: number
  readonly column?: number
  readonly endColumn?: number
  readonly message: string
}

/**
 * Why a problem counts as the change's own:
 * - `changed-line`: it sits on a line the change added or changed.
 * - `file-rule`: a whole-file rule on a file the change added or renamed.
 * - `count-rose`: it sits elsewhere, but the file has more problems of this
 *   rule than it had at the base.
 * - `new-on-untouched-line`: it sits on lines the change left alone, which
 *   had no such problem at the base.
 */
export type Reason =
  | 'changed-line'
  | 'file-rule'
  | 'count-rose'
  | 'new-on-untouched-line'

export type Finding = Diagnostic & {
  readonly reason: Reason
  readonly note?: string
}

/**
 * Problem counts measured on the base version. `measured` holds the
 * tool-and-path pairs that were checked at the base; a measured pair with no
 * entry in `counts` had none of that rule.
 */
export type BaseCounts = {
  readonly measured: ReadonlySet<string>
  readonly counts: ReadonlyMap<string, number>
}

/**
 * Problems found on the base versions of the changed files, located at each
 * file's new path, with those versions' texts. `measured` holds the
 * tool-and-path pairs whose base version was checked and parsed; for any
 * other pair the base is unknown.
 */
export type BaseFindings = {
  readonly measured: ReadonlySet<string>
  readonly diagnostics: ReadonlyArray<Diagnostic>
  readonly texts: ReadonlyMap<string, string>
}

/**
 * The problems a change is responsible for, and those on its changed lines
 * that the base version already had at the matching place, which do not count.
 */
export type Selection = {
  readonly counted: ReadonlyArray<Finding>
  readonly preExisting: ReadonlyArray<Finding>
}

/**
 * A finding fails the run as an error, or is reported as a warning that does
 * not fail it.
 */
export type Severity = 'error' | 'warning'

export type RatedFinding = Finding & { readonly severity: Severity }

/** A file ESLint linted without type information, and why it had none. */
export type UntypedFile = { readonly path: string; readonly reason: string }
