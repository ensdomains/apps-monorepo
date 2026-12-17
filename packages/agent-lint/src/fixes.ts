import { join } from 'node:path'
import type { Finding } from './types.ts'

/**
 * Rules whose findings Biome fixes by itself with `--write`: the agent
 * settings mark their fix as safe. The value is the name `--only` takes.
 */
export const SELF_FIXING: Readonly<Record<string, string>> = {
  'lint/nursery/useSortedClasses': 'nursery/useSortedClasses',
}

/** One command that fixes the findings of a rule in `paths`, and how many it fixes. */
export type SelfFix = {
  readonly rule: string
  readonly command: string
  readonly findings: number
  /** The repo-relative files the command rewrites. */
  readonly paths: ReadonlyArray<string>
}

/** A word the shell reads as it is, quoted where it holds anything else (route files hold `$`). */
export const shellWord = (word: string): string =>
  /^[\w./@+=:,-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`

/**
 * The command that fixes the findings of each self-fixing rule, with absolute
 * paths so that it works from any folder. The command rewrites whole files,
 * so it names only files whose base version had no finding of the rule
 * (`isCleanAtBase`): there it changes only what the change wrote. Findings in
 * other files are left for the report to list. agent-lint itself changes no
 * file.
 */
export const selfFixes = (input: {
  readonly findings: ReadonlyArray<Pick<Finding, 'rule' | 'path'>>
  readonly biome: string
  readonly config: string
  readonly root: string
  readonly isCleanAtBase: (rule: string, path: string) => boolean
}): ReadonlyArray<SelfFix> =>
  Object.entries(SELF_FIXING).flatMap(([rule, only]) => {
    const ofRule = input.findings.filter(
      (finding) =>
        finding.rule === rule && input.isCleanAtBase(rule, finding.path),
    )
    if (ofRule.length === 0) return []
    const paths = [...new Set(ofRule.map((finding) => finding.path))]
    const command = [
      input.biome,
      'lint',
      '--write',
      `--only=${only}`,
      `--config-path=${input.config}`,
      ...paths.map((path) => join(input.root, path)),
    ]
      .map(shellWord)
      .join(' ')
    return [{ rule, command, findings: ofRule.length, paths }]
  })
