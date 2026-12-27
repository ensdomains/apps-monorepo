import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { changedFiles, resolveBase } from '../src/git.ts'
import { packageDir } from '../src/paths.ts'

const git = (root: string, args: ReadonlyArray<string>): string =>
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

const write = (root: string, path: string, content: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}

const OLD_FILE = Array.from(
  { length: 12 },
  (_, line) => `export const value${line} = ${line}\n`,
).join('')

/** A repo whose one commit holds src/old.ts, and that commit's id. */
const repoWithOldFile = (): {
  readonly root: string
  readonly base: string
} => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-lint-git-')))
  git(root, ['init', '--quiet'])
  write(root, 'src/old.ts', OLD_FILE)
  git(root, ['add', '--all'])
  git(root, ['commit', '--quiet', '--message', 'base'])
  return { root, base: git(root, ['rev-parse', 'HEAD']) }
}

const indexPath = (root: string): string =>
  git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])

it('fast lint separates staged files from committed changes and runs GritQL on both', () => {
  const { root, base } = repoWithOldFile()
  const source =
    'export function run(unused: string) { try { run("") } catch {} }\n'
  write(root, 'src/committed.ts', source)
  git(root, ['add', 'src/committed.ts'])
  git(root, ['commit', '-qm', 'change'])
  write(root, 'src/staged.ts', source)
  git(root, ['add', 'src/staged.ts'])
  write(root, 'src/old.ts', source)

  const lint = (...args: string[]) => {
    const result = spawnSync(
      process.execPath,
      [
        '--experimental-strip-types',
        join(packageDir, 'src', 'fast.ts'),
        ...args,
      ],
      { cwd: root, encoding: 'utf8' },
    )
    expect(result.stderr).toContain('[no-empty-catch]')
    expect(result.stderr).toContain('noUnusedFunctionParameters')
    expect(result.stderr).not.toContain('old.ts')
    return result.stderr
  }
  const staged = lint('--staged')
  expect(lint()).toContain('staged.ts')
  expect(staged).toContain('staged.ts')
  expect(staged).not.toContain('committed.ts')
  const changed = lint('--changed', `--since=${base}`)
  expect(changed).toContain('committed.ts')
  expect(changed).not.toContain('staged.ts')
})

describe('changedFiles', () => {
  it('counts a file moved with plain mv, untracked at its new path, as renamed with no new lines', () => {
    const { root, base } = repoWithOldFile()
    mkdirSync(join(root, 'src/moved'))
    renameSync(join(root, 'src/old.ts'), join(root, 'src/moved/new.ts'))

    expect(changedFiles(root, base)).toEqual([
      {
        path: 'src/moved/new.ts',
        status: 'renamed',
        oldPath: 'src/old.ts',
        ranges: [],
      },
    ])
  })

  it('counts only the lines added to a moved file as new', () => {
    const { root, base } = repoWithOldFile()
    renameSync(join(root, 'src/old.ts'), join(root, 'src/new.ts'))
    write(root, 'src/new.ts', `${OLD_FILE}export const added = 1\n`)

    expect(changedFiles(root, base)).toEqual([
      {
        path: 'src/new.ts',
        status: 'renamed',
        oldPath: 'src/old.ts',
        ranges: [{ start: 13, end: 13, replaces: { start: 12, count: 0 } }],
      },
    ])
  })

  it('still counts an untracked file with no earlier path as added, every line new', () => {
    const { root, base } = repoWithOldFile()
    write(root, 'src/fresh.ts', 'export const a = 1\nexport const b = 2\n')

    expect(changedFiles(root, base)).toEqual([
      {
        path: 'src/fresh.ts',
        status: 'added',
        ranges: [{ start: 1, end: 2, replaces: { start: 0, count: 0 } }],
      },
    ])
  })

  it("leaves the repo's own index as it was", () => {
    const { root, base } = repoWithOldFile()
    renameSync(join(root, 'src/old.ts'), join(root, 'src/new.ts'))
    const index = readFileSync(indexPath(root))
    const status = git(root, ['status', '--porcelain'])

    changedFiles(root, base)

    expect(readFileSync(indexPath(root))).toEqual(index)
    expect(git(root, ['status', '--porcelain'])).toBe(status)
  })
})

describe('names read as they are written', () => {
  it('reads an untracked file whose name looks like pathspec magic as that file', () => {
    const { root, base } = repoWithOldFile()
    write(root, ':(top)odd.ts', 'export const odd = 1\n')
    expect(changedFiles(root, base).map((file) => file.path)).toEqual([
      ':(top)odd.ts',
    ])
  })

  it('reads a base that starts with a hyphen as a revision, not an option', () => {
    const { root } = repoWithOldFile()
    expect(() => resolveBase(root, '--all')).toThrow(
      /merge-base failed: .*not a valid object name --all/iu,
    )
  })
})
