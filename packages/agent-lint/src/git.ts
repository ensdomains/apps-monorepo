import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseDiff } from './diff.ts'
import { stderrOf } from './process.ts'
import type { ChangedFile } from './types.ts'

/**
 * Runs git and returns its stdout. A failure throws an error that holds git's
 * first line of complaint, and git's own stderr is not printed.
 */
const git = (
  root: string,
  args: ReadonlyArray<string>,
  options: { readonly indexFile?: string; readonly input?: string } = {},
): string => {
  try {
    return execFileSync(
      'git',
      [
        '--no-optional-locks',
        // Paths from the change are names, never patterns or pathspec magic.
        '--literal-pathspecs',
        '-C',
        root,
        '-c',
        'core.quotePath=false',
        ...args,
      ],
      {
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        stdio: ['pipe', 'pipe', 'pipe'],
        ...(options.input === undefined ? {} : { input: options.input }),
        ...(options.indexFile === undefined
          ? {}
          : { env: { ...process.env, GIT_INDEX_FILE: options.indexFile } }),
      },
    )
  } catch (error) {
    const complaint = stderrOf(error)?.trim().split('\n')[0]
    throw new Error(
      `git ${args[0] ?? ''} failed: ${complaint ?? 'no message'}`,
      {
        cause: error,
      },
    )
  }
}

export const repoRoot = (dir: string): string =>
  git(dir, ['rev-parse', '--show-toplevel']).trim()

const refExists = (root: string, ref: string): boolean => {
  try {
    git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
    return true
  } catch {
    // rev-parse --verify fails when the ref does not exist.
    return false
  }
}

/**
 * The commit a change is measured from: where HEAD split from `ref`.
 * Defaults to origin/main, falling back to main.
 */
export const resolveBase = (root: string, ref: string | undefined): string => {
  const target =
    ref ?? (refExists(root, 'origin/main') ? 'origin/main' : 'main')
  return git(root, ['merge-base', '--end-of-options', 'HEAD', target]).trim()
}

const untrackedFiles = (root: string): ReadonlyArray<string> =>
  git(root, ['ls-files', '--others', '--exclude-standard', '-z'])
    .split('\0')
    .filter((path) => path !== '')

const diffAgainst = (
  root: string,
  base: string,
  indexFile?: string,
): ReadonlyArray<ChangedFile> =>
  parseDiff(
    git(
      root,
      [
        'diff',
        '-U0',
        '--no-color',
        '--no-ext-diff',
        '--minimal',
        '--find-renames',
        '--diff-filter=ACMR',
        base,
      ],
      indexFile === undefined ? {} : { indexFile },
    ),
  )

/**
 * Runs `use` with a copy of the repo's index in which the untracked files are
 * marked intent-to-add, so a diff sees them and git's rename detection can
 * pair a file moved with plain `mv` with the path it left. The repo's own
 * index is never written.
 */
const withUntrackedInIndex = <T>(
  root: string,
  untracked: ReadonlyArray<string>,
  use: (indexFile: string) => T,
): T => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lint-index-'))
  const indexFile = join(dir, 'index')
  try {
    const realIndex = git(root, [
      'rev-parse',
      '--path-format=absolute',
      '--git-path',
      'index',
    ]).trim()
    if (existsSync(realIndex)) copyFileSync(realIndex, indexFile)
    git(
      root,
      [
        'add',
        '--intent-to-add',
        '--pathspec-from-file=-',
        '--pathspec-file-nul',
      ],
      { indexFile, input: `${untracked.join('\0')}\0` },
    )
    return use(indexFile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Every file the working tree changes against the base, committed or not,
 * plus untracked files that git does not ignore. An untracked file that git
 * matches by content to a file deleted since the base, such as one moved with
 * plain `mv`, counts as that file renamed, so its old lines are not new.
 */
export const changedFiles = (
  root: string,
  base: string,
): ReadonlyArray<ChangedFile> => {
  const untracked = untrackedFiles(root)
  return untracked.length === 0
    ? diffAgainst(root, base)
    : withUntrackedInIndex(root, untracked, (indexFile) =>
        diffAgainst(root, base, indexFile),
      )
}

/** A file's content at a commit, or undefined when it did not exist there. */
export const fileAt = (
  root: string,
  rev: string,
  path: string,
): string | undefined => {
  try {
    return execFileSync(
      'git',
      ['--no-optional-locks', '-C', root, 'show', `${rev}:${path}`],
      {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    )
  } catch {
    // git show fails when the file did not exist at that commit.
    return undefined
  }
}
