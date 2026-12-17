import type { Diagnostic } from './types.ts'

type Prerequisite = {
  readonly rule: string
  /** The repo-relative file the rule's advice needs. */
  readonly file: string
}

/**
 * Rules that point at code a checkout may not have. no-throw sends a state
 * only a bug can reach to invariant() in packages/utils, which arrives with
 * this tool, so in this repository the file is always there. The guard
 * matters only when `--repo` names a checkout from before that file landed,
 * which cannot follow the rule: there the rule does not apply.
 */
const PREREQUISITES: ReadonlyArray<Prerequisite> = [
  { rule: 'agent/no-throw', file: 'packages/utils/src/invariant.ts' },
]

/** Drops findings of a rule whose prerequisite file the checked repo lacks. */
export const withPrerequisites = (
  diagnostics: ReadonlyArray<Diagnostic>,
  exists: (path: string) => boolean,
): ReadonlyArray<Diagnostic> =>
  diagnostics.filter((d) => {
    const file = PREREQUISITES.find((p) => p.rule === d.rule)?.file
    return file === undefined || exists(file)
  })
