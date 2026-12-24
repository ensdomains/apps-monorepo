import { basename, dirname, join } from 'node:path'
import { ESLintUtils, type TSESTree } from '@typescript-eslint/utils'
import ts from 'typescript'
import { createRule } from './create.ts'

/** The folder of the nearest package.json above a file. */
const packageRoot = (file: string): string | undefined => {
  const directory = dirname(file)
  if (directory === file) return undefined
  return ts.sys.fileExists(join(directory, 'package.json'))
    ? directory
    : packageRoot(directory)
}

const targetOf = (checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol =>
  (symbol.flags & ts.SymbolFlags.Alias) === 0
    ? symbol
    : checker.getAliasedSymbol(symbol)

const moduleExports = (
  program: ts.Program,
  fileName: string,
): ReadonlyArray<ts.Symbol> => {
  const checker = program.getTypeChecker()
  const sourceFile = program.getSourceFile(fileName)
  const moduleSymbol =
    sourceFile === undefined
      ? undefined
      : checker.getSymbolAtLocation(sourceFile)
  return moduleSymbol === undefined
    ? []
    : checker.getExportsOfModule(moduleSymbol)
}

/**
 * The tables the registry carries, each under its name in `TABLE`: an export
 * of the schema's index whose name is a key of the connection module's
 * `TABLE`, keyed by the declaration it resolves to. `TABLE` keeps only the
 * schema's `AnyPgTable` members, so a `relations()` value, an enum or a type
 * is never among them. Empty when either module is missing.
 */
const registryTables = (
  program: ts.Program,
  databaseFolder: string,
): ReadonlyMap<ts.Symbol, string> => {
  const checker = program.getTypeChecker()
  const registry = moduleExports(
    program,
    join(databaseFolder, 'index.ts'),
  ).find((symbol) => symbol.getName() === 'TABLE')
  const names = new Set(
    registry === undefined
      ? []
      : checker
          .getTypeOfSymbol(targetOf(checker, registry))
          .getProperties()
          .map((property) => property.getName()),
  )
  return new Map(
    moduleExports(program, join(databaseFolder, 'schema', 'index.ts'))
      .filter((symbol) => names.has(symbol.getName()))
      .map((symbol) => [targetOf(checker, symbol), symbol.getName()] as const),
  )
}

type Options = [{ readonly registryTablesFromAnyModule?: boolean }]

/**
 * drizzle.md "Reference tables through the typed `TABLE` registry or the
 * `schema` namespace" (Guideline): outside the database folder, code reaches
 * a table as `TABLE.name` or `schema.name` from the connection module, never
 * by importing it from the schema file that declares it. Reports a value
 * import, named or default, of a table the registry carries from one file of
 * the package's own schema folder, and a namespace import of such a file.
 * With `registryTablesFromAnyModule`, such a table imported by name from any
 * module is reported too, the schema's index among them, after following
 * re-exports.
 */
export const tablesThroughRegistry = createRule<Options, 'imported' | 'file'>({
  name: 'tables-through-registry',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Outside the database folder, code reaches a table as `TABLE.name` or `schema.name` from the connection module, never by importing it from the schema file that declares it.',
    },
    messages: {
      imported:
        'Reach this table as `TABLE.{{name}}` (or `schema.{{name}}`) from `#core/database/index.js`, not by importing it.',
      file: 'Reach the tables of this file through `TABLE` (such as `TABLE.{{name}}`) or `schema` from `#core/database/index.js`, not by importing the file.',
    },
    schema: [
      {
        type: 'object',
        properties: { registryTablesFromAnyModule: { type: 'boolean' } },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ registryTablesFromAnyModule: false }],
  },
  create(context, [{ registryTablesFromAnyModule = false }]) {
    const root = packageRoot(context.physicalFilename)
    if (root === undefined) return {}
    const databaseFolder = join(root, 'src', 'core', 'database')
    if (context.physicalFilename.startsWith(`${databaseFolder}/`)) return {}
    const schemaFolder = join(databaseFolder, 'schema')
    /** A file of this package's schema folder other than an index. */
    const isSchemaFile = (fileName: string): boolean =>
      fileName.startsWith(`${schemaFolder}/`) &&
      !/^index\.[cm]?tsx?$/u.test(basename(fileName))
    const services = ESLintUtils.getParserServices(context)
    const program = services.program
    const checker = program.getTypeChecker()
    // Read once per file, at its first import that is not type-only.
    let registry: ReadonlyMap<ts.Symbol, string> | null = null
    const registryName = (symbol: ts.Symbol): string | undefined => {
      if (registry === null) registry = registryTables(program, databaseFolder)
      return registry.get(targetOf(checker, symbol))
    }
    /** Reports one specifier of an import from `moduleSymbol`, if it brings a registry table. */
    const checkSpecifier = (
      specifier: TSESTree.ImportClause,
      moduleSymbol: ts.Symbol,
      isFromSchemaFile: boolean,
    ): void => {
      if (specifier.type === 'ImportNamespaceSpecifier') {
        const name = isFromSchemaFile
          ? checker
              .getExportsOfModule(moduleSymbol)
              .map(registryName)
              .find((found) => found !== undefined)
          : undefined
        if (name !== undefined) {
          context.report({ node: specifier, messageId: 'file', data: { name } })
        }
        return
      }
      const isTypeOnly =
        specifier.type === 'ImportSpecifier' && specifier.importKind === 'type'
      if (isTypeOnly || !(isFromSchemaFile || registryTablesFromAnyModule)) {
        return
      }
      const symbol = checker.getSymbolAtLocation(
        services.esTreeNodeToTSNodeMap.get(specifier.local),
      )
      const name = symbol === undefined ? undefined : registryName(symbol)
      if (name === undefined) return
      context.report({ node: specifier, messageId: 'imported', data: { name } })
    }
    return {
      ImportDeclaration(declaration) {
        if (declaration.importKind === 'type') return
        const moduleSymbol = checker.getSymbolAtLocation(
          services.esTreeNodeToTSNodeMap.get(declaration.source),
        )
        const fileName =
          moduleSymbol?.valueDeclaration?.getSourceFile().fileName
        if (moduleSymbol === undefined || fileName === undefined) return
        const isFromSchemaFile = isSchemaFile(fileName)
        for (const specifier of declaration.specifiers) {
          checkSpecifier(specifier, moduleSymbol, isFromSchemaFile)
        }
      },
    }
  },
})
