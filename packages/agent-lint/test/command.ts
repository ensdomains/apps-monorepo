import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { packageDir } from '../src/paths.ts'

export type Finding = {
  readonly path: string
  readonly rule: string
  readonly line: number
  readonly severity: string
  readonly message: string
}

type Report = {
  readonly findings: ReadonlyArray<Finding>
  readonly errors: ReadonlyArray<string>
}

export const git = (root: string, args: ReadonlyArray<string>): string =>
  execFileSync(
    'git',
    [
      '-C',
      root,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { encoding: 'utf8' },
  ).trim()

export const write = (
  root: string,
  files: Readonly<Record<string, string>>,
): void => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
}

/** Runs the command on `root`, measuring the working tree from `base`. */
export const runCli = (root: string, base: string): Report => {
  const run = spawnSync(
    process.execPath,
    [
      join(packageDir, 'src', 'cli.ts'),
      '--repo',
      root,
      '--base',
      base,
      '--json',
    ],
    { encoding: 'utf8' },
  )
  const report: Report = JSON.parse(run.stdout)
  return report
}
