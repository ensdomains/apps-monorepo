import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { eslintConfig } from '../src/eslintConfig.ts'
import { packageDir } from '../src/paths.ts'

const repoRoot = join(packageDir, '..', '..')
const RULE = 'testing-library/prefer-user-event'
const USER_EVENT = '@testing-library/user-event'
const TEST_FILE_ENDINGS = ['.test.ts', '.test.tsx', '.spec.ts', '.spec.tsx']

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const workspaces: ReadonlyArray<string> = ['apps', 'packages', 'workers']
  .flatMap((group) =>
    readdirSync(join(repoRoot, group), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${group}/${entry.name}`),
  )
  .filter((directory) => existsSync(join(repoRoot, directory, 'package.json')))

const installsUserEvent = (directory: string): boolean => {
  const manifest: unknown = JSON.parse(
    readFileSync(join(repoRoot, directory, 'package.json'), 'utf8'),
  )
  return (
    isRecord(manifest) &&
    [manifest.dependencies, manifest.devDependencies].some(
      (dependencies) => isRecord(dependencies) && USER_EVENT in dependencies,
    )
  )
}

const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfigFile: true,
  overrideConfig: [...eslintConfig(repoRoot)],
})

/**
 * Whether the rule is switched on, at warn or error, for a file at this path.
 * ESLint gives a computed config's severities as numbers.
 */
const isOnFor = async (path: string): Promise<boolean> => {
  const config: unknown = await eslint.calculateConfigForFile(
    join(repoRoot, path),
  )
  const setting =
    isRecord(config) && isRecord(config.rules) ? config.rules[RULE] : undefined
  const severity = Array.isArray(setting) ? setting[0] : setting
  return severity === 1 || severity === 2
}

// testing.md: a project that installs user-event drives interaction with it.
// The rule is switched on by path, so this keeps the paths equal to the
// projects that install the package: a later install fails here until the
// ESLint block is widened to that project's tests.
describe(`${RULE} covers the projects that install ${USER_EVENT}`, () => {
  it('finds at least one such project', () => {
    expect(workspaces.filter(installsUserEvent).length).toBeGreaterThan(0)
  })

  it.each(workspaces)('%s', async (directory) => {
    const expected = installsUserEvent(directory)
    const switchedOn = await Promise.all(
      TEST_FILE_ENDINGS.map((ending) =>
        isOnFor(`${directory}/src/example${ending}`),
      ),
    )
    expect(switchedOn).toEqual(TEST_FILE_ENDINGS.map(() => expected))
  })
})
