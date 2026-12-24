import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import {
  eslintConfig,
  INVARIANT_PACKAGES,
  isPlugin,
} from '../src/eslintConfig.ts'
import { biomeConfig, packageDir } from '../src/paths.ts'
import { TEST_LIKE_GLOBS } from '../src/testLike.ts'

type Groups = Readonly<Record<string, Readonly<Record<string, unknown>>>>

/** Reads a JSONC file (comments, trailing commas) with TypeScript's parser. */
const readJsonc = (path: string): unknown => {
  const { config, error } = ts.parseConfigFileTextToJson(
    path,
    readFileSync(path, 'utf8'),
  )
  if (error !== undefined) throw new Error(`could not parse ${path}`)
  return config
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const ruleGroups = (config: unknown): Groups => {
  const rules =
    isRecord(config) && isRecord(config.linter)
      ? config.linter.rules
      : undefined
  if (!isRecord(rules)) return {}
  return Object.fromEntries(
    Object.entries(rules).flatMap(([group, settings]) =>
      isRecord(settings) ? [[group, settings]] : [],
    ),
  )
}

/** A rule's level, whether written as `"error"` or `{ "level": "error" }`. */
const level = (setting: unknown): string | undefined => {
  if (typeof setting === 'string') return setting
  if (isRecord(setting) && typeof setting.level === 'string') {
    return setting.level
  }
  return undefined
}

/** `group/rule` for every rule a config switches on at warn or error. */
const switchedOn = (groups: Groups): ReadonlyArray<string> =>
  Object.entries(groups).flatMap(([group, rules]) =>
    Object.entries(rules).flatMap(([rule, setting]) => {
      const l = level(setting)
      return l === 'warn' || l === 'error' || l === 'on'
        ? [`${group}/${rule}`]
        : []
    }),
  )

const repoRoot = join(packageDir, '..', '..')
const humanConfigs = [
  'biome.jsonc',
  'apps/manager/biome.jsonc',
  'workers/api-worker/biome.jsonc',
]

describe('the agent Biome config', () => {
  const agent = readJsonc(biomeConfig)
  const agentGroups = ruleGroups(agent)

  it('starts from the recommended preset, as the human root config does', () => {
    const preset =
      isRecord(agent) && isRecord(agent.linter) && isRecord(agent.linter.rules)
        ? agent.linter.rules.preset
        : undefined
    expect(preset).toBe('recommended')
  })

  it('reads the human root config (a guard against a parser that finds nothing)', () => {
    expect(
      switchedOn(ruleGroups(readJsonc(join(repoRoot, 'biome.jsonc')))),
    ).toContain('suspicious/noExplicitAny')
  })

  it.each(humanConfigs)('holds every rule %s switches on, at error', (file) => {
    const human = switchedOn(ruleGroups(readJsonc(join(repoRoot, file))))
    const weaker = human.filter((id) => {
      const [group = '', rule = ''] = id.split('/')
      return level(agentGroups[group]?.[rule]) !== 'error'
    })
    expect(weaker).toEqual([])
  })

  it('sets the cognitive complexity limit of the human root config', () => {
    const limit = (groups: Groups): unknown => {
      const setting = groups.complexity?.noExcessiveCognitiveComplexity
      return isRecord(setting) && isRecord(setting.options)
        ? setting.options.maxAllowedComplexity
        : undefined
    }
    const human = limit(ruleGroups(readJsonc(join(repoRoot, 'biome.jsonc'))))
    expect(human).toBe(70)
    expect(limit(agentGroups)).toBe(human)
  })

  it('sets the file-length limit of the human root config', () => {
    const limit = (groups: Groups): unknown => {
      const setting = groups.style?.noExcessiveLinesPerFile
      return isRecord(setting) && isRecord(setting.options)
        ? setting.options.maxLines
        : undefined
    }
    const human = limit(ruleGroups(readJsonc(join(repoRoot, 'biome.jsonc'))))
    expect(human).toBe(3094)
    expect(limit(agentGroups)).toBe(human)
  })
})

/** Names a test kind: a test, spec, end-to-end test, mock, story or fixture. */
const NAMES_A_TEST_KIND = /test|spec|e2e|mock|stor|fixture/iu

/** Every rule an override of a config switches off, as `files: group/rule`. */
const switchedOff = (config: unknown): ReadonlyArray<string> => {
  const overrides =
    isRecord(config) && Array.isArray(config.overrides) ? config.overrides : []
  return overrides.flatMap((override: unknown) => {
    const files =
      isRecord(override) && Array.isArray(override.includes)
        ? override.includes.join(', ')
        : ''
    return Object.entries(ruleGroups(override)).flatMap(([group, rules]) =>
      Object.entries(rules).flatMap(([rule, setting]) =>
        level(setting) === 'off' ? [`${files}: ${group}/${rule}`] : [],
      ),
    )
  })
}

describe('what the agent Biome config switches off', () => {
  it('is only what main switches off for the same files, or rules main does not use', () => {
    expect(switchedOff(readJsonc(biomeConfig))).toEqual([
      // As the root biome.jsonc: Playwright's empty fixture pattern.
      '**/e2e/fixtures/**: correctness/noEmptyPattern',
      // As workers/api-worker/biome.jsonc.
      '**/workers/api-worker/package.json: nursery/noRestrictedDependencies',
      // Agent-only rules, not on in any of main's configs.
      '**/src/routes/**, **/components/ui/**, **/*.ts: nursery/useReactFunctionComponentDefinition',
      '**/packages/utils/src/tanstack-query/**: style/noRestrictedImports',
      '**/src/routes/**, **/*.d.ts, **/*.test-d.ts, **/MOCK.ts, **/e2e/**, **/.github/**, !**/components/ui/**, !**/packages/transaction-manager/**, !**/packages/smart-account/**, !**/packages/shared-schema/**, !**/packages/utils/**: style/useFilenamingConvention',
      // Test kinds: off there on main too.
      `${TEST_LIKE_GLOBS.join(', ')}: complexity/noExcessiveCognitiveComplexity`,
      // Test kinds, agent-only rules.
      `${TEST_LIKE_GLOBS.join(', ')}: nursery/noJsRestrictedProperties`,
      // Test kinds: off there on main too.
      `${TEST_LIKE_GLOBS.join(', ')}: style/noExcessiveLinesPerFile`,
      // Test kinds, agent-only rules.
      `${TEST_LIKE_GLOBS.join(', ')}: style/useFilenamingConvention`,
    ])
  })

  it('names none of these agent-only rules in the human configs', () => {
    const named = humanConfigs.flatMap((file) =>
      Object.entries(ruleGroups(readJsonc(join(repoRoot, file)))).flatMap(
        ([group, rules]) =>
          Object.keys(rules).map((rule) => `${group}/${rule}`),
      ),
    )
    expect(
      [
        'nursery/useReactFunctionComponentDefinition',
        'style/noRestrictedImports',
        'style/useFilenamingConvention',
        'nursery/noJsRestrictedProperties',
      ].filter((rule) => named.includes(rule)),
    ).toEqual([])
  })
})

describe('the test-like file list', () => {
  const TEST_SUPPORT_FOLDERS: ReadonlyArray<string> = [
    '**/__mocks__/**',
    '**/__tests__/**',
    '**/.storybook/**',
  ]

  it("is main's, the root biome.jsonc's override where rules warn, each glob from **/, and then the test support folders", () => {
    const root = readJsonc(join(repoRoot, 'biome.jsonc'))
    const overrides =
      isRecord(root) && Array.isArray(root.overrides) ? root.overrides : []
    const warns = (override: unknown): boolean =>
      isRecord(override) &&
      Object.values(ruleGroups(override)).some((rules) =>
        Object.values(rules).some((setting) => level(setting) === 'warn'),
      )
    const warning = overrides.filter(warns)
    expect(warning).toHaveLength(1)
    const includes = isRecord(warning[0]) ? warning[0].includes : undefined
    expect(Array.isArray(includes)).toBe(true)
    expect(
      (Array.isArray(includes) ? includes : []).map((glob: unknown) =>
        typeof glob === 'string' && !glob.startsWith('**/')
          ? `**/${glob}`
          : glob,
      ),
    ).toEqual(
      TEST_LIKE_GLOBS.filter((glob) => !TEST_SUPPORT_FOLDERS.includes(glob)),
    )
    expect(TEST_LIKE_GLOBS.slice(-TEST_SUPPORT_FOLDERS.length)).toEqual(
      TEST_SUPPORT_FOLDERS,
    )
  })

  it('is the only list of test kinds the plugin scopes exclude', () => {
    const agent = readJsonc(biomeConfig)
    const plugins =
      isRecord(agent) && Array.isArray(agent.plugins) ? agent.plugins : []
    const excluded = plugins.flatMap((plugin: unknown) =>
      isRecord(plugin) && Array.isArray(plugin.includes)
        ? plugin.includes.flatMap((glob: unknown) =>
            typeof glob === 'string' && glob.startsWith('!')
              ? [glob.slice(1)]
              : [],
          )
        : [],
    )
    expect(excluded.length).toBeGreaterThan(0)
    expect(
      excluded.filter(
        (glob) =>
          NAMES_A_TEST_KIND.test(glob) && !TEST_LIKE_GLOBS.includes(glob),
      ),
    ).toEqual([])
  })

  it('is the only list of test kinds the ESLint rules ignore', () => {
    const ignored = eslintConfig('/repo').flatMap((block) =>
      block.rules === undefined ? [] : (block.ignores ?? []),
    )
    expect(ignored.length).toBeGreaterThan(0)
    expect(
      ignored.filter(
        (glob) =>
          NAMES_A_TEST_KIND.test(glob) && !TEST_LIKE_GLOBS.includes(glob),
      ),
    ).toEqual([])
  })

  it('is the same in the Biome config and in src/testLike.ts', () => {
    const agent = readJsonc(biomeConfig)
    const overrides =
      isRecord(agent) && Array.isArray(agent.overrides) ? agent.overrides : []
    const testOverride = overrides.find(
      (o: unknown) =>
        isRecord(o) &&
        Array.isArray(o.includes) &&
        o.includes.includes('**/*.test.*'),
    )
    expect(isRecord(testOverride) ? testOverride.includes : undefined).toEqual([
      ...TEST_LIKE_GLOBS,
    ])
  })

  it('is whole wherever a Biome scope or an ESLint block copies the list of main', () => {
    const agent = readJsonc(biomeConfig)
    const listsIn = (key: 'overrides' | 'plugins'): ReadonlyArray<unknown> =>
      isRecord(agent) && Array.isArray(agent[key]) ? agent[key] : []
    const globsOf = (entry: unknown): ReadonlyArray<string> =>
      isRecord(entry) && Array.isArray(entry.includes)
        ? entry.includes.flatMap((glob: unknown) =>
            typeof glob === 'string' ? [glob.replace(/^!/u, '')] : [],
          )
        : []
    const mainList = TEST_LIKE_GLOBS.filter(
      (glob) => !TEST_SUPPORT_FOLDERS.includes(glob),
    )
    const copies = [
      ...listsIn('overrides').map(globsOf),
      ...listsIn('plugins').map(globsOf),
      ...eslintConfig('/repo').map((block) => block.ignores ?? []),
    ].filter((globs) => mainList.every((glob) => globs.includes(glob)))
    expect(copies.length).toBeGreaterThan(1)
    expect(
      copies.map((globs) =>
        TEST_LIKE_GLOBS.filter((glob) => !globs.includes(glob)),
      ),
    ).toEqual(copies.map(() => []))
  })
})

describe('the packages no-throw applies to', () => {
  it('are utils and every workspace package that depends on it', () => {
    const dependsOnUtils = (dir: string): boolean => {
      const manifest: unknown = JSON.parse(
        readFileSync(join(repoRoot, dir, 'package.json'), 'utf8'),
      )
      if (!isRecord(manifest)) return false
      return [manifest.dependencies, manifest.devDependencies].some(
        (deps) => isRecord(deps) && '@ens-apps/utils' in deps,
      )
    }
    const workspaces = ['apps', 'packages', 'workers'].flatMap((group) =>
      readdirSync(join(repoRoot, group), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => `${group}/${entry.name}`)
        .filter((dir) => existsSync(join(repoRoot, dir, 'package.json'))),
    )
    expect([...INVARIANT_PACKAGES]).toEqual(
      workspaces
        .filter((dir) => dir === 'packages/utils' || dependsOnUtils(dir))
        .sort(),
    )
  })
})

describe('the ESLint plugin check', () => {
  it('accepts a plugin whose every rule has a create function', () => {
    expect(isPlugin({ rules: { a: { create: () => ({}) } } })).toBe(true)
  })

  it.each([
    ['nothing', undefined],
    ['an object without rules', { meta: {} }],
    ['a rule without create', { rules: { a: { meta: {} } } }],
  ])('refuses %s', (_, value) => {
    expect(isPlugin(value)).toBe(false)
  })

  it('accepts every plugin the configuration loads', () => {
    expect(
      eslintConfig('/repo').flatMap((block) =>
        Object.values(block.plugins ?? {}).filter(
          (plugin) => !isPlugin(plugin),
        ),
      ),
    ).toEqual([])
  })
})

describe('the import ban in the files that define cn', () => {
  const CLASS_LIBRARIES: ReadonlyArray<string> = [
    'clsx',
    'tailwind-merge',
    'class-variance-authority',
    'classnames',
  ]
  const CN_FILE = 'src/lib/utils.ts'
  const agent = readJsonc(biomeConfig)
  const overrides: ReadonlyArray<unknown> =
    isRecord(agent) && Array.isArray(agent.overrides) ? agent.overrides : []
  const includes = (block: unknown): ReadonlyArray<unknown> =>
    isRecord(block) && Array.isArray(block.includes) ? block.includes : []
  const importBan = (block: unknown): unknown =>
    ruleGroups(block).style?.noRestrictedImports
  const options = (block: unknown): Readonly<Record<string, unknown>> => {
    const setting = importBan(block)
    return isRecord(setting) && isRecord(setting.options) ? setting.options : {}
  }
  /** Whether a path entry or a pattern names a class library or its subpaths. */
  const isClassEntry = (module: string): boolean =>
    CLASS_LIBRARIES.some(
      (library) => module === library || module === `${library}/**`,
    )
  const patternGroup = (pattern: unknown): ReadonlyArray<unknown> =>
    isRecord(pattern) && Array.isArray(pattern.group) ? pattern.group : []
  /** A block's import ban without its class libraries' entries. */
  const withoutClassEntries = (block: unknown): unknown => {
    const { paths, patterns, ...rest } = options(block)
    return {
      level: 'error',
      options: {
        ...rest,
        paths: Object.fromEntries(
          Object.entries(isRecord(paths) ? paths : {}).filter(
            ([module]) => !isClassEntry(module),
          ),
        ),
        patterns: (Array.isArray(patterns) ? patterns : []).filter(
          (pattern: unknown) =>
            !patternGroup(pattern).some(
              (module) => typeof module === 'string' && isClassEntry(module),
            ),
        ),
      },
    }
  }
  /** The class libraries a block bans, by path and by subpath. */
  const classEntries = (block: unknown): ReadonlyArray<string> => {
    const { paths, patterns } = options(block)
    return [
      ...Object.keys(isRecord(paths) ? paths : {}),
      ...(Array.isArray(patterns) ? patterns : []).flatMap(patternGroup),
    ].filter(
      (module): module is string =>
        typeof module === 'string' && isClassEntry(module),
    )
  }
  const testBlock = overrides.find(
    (override) =>
      importBan(override) !== undefined &&
      includes(override).includes('**/packages/transaction-manager/**'),
  )
  const cnOverrides = overrides.filter((override) =>
    includes(override).some(
      (glob) => typeof glob === 'string' && glob.endsWith(`/${CN_FILE}`),
    ),
  )
  const ALL_CLASS_ENTRIES = CLASS_LIBRARIES.flatMap((library) => [
    library,
    `${library}/**`,
  ])

  it('bans the class libraries and their subpaths in the main block and the test block', () => {
    expect(classEntries(agent)).toEqual(ALL_CLASS_ENTRIES.toSorted(byEntry))
    expect(classEntries(testBlock)).toEqual(ALL_CLASS_ENTRIES.toSorted(byEntry))
  })

  it("restates every entry of the main block but the class libraries' in the cn files", () => {
    expect(cnOverrides).toHaveLength(2)
    expect(includes(cnOverrides[0])).toEqual([`**/${CN_FILE}`])
    expect(importBan(cnOverrides[0])).toEqual(withoutClassEntries(agent))
  })

  it("restates every entry of the test block but the class libraries' in the cn files of its folders, after it", () => {
    const folders = includes(testBlock).filter(
      (glob): glob is string =>
        typeof glob === 'string' &&
        glob.startsWith('**/') &&
        glob.endsWith('/**'),
    )
    const exclusions = includes(testBlock).filter(
      (glob) => typeof glob === 'string' && glob.startsWith('!'),
    )
    expect(includes(cnOverrides[1])).toEqual([
      ...folders.map((folder) => `${folder}/${CN_FILE}`),
      ...exclusions,
    ])
    expect(overrides.indexOf(cnOverrides[1])).toBeGreaterThan(
      overrides.indexOf(testBlock),
    )
    expect(importBan(cnOverrides[1])).toEqual(withoutClassEntries(testBlock))
  })
})

/** Orders class entries as the config lists them: paths first, then subpaths. */
const byEntry = (first: string, second: string): number =>
  Number(first.endsWith('/**')) - Number(second.endsWith('/**'))
