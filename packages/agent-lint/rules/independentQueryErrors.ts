import {
  AST_NODE_TYPES,
  ESLintUtils,
  type ParserServicesWithTypeInformation,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match } from 'ts-pattern'
import ts from 'typescript'
import { withoutWrappers } from './ast.ts'
import { isQueryCoreDeclaration } from './clientQueryOptions.ts'
import { createRule } from './create.ts'

const ERROR_STATES: ReadonlySet<string> = new Set(['isError', 'error'])

/** query-core's query results; its mutation results are named MutationObserver…. */
const QUERY_RESULT = /^(?:Infinite)?QueryObserver[A-Za-z]*Result$/u

/** One operand of an `||` that is a query's error state, and the query it belongs to. */
type ErrorState = {
  /** The query: its variable where it has one, else the expression that made it. */
  readonly query: unknown
  /** True when the state was copied into a name of its own. */
  readonly isCopied: boolean
}

type Context = {
  readonly services: ParserServicesWithTypeInformation
  readonly checker: ts.TypeChecker
  readonly sourceCode: Readonly<TSESLint.SourceCode>
}

/** The interface, type alias or class that declares `node`. */
export const namedOwner = (node: ts.Node | undefined): string | undefined => {
  if (node === undefined) return undefined
  if (
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isClassDeclaration(node)
  ) {
    return node.name?.text
  }
  return namedOwner(node.parent)
}

/** True when every declaration of the value's `isError` is one of query-core's query results. */
const isQueryResult = (node: TSESTree.Node, context: Context): boolean => {
  const type = context.checker.getNonNullableType(
    context.checker.getTypeAtLocation(
      context.services.esTreeNodeToTSNodeMap.get(node),
    ),
  )
  const declarations =
    context.checker.getPropertyOfType(type, 'isError')?.getDeclarations() ?? []
  return (
    declarations.length > 0 &&
    declarations.every(
      (declaration) =>
        isQueryCoreDeclaration(declaration) &&
        QUERY_RESULT.test(namedOwner(declaration) ?? ''),
    )
  )
}

const variableOf = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESLint.Scope.Variable | null | undefined =>
  sourceCode
    .getScope(identifier)
    .references.find((reference) => reference.identifier === identifier)
    ?.resolved

/** The query an expression stands for: the variable it reads, else the expression. */
const queryIdentity = (node: TSESTree.Node, context: Context): unknown =>
  match(withoutWrappers(node))
    .with(
      { type: AST_NODE_TYPES.Identifier },
      (identifier) =>
        variableOf(identifier, context.sourceCode) ?? identifier.name,
    )
    .otherwise((query) => query)

/** `query.isError` or `query?.error` on a query result: the query read. */
const readQuery = (
  node: TSESTree.Node,
  context: Context,
): TSESTree.Node | undefined => {
  const read = withoutWrappers(node)
  return read.type === AST_NODE_TYPES.MemberExpression &&
    !read.computed &&
    read.property.type === AST_NODE_TYPES.Identifier &&
    ERROR_STATES.has(read.property.name) &&
    isQueryResult(read.object, context)
    ? read.object
    : undefined
}

/** `const { isError: namesFailed } = useNames()`: the property that binds `name`. */
const isBoundFromErrorState = (
  pattern: TSESTree.ObjectPattern,
  name: TSESTree.Identifier,
): boolean =>
  pattern.properties.some((property) => {
    if (
      property.type !== AST_NODE_TYPES.Property ||
      property.computed ||
      property.key.type !== AST_NODE_TYPES.Identifier ||
      !ERROR_STATES.has(property.key.name)
    ) {
      return false
    }
    const value = match(property.value)
      .with(
        { type: AST_NODE_TYPES.AssignmentPattern },
        (withDefault) => withDefault.left,
      )
      .otherwise((bound) => bound)
    return value === name
  })

/** A `const` copy of a query's error state, by destructuring or by reading it. */
const copiedErrorState = (
  identifier: TSESTree.Identifier,
  context: Context,
): ErrorState | undefined => {
  const definitions = variableOf(identifier, context.sourceCode)?.defs ?? []
  const definition = definitions[0]
  if (
    definitions.length !== 1 ||
    definition?.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    definition.parent?.type !== AST_NODE_TYPES.VariableDeclaration ||
    definition.parent.kind !== 'const'
  ) {
    return undefined
  }
  const { id, init } = definition.node
  if (init === null || definition.name.type !== AST_NODE_TYPES.Identifier) {
    return undefined
  }
  if (id.type === AST_NODE_TYPES.ObjectPattern) {
    return isBoundFromErrorState(id, definition.name) &&
      isQueryResult(init, context)
      ? { query: queryIdentity(init, context), isCopied: true }
      : undefined
  }
  const query = readQuery(init, context)
  return query === undefined
    ? undefined
    : { query: queryIdentity(query, context), isCopied: true }
}

const errorState = (
  operand: TSESTree.Node,
  context: Context,
): ErrorState | undefined => {
  const value = withoutWrappers(operand)
  if (value.type === AST_NODE_TYPES.Identifier) {
    return copiedErrorState(value, context)
  }
  const query = readQuery(value, context)
  return query === undefined
    ? undefined
    : { query: queryIdentity(query, context), isCopied: false }
}

const isOr = (
  node: TSESTree.Node | undefined,
): node is TSESTree.LogicalExpression =>
  node?.type === AST_NODE_TYPES.LogicalExpression && node.operator === '||'

/** The operands of `a || b || c`, however it is grouped. */
const operands = (node: TSESTree.Node): ReadonlyArray<TSESTree.Node> =>
  isOr(node) ? [...operands(node.left), ...operands(node.right)] : [node]

/**
 * tanstack-query.md "Handle each query's loading and error states
 * independently" (Default): no `||` joins the error states of two queries.
 * This rule reads types, so it finds the states a component copied into names
 * of its own (`const { isError: namesFailed } = useNames()`), which
 * plugin/no-or-grouped-query-states cannot tell from a form's errors. An `||`
 * of two plain `.isError` reads is that plugin's, so it reports here only when
 * a copied name takes part. A mutation's result is not a query's.
 */
export const independentQueryErrors = createRule({
  name: 'independent-query-errors',
  meta: {
    type: 'problem',
    docs: {
      description: 'Do not join the error states of two queries with ||',
    },
    messages: {
      grouped:
        "Render each query's error on its own; do not combine query errors with ||.",
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const typed: Context = {
      services,
      checker: services.program.getTypeChecker(),
      sourceCode: context.sourceCode,
    }
    return {
      LogicalExpression(node) {
        if (!isOr(node) || isOr(node.parent)) return
        const states = operands(node).flatMap((operand) => {
          const state = errorState(operand, typed)
          return state === undefined ? [] : [state]
        })
        const queries = new Set(states.map((state) => state.query))
        if (queries.size > 1 && states.some((state) => state.isCopied)) {
          context.report({ node, messageId: 'grouped' })
        }
      },
    }
  },
})
