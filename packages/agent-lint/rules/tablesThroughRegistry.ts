import { basename } from 'node:path'
import { ESLintUtils, type TSESTree } from '@typescript-eslint/utils'
import ts from 'typescript'
import { createRule } from './create.ts'

/** The API worker's database folder, whose files may import tables directly. */
const DATABASE_FOLDER = '/src/core/database/'

/** Its schema folder: one file per group of tables, and an index. */
const SCHEMA_FOLDER = `${DATABASE_FOLDER}schema/`

const PG_CORE = 'drizzle-orm/pg-core'

/** A file of the schema folder other than an index, which holds tables itself. */
const isSchemaFile = (fileName: string): boolean =>
  fileName.includes(SCHEMA_FOLDER) &&
  !/^index\.[cm]?tsx?$/u.test(basename(fileName))

const targetOf = (checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol =>
  (symbol.flags & ts.SymbolFlags.Alias) === 0
    ? symbol
    : checker.getAliasedSymbol(symbol)

/**
 * The instance type of drizzle-orm's `PgTable` class, `PgTable<any>`, which
 * every Drizzle table and `AnyPgTable` are assignable to, and which neither a
 * `relations()` value nor a `pgEnum` is. Undefined when the program holds no
 * drizzle-orm.
 */
const pgTableType = (
  program: ts.Program,
  fromFile: string,
): ts.Type | undefined => {
  const checker = program.getTypeChecker()
  const fileName = ts.resolveModuleName(
    PG_CORE,
    fromFile,
    program.getCompilerOptions(),
    ts.sys,
  ).resolvedModule?.resolvedFileName
  const sourceFile =
    fileName === undefined ? undefined : program.getSourceFile(fileName)
  const moduleSymbol =
    sourceFile === undefined
      ? undefined
      : checker.getSymbolAtLocation(sourceFile)
  const pgTable =
    moduleSymbol === undefined
      ? undefined
      : checker
          .getExportsOfModule(moduleSymbol)
          .find((symbol) => symbol.getName() === 'PgTable')
  if (pgTable === undefined) return undefined
  const constructorType = checker.getTypeOfSymbol(targetOf(checker, pgTable))
  const prototype = constructorType.getProperty('prototype')
  return prototype === undefined
    ? undefined
    : checker.getTypeOfSymbol(prototype)
}

/** True when a module exports a value that is a Drizzle table. */
const exportsTable = (
  checker: ts.TypeChecker,
  moduleSymbol: ts.Symbol,
  isTable: (type: ts.Type) => boolean,
): boolean =>
  checker.getExportsOfModule(moduleSymbol).some((symbol) => {
    const target = targetOf(checker, symbol)
    return (
      (target.flags & ts.SymbolFlags.Value) !== 0 &&
      isTable(checker.getTypeOfSymbol(target))
    )
  })

type Options = [{ readonly anyModule?: boolean }]

/**
 * drizzle.md "Reference tables through the typed `TABLE` registry or the
 * `schema` namespace" (Guideline): outside the database folder, code reaches
 * a table as `TABLE.name` or `schema.name` from the connection module, not by
 * importing the table from its file. Reports a value import of a Drizzle
 * table, named or default, from one file of the schema folder, and a
 * namespace import of such a file. With `anyModule`, a table imported by name
 * from any other module, the schema's index among them, is reported too.
 */
export const tablesThroughRegistry = createRule<Options, 'imported' | 'file'>({
  name: 'tables-through-registry',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Code outside the database folder reaches a table only as `TABLE.name` or `schema.name` from the connection module, never by importing the table.',
    },
    messages: {
      imported:
        'Reach this table as `TABLE.{{name}}` (or `schema.{{name}}`) from `#core/database/index.js`, not by importing it.',
      file: 'Reach the tables of this file as `TABLE.<name>` (or `schema.<name>`) from `#core/database/index.js`, not by importing the file.',
    },
    schema: [
      {
        type: 'object',
        properties: { anyModule: { type: 'boolean' } },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ anyModule: false }],
  },
  create(context, [{ anyModule = false }]) {
    if (context.physicalFilename.includes(DATABASE_FOLDER)) return {}
    const services = ESLintUtils.getParserServices(context)
    const program = services.program
    const checker = program.getTypeChecker()
    // Read once per file, at its first import that could bring a table.
    let tableType: ts.Type | undefined | null = null
    const isTable = (type: ts.Type): boolean => {
      if (tableType === null) {
        tableType = pgTableType(program, context.physicalFilename)
      }
      return (
        tableType !== undefined &&
        (type.getFlags() & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) === 0 &&
        checker.isTypeAssignableTo(type, tableType)
      )
    }
    /** Reports one specifier of an import from `moduleSymbol`, if it brings a table. */
    const checkSpecifier = (
      specifier: TSESTree.ImportClause,
      moduleSymbol: ts.Symbol,
      isFromSchemaFile: boolean,
    ): void => {
      if (specifier.type === 'ImportNamespaceSpecifier') {
        if (isFromSchemaFile && exportsTable(checker, moduleSymbol, isTable)) {
          context.report({ node: specifier, messageId: 'file' })
        }
        return
      }
      const isTypeOnly =
        specifier.type === 'ImportSpecifier' && specifier.importKind === 'type'
      if (isTypeOnly || !(isFromSchemaFile || anyModule)) return
      if (!isTable(services.getTypeAtLocation(specifier.local))) return
      const name =
        specifier.type === 'ImportSpecifier' &&
        specifier.imported.type === 'Identifier'
          ? specifier.imported.name
          : specifier.local.name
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
