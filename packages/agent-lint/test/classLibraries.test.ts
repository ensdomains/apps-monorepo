import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { biomeConfig, packageDir } from '../src/paths.ts'

/**
 * The import ban lets every exported type of clsx and tailwind-merge through,
 * main entry and subpaths, and bans the rest. These tests read the type
 * declarations of the copies pnpm installed, so a release that adds a type
 * fails here until the ban's lists name it.
 */

const store = join(packageDir, '..', '..', 'node_modules', '.pnpm')

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Every installed copy of a package, as its folder in pnpm's store. */
const installedCopies = (name: string): ReadonlyArray<string> =>
  readdirSync(store)
    .filter((entry) => entry.startsWith(`${name}@`))
    .map((entry) => join(store, entry, 'node_modules', name))

/** The declaration files one export condition tree points at. */
const declarationFiles = (target: unknown): ReadonlyArray<string> => {
  if (typeof target === 'string') {
    return /\.d\.[cm]?ts$/u.test(target) ? [target] : []
  }
  return isRecord(target) ? Object.values(target).flatMap(declarationFiles) : []
}

/** Each subpath of a package (`.` for the main entry) with its declarations. */
const subpathDeclarations = (
  folder: string,
): ReadonlyArray<readonly [string, ReadonlyArray<string>]> => {
  const manifest: unknown = JSON.parse(
    readFileSync(join(folder, 'package.json'), 'utf8'),
  )
  const exportsMap = isRecord(manifest) ? manifest.exports : undefined
  return Object.entries(isRecord(exportsMap) ? exportsMap : {}).map(
    ([subpath, target]) => [
      subpath,
      declarationFiles(target).map((file) => join(folder, file)),
    ],
  )
}

/** The names a declaration file exports, split into types and values. */
const exportedNames = (
  file: string,
): {
  readonly types: ReadonlyArray<string>
  readonly values: ReadonlyArray<string>
} => {
  const program = ts.createProgram([file], {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
  })
  const checker = program.getTypeChecker()
  const source = program.getSourceFile(file)
  const moduleSymbol =
    source === undefined ? undefined : checker.getSymbolAtLocation(source)
  const symbols =
    moduleSymbol === undefined ? [] : checker.getExportsOfModule(moduleSymbol)
  const isValue = (symbol: ts.Symbol): boolean => {
    const target =
      (symbol.flags & ts.SymbolFlags.Alias) === 0
        ? symbol
        : checker.getAliasedSymbol(symbol)
    return (target.flags & ts.SymbolFlags.Value) !== 0
  }
  return {
    types: symbols.filter((symbol) => !isValue(symbol)).map((s) => s.name),
    values: symbols.filter(isValue).map((symbol) => symbol.name),
  }
}

const unique = (names: ReadonlyArray<string>): ReadonlyArray<string> =>
  [...new Set(names)].toSorted()

/** The type and value names of a package's subpaths that `keep` selects. */
const packageNames = (
  name: string,
  keep: (subpath: string) => boolean,
): {
  readonly types: ReadonlyArray<string>
  readonly values: ReadonlyArray<string>
} => {
  const files = installedCopies(name).flatMap((folder) =>
    subpathDeclarations(folder)
      .filter(([subpath]) => keep(subpath))
      .flatMap(([, declarations]) => declarations),
  )
  const names = files.map(exportedNames)
  return {
    types: unique(names.flatMap((entry) => entry.types)),
    values: unique(names.flatMap((entry) => entry.values)),
  }
}

const isMainEntry = (subpath: string): boolean => subpath === '.'
const isSubpath = (subpath: string): boolean => subpath !== '.'

/** Reads a JSONC file (comments, trailing commas) with TypeScript's parser. */
const readJsonc = (path: string): unknown =>
  ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8')).config

/** The import ban's options in a config or override block. */
const banOptions = (block: unknown): Readonly<Record<string, unknown>> => {
  const linter = isRecord(block) ? block.linter : undefined
  const rules = isRecord(linter) ? linter.rules : undefined
  const style = isRecord(rules) ? rules.style : undefined
  const ban = isRecord(style) ? style.noRestrictedImports : undefined
  return isRecord(ban) && isRecord(ban.options) ? ban.options : {}
}

const agent = readJsonc(biomeConfig)
const overrides: ReadonlyArray<unknown> =
  isRecord(agent) && Array.isArray(agent.overrides) ? agent.overrides : []
const testBlock = overrides.find(
  (override) =>
    isRecord(override) &&
    Array.isArray(override.includes) &&
    override.includes.includes('**/packages/transaction-manager/**') &&
    Object.keys(banOptions(override)).length > 0,
)

const pathEntry = (block: unknown, module: string): unknown => {
  const paths = banOptions(block).paths
  return isRecord(paths) ? paths[module] : undefined
}

const subpathPattern = (block: unknown, library: string): unknown => {
  const patterns = banOptions(block).patterns
  return (Array.isArray(patterns) ? patterns : []).find(
    (pattern: unknown) =>
      isRecord(pattern) &&
      Array.isArray(pattern.group) &&
      pattern.group.includes(`${library}/**`),
  )
}

const listed = (entry: unknown, key: string): ReadonlyArray<string> => {
  const value = isRecord(entry) ? entry[key] : undefined
  if (typeof value === 'string') return unique(value.split('|'))
  return Array.isArray(value)
    ? unique(value.filter((name) => typeof name === 'string'))
    : []
}

describe('the class libraries the import ban knows', () => {
  it.each(['clsx', 'tailwind-merge'])(
    'lets every exported type of %s through, and no function',
    (library) => {
      const main = packageNames(library, isMainEntry)
      const subpaths = packageNames(library, isSubpath)
      expect(main.types.length).toBeGreaterThan(0)
      expect(subpaths.types.length).toBeGreaterThan(0)
      expect(listed(pathEntry(agent, library), 'allowImportNames')).toEqual(
        main.types,
      )
      const pattern = subpathPattern(agent, library)
      expect(isRecord(pattern) && pattern.invertImportNamePattern).toBe(true)
      expect(listed(pattern, 'importNamePattern')).toEqual(
        unique([...main.types, ...subpaths.types]),
      )
      expect(
        listed(pattern, 'importNamePattern').filter((name) =>
          [...main.values, ...subpaths.values].includes(name),
        ),
      ).toEqual([])
    },
  )

  it('bans cx from class-variance-authority, a function it exports', () => {
    expect(
      packageNames('class-variance-authority', isMainEntry).values,
    ).toContain('cx')
    expect(
      listed(pathEntry(agent, 'class-variance-authority'), 'importNames'),
    ).toEqual(['cx'])
    expect(
      listed(
        subpathPattern(agent, 'class-variance-authority'),
        'importNamePattern',
      ),
    ).toEqual(['cx'])
  })

  it('bans classnames whole, which no workspace installs', () => {
    expect(installedCopies('classnames')).toEqual([])
    expect(typeof pathEntry(agent, 'classnames')).toBe('string')
    const pattern = subpathPattern(agent, 'classnames')
    expect(isRecord(pattern) ? Object.keys(pattern) : []).toEqual([
      'group',
      'message',
    ])
  })

  it.each(['clsx', 'tailwind-merge', 'class-variance-authority', 'classnames'])(
    'bans %s the same way in test files',
    (library) => {
      expect(pathEntry(testBlock, library)).toEqual(pathEntry(agent, library))
      expect(subpathPattern(testBlock, library)).toEqual(
        subpathPattern(agent, library),
      )
    },
  )
})
