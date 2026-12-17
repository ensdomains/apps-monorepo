import { join } from 'node:path'
import type { Finding } from './types.ts'

/**
 * Rules whose findings Biome fixes by itself with `--write`: the agent
 * settings mark their fix as safe. The value is the name `--only` takes.
 */
export const SELF_FIXING: Readonly<Record<string, string>> = {
  'lint/nursery/useSortedClasses': 'nursery/useSortedClasses',
}

/** One command that fixes every finding of a rule, and the findings it fixes. */
export type SelfFix = {
  readonly rule: string
  readonly command: string
  readonly findings: number
}

/** A word the shell reads as it is, quoted where it holds anything else (route files hold `$`). */
export const shellWord = (word: string): string =>
  /^[\w./@+=:,-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`

/**
 * The command that fixes the findings of each self-fixing rule, with absolute
 * paths so that it works from any folder. agent-lint itself changes no file.
 */
export const selfFixes = (input: {
  readonly findings: ReadonlyArray<Pick<Finding, 'rule' | 'path'>>
  readonly biome: string
  readonly config: string
  readonly root: string
}): ReadonlyArray<SelfFix> =>
  Object.entries(SELF_FIXING).flatMap(([rule, only]) => {
    const ofRule = input.findings.filter((finding) => finding.rule === rule)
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
    return [{ rule, command, findings: ofRule.length }]
  })
