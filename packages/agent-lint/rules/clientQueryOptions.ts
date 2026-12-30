import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import ts from 'typescript'
import { withoutWrappers } from './ast.ts'
import { createRule } from './create.ts'

const QUERY_CORE = '@tanstack/query-core'

/**
 * The query-client methods that take a whole query's options, which
 * TanStack's prefer-query-options checks too.
 */
const OPTIONS_METHODS: ReadonlySet<string> = new Set([
  'fetchQuery',
  'prefetchQuery',
  'ensureQueryData',
  'fetchInfiniteQuery',
  'prefetchInfiniteQuery',
  'ensureInfiniteQueryData',
])

/**
 * The methods TanStack Query names in place of those above, which it marks
 * deprecated. Its prefer-query-options does not check them, so they are
 * checked here on every query client, one this file makes included.
 */
const QUERY_METHODS: ReadonlySet<string> = new Set(['query', 'infiniteQuery'])

const isQueryCoreModule = (node: ts.Node | undefined): boolean =>
  node !== undefined &&
  ((ts.isModuleDeclaration(node) &&
    ts.isStringLiteral(node.name) &&
    node.name.text === QUERY_CORE) ||
    isQueryCoreModule(node.parent))

/**
 * A declaration TanStack Query makes itself: in the query-core package, which
 * every TanStack Query adapter re-exports, or in a module declared for it.
 */
export const isQueryCoreDeclaration = (declaration: ts.Node): boolean =>
  declaration.getSourceFile().fileName.includes(`/${QUERY_CORE}/`) ||
  isQueryCoreModule(declaration.parent)

/** TanStack's `QueryClient` class, or a class built on it. */
const isQueryClientClass = (
  type: ts.Type,
  checker: ts.TypeChecker,
): boolean => {
  const symbol = type.getSymbol()
  const isOwnClass =
    symbol?.getName() === 'QueryClient' &&
    (symbol.getDeclarations() ?? []).some(isQueryCoreDeclaration)
  return (
    isOwnClass ||
    (type.isClassOrInterface() &&
      (checker.getBaseTypes(type) ?? []).some((base) =>
        isQueryClientClass(base, checker),
      ))
  )
}

const isQueryClient = (type: ts.Type, checker: ts.TypeChecker): boolean => {
  const defined = checker.getNonNullableType(type)
  return defined.isUnion()
    ? defined.types.every((member) => isQueryClientClass(member, checker))
    : isQueryClientClass(defined, checker)
}

const definitionOf = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Node | undefined =>
  sourceCode
    .getScope(identifier)
    .references.find((reference) => reference.identifier === identifier)
    ?.resolved?.defs[0]?.node

/** The name an identifier was imported under from a TanStack Query package. */
const tanstackImportName = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | undefined => {
  const definition = definitionOf(identifier, sourceCode)
  if (definition?.type !== AST_NODE_TYPES.ImportSpecifier) return undefined
  const declaration = definition.parent
  if (declaration.type !== AST_NODE_TYPES.ImportDeclaration) return undefined
  const source = declaration.source.value
  const isTanstackQuery =
    declaration.importKind === 'value' &&
    source.startsWith('@tanstack/') &&
    source.endsWith('-query')
  return isTanstackQuery &&
    definition.imported.type === AST_NODE_TYPES.Identifier
    ? definition.imported.name
    : undefined
}

/**
 * True for a client this file makes with `useQueryClient()` or
 * `new QueryClient()`, through `const` bindings: TanStack's own
 * prefer-query-options already checks calls on such a client.
 */
const isMadeInThisFile = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  seen: ReadonlySet<TSESTree.Node> = new Set(),
): boolean => {
  const source = withoutWrappers(node)
  if (seen.has(source)) return false
  if (
    source.type === AST_NODE_TYPES.CallExpression &&
    source.callee.type === AST_NODE_TYPES.Identifier
  ) {
    return tanstackImportName(source.callee, sourceCode) === 'useQueryClient'
  }
  if (
    source.type === AST_NODE_TYPES.NewExpression &&
    source.callee.type === AST_NODE_TYPES.Identifier
  ) {
    return tanstackImportName(source.callee, sourceCode) === 'QueryClient'
  }
  if (source.type !== AST_NODE_TYPES.Identifier) return false
  const definition = definitionOf(source, sourceCode)
  return (
    definition?.type === AST_NODE_TYPES.VariableDeclarator &&
    definition.init !== null &&
    isMadeInThisFile(definition.init, sourceCode, new Set([...seen, source]))
  )
}

const hasOwnQueryProperty = (options: TSESTree.ObjectExpression): boolean =>
  options.properties.some(
    (property) =>
      property.type === AST_NODE_TYPES.Property &&
      !property.computed &&
      property.key.type === AST_NODE_TYPES.Identifier &&
      (property.key.name === 'queryKey' || property.key.name === 'queryFn'),
  )

/**
 * tanstack-query.md "Define data as query-options factories, not custom hook
 * wrappers" (Default): a query client that this file does not make itself,
 * such as one passed in or a loader's `context.queryClient`, takes no inline
 * object with its own `queryKey` or `queryFn` in a fetch, prefetch or ensure
 * call. A client made here with `useQueryClient()` or `new QueryClient()` is
 * left to TanStack's prefer-query-options there, so no call reports twice.
 * `query` and `infiniteQuery`, which that rule does not check, are checked on
 * every query client.
 */
export const clientQueryOptions = createRule({
  name: 'client-query-options',
  meta: {
    type: 'problem',
    docs: {
      description:
        "Pass a query client a resource's options factory, not an inline queryKey or queryFn",
    },
    messages: {
      inlineOptions:
        "Pass the resource's query-options factory here, spreading it to add per-call settings; do not write queryKey or queryFn inline.",
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    return {
      CallExpression(call) {
        const callee = call.callee
        const options = call.arguments[0]
        if (
          callee.type !== AST_NODE_TYPES.MemberExpression ||
          callee.computed ||
          callee.property.type !== AST_NODE_TYPES.Identifier ||
          options?.type !== AST_NODE_TYPES.ObjectExpression ||
          !hasOwnQueryProperty(options)
        ) {
          return
        }
        const isChecked =
          QUERY_METHODS.has(callee.property.name) ||
          (OPTIONS_METHODS.has(callee.property.name) &&
            !isMadeInThisFile(callee.object, context.sourceCode))
        if (!isChecked) return
        const receiver = checker.getTypeAtLocation(
          services.esTreeNodeToTSNodeMap.get(callee.object),
        )
        if (isQueryClient(receiver, checker)) {
          context.report({ node: options, messageId: 'inlineOptions' })
        }
      },
    }
  },
})
