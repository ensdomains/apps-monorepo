import { dirname, join } from 'node:path'
import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from '@typescript-eslint/utils'
import ts from 'typescript'
import { createRule } from './create.ts'

const SHARED_SCHEMA = '@ens-apps/shared-schema'

type SharedUnion = { readonly name: string; readonly type: ts.Type }

type LiteralUnion = { readonly name: string; readonly key: string }

type SharedSchema = {
  readonly directory: string
  /** Read by the program of the file being checked. */
  readonly unions: ReadonlyArray<SharedUnion>
  /** Read by a separate program, as literal keys. */
  readonly literalUnions: ReadonlyArray<LiteralUnion>
}

const resolve = (
  specifier: string,
  fromFile: string,
  options: ts.CompilerOptions,
): string | undefined =>
  ts.resolveModuleName(specifier, fromFile, options, ts.sys).resolvedModule
    ?.resolvedFileName

const readJson = (path: string): unknown => {
  const text = ts.sys.readFile(path)
  return text === undefined
    ? undefined
    : ts.parseConfigFileTextToJson(path, text).config
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null

/** The folder of the package.json named `@ens-apps/shared-schema` above a file. */
const packageDirectory = (file: string): string | undefined => {
  const directory = dirname(file)
  if (directory === file) return undefined
  const manifest = readJson(join(directory, 'package.json'))
  return isRecord(manifest) && manifest.name === SHARED_SCHEMA
    ? directory
    : packageDirectory(directory)
}

/** The package's entry points as import specifiers, from its `exports` map. */
const entrySpecifiers = (directory: string): ReadonlyArray<string> => {
  const manifest = readJson(join(directory, 'package.json'))
  const exportsField = isRecord(manifest) ? manifest.exports : undefined
  return isRecord(exportsField)
    ? Object.keys(exportsField)
        .filter((key) => key === '.' || key.startsWith('./'))
        .map((key) => `${SHARED_SCHEMA}${key.slice(1)}`)
    : [SHARED_SCHEMA]
}

const isClosedUnion = (type: ts.Type): boolean =>
  type.isUnion() &&
  !type.types.every(
    (member) => (member.getFlags() & ts.TypeFlags.BooleanLiteral) !== 0,
  )

const targetOf = (checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol =>
  (symbol.flags & ts.SymbolFlags.Alias) === 0
    ? symbol
    : checker.getAliasedSymbol(symbol)

/** The type aliases a module exports, each once, under the name it is exported by. */
const exportedTypeAliases = (
  checker: ts.TypeChecker,
  sourceFiles: ReadonlyArray<ts.SourceFile>,
): ReadonlyArray<SharedUnion> => {
  const symbols = sourceFiles.flatMap((sourceFile) => {
    const moduleSymbol = checker.getSymbolAtLocation(sourceFile)
    return moduleSymbol === undefined
      ? []
      : checker.getExportsOfModule(moduleSymbol)
  })
  const byTarget = new Map(
    symbols.map((symbol) => [targetOf(checker, symbol), symbol.getName()]),
  )
  return [...byTarget]
    .filter(([target]) => (target.flags & ts.SymbolFlags.TypeAlias) !== 0)
    .map(([target, name]) => ({
      name,
      type: checker.getDeclaredTypeOfSymbol(target),
    }))
    .filter((union) => isClosedUnion(union.type))
}

const LITERAL_FLAGS =
  ts.TypeFlags.Literal | ts.TypeFlags.Null | ts.TypeFlags.Undefined

/**
 * A union of literals written out in a fixed order, such as `"a" | "b"`, which
 * compares unions read by two different type checkers.
 */
const literalKey = (
  checker: ts.TypeChecker,
  type: ts.Type,
): string | undefined =>
  type.isUnion() &&
  type.types.every((member) => (member.getFlags() & LITERAL_FLAGS) !== 0)
    ? type.types
        .map((member) => checker.typeToString(member))
        .toSorted()
        .join(' | ')
    : undefined

/**
 * The package as one file's program sees it. Entry points the program holds
 * are read with its own checker; the others, which nothing in the program
 * imports, are read by a separate program over those files alone, and only
 * their unions of literals are kept.
 */
const sharedSchema = (
  program: ts.Program,
  fromFile: string,
): SharedSchema | undefined => {
  const options = program.getCompilerOptions()
  const entry = resolve(SHARED_SCHEMA, fromFile, options)
  const directory = entry === undefined ? undefined : packageDirectory(entry)
  if (directory === undefined) return undefined
  const entryFiles = entrySpecifiers(directory).flatMap(
    (specifier) => resolve(specifier, fromFile, options) ?? [],
  )
  const inProgram = entryFiles.flatMap(
    (fileName) => program.getSourceFile(fileName) ?? [],
  )
  const elsewhere = entryFiles.filter(
    (fileName) => program.getSourceFile(fileName) === undefined,
  )
  const separate =
    elsewhere.length === 0
      ? undefined
      : ts.createProgram({ rootNames: elsewhere, options })
  const separateChecker = separate?.getTypeChecker()
  const literalUnions =
    separate === undefined || separateChecker === undefined
      ? []
      : exportedTypeAliases(
          separateChecker,
          elsewhere.flatMap(
            (fileName) => separate.getSourceFile(fileName) ?? [],
          ),
        ).flatMap(({ name, type }) => {
          const key = literalKey(separateChecker, type)
          return key === undefined ? [] : [{ name, key }]
        })
  return {
    directory,
    unions: exportedTypeAliases(program.getTypeChecker(), inProgram),
    literalUnions,
  }
}

/**
 * True when a type node names a type the package declares, directly, through
 * an import, or through local aliases of one (`type Channel = ChannelType`).
 */
const namesSharedType = (
  checker: ts.TypeChecker,
  node: ts.TypeNode,
  directory: string,
): boolean => {
  if (!ts.isTypeReferenceNode(node)) return false
  const symbol = checker.getSymbolAtLocation(node.typeName)
  const declarations =
    symbol === undefined
      ? []
      : (targetOf(checker, symbol).getDeclarations() ?? [])
  return declarations.some(
    (declaration) =>
      declaration.getSourceFile().fileName.startsWith(`${directory}/`) ||
      (ts.isTypeAliasDeclaration(declaration) &&
        namesSharedType(checker, declaration.type, directory)),
  )
}

const isTypeCall = (
  callee: TSESTree.Expression,
): callee is TSESTree.MemberExpression =>
  callee.type === AST_NODE_TYPES.MemberExpression &&
  callee.property.type === AST_NODE_TYPES.Identifier &&
  callee.property.name === '$type'

/**
 * drizzle.md "Type enum-like and JSON columns with `.$type<>()` against
 * shared-schema unions" (Must): a domain type that already exists in
 * `@ens-apps/shared-schema` is imported, not re-spelled. Reports a
 * `.$type<>()` argument, an inline union or a local type, equal to a union
 * the package exports from an entry point.
 */
export const sharedSchemaTypes = createRule({
  name: 'shared-schema-types',
  meta: {
    type: 'problem',
    docs: {
      description:
        'A column type that exists in @ens-apps/shared-schema is imported, not re-spelled',
    },
    messages: {
      respelled:
        'This spells out {{name}}, which @ens-apps/shared-schema exports. Import {{name}} and pass it to $type instead.',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const program = services.program
    const checker = program.getTypeChecker()
    // Read once per file, at its first `$type` call with a union argument.
    let schemaOfFile: SharedSchema | undefined | null = null
    const schemaFor = (fileName: string): SharedSchema | undefined => {
      if (schemaOfFile === null) schemaOfFile = sharedSchema(program, fileName)
      return schemaOfFile
    }
    const sameAs = (
      schema: SharedSchema,
      type: ts.Type,
    ): string | undefined => {
      const key = literalKey(checker, type)
      return (
        schema.unions.find(
          (union) =>
            checker.isTypeAssignableTo(type, union.type) &&
            checker.isTypeAssignableTo(union.type, type),
        )?.name ??
        schema.literalUnions.find(
          (union) => key !== undefined && union.key === key,
        )?.name
      )
    }
    return {
      CallExpression(call) {
        const argument = call.typeArguments?.params[0]
        if (!isTypeCall(call.callee) || argument === undefined) return
        const typeNode = services.esTreeNodeToTSNodeMap.get(argument)
        if (!ts.isTypeNode(typeNode)) return
        const type = checker.getTypeFromTypeNode(typeNode)
        if (!isClosedUnion(type)) return
        const schema = schemaFor(typeNode.getSourceFile().fileName)
        if (
          schema === undefined ||
          namesSharedType(checker, typeNode, schema.directory)
        ) {
          return
        }
        const name = sameAs(schema, type)
        if (name === undefined) return
        context.report({
          node: argument,
          messageId: 'respelled',
          data: { name },
        })
      },
    }
  },
})
