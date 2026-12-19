import {
  AST_NODE_TYPES,
  ASTUtils,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match } from 'ts-pattern'
import {
  enclosingFunction,
  type FunctionNode,
  functionName,
  isFunction,
} from './ast.ts'
import { createRule } from './create.ts'

const QUERY_HOOKS: ReadonlySet<string> = new Set([
  'useQuery',
  'useSuspenseQuery',
  'useInfiniteQuery',
  'useSuspenseInfiniteQuery',
  'useQueries',
  'useSuspenseQueries',
])

/** The statement that declares the function, with its `export` if it has one. */
const declaringStatement = (functionNode: FunctionNode): TSESTree.Node => {
  const declaration = match(functionNode.parent)
    .with(
      { type: AST_NODE_TYPES.VariableDeclarator },
      (declarator) => declarator.parent,
    )
    .otherwise(() => functionNode)
  return declaration.parent?.type === 'ExportNamedDeclaration' ||
    declaration.parent?.type === 'ExportDefaultDeclaration'
    ? declaration.parent
    : declaration
}

/** True when the call is one of TanStack Query's hooks, imported by name. */
const isQueryHookCall = (
  node: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): node is TSESTree.CallExpression => {
  if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier') {
    return false
  }
  const variable = ASTUtils.findVariable(
    sourceCode.getScope(node),
    node.callee.name,
  )
  const definition = variable?.defs[0]
  return (
    definition?.type === 'ImportBinding' &&
    definition.node.type === 'ImportSpecifier' &&
    definition.node.imported.type === 'Identifier' &&
    QUERY_HOOKS.has(definition.node.imported.name) &&
    definition.parent.type === 'ImportDeclaration' &&
    definition.parent.source.value === '@tanstack/react-query'
  )
}

/** The query hook call a `const` in the hook is bound to and never written again. */
const boundQueryHookCall = (
  identifier: TSESTree.Identifier,
  hook: FunctionNode,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.CallExpression | undefined => {
  const variable = ASTUtils.findVariable(
    sourceCode.getScope(identifier),
    identifier.name,
  )
  const definition = variable?.defs[0]
  if (
    definition?.type !== 'Variable' ||
    definition.parent.kind !== 'const' ||
    definition.node.id.type !== 'Identifier' ||
    definition.node.init === null ||
    enclosingFunction(definition.node) !== hook
  ) {
    return undefined
  }
  const init = definition.node.init
  return isQueryHookCall(init, sourceCode) ? init : undefined
}

/** The query hook call whose result the hook returns as it is, if any. */
const returnedQueryHookCall = (
  value: TSESTree.Node,
  hook: FunctionNode,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.CallExpression | undefined => {
  if (isQueryHookCall(value, sourceCode)) return value
  return match(value)
    .with({ type: AST_NODE_TYPES.Identifier }, (identifier) =>
      boundQueryHookCall(identifier, hook, sourceCode),
    )
    .otherwise(() => undefined)
}

/**
 * True when the node lies in the hook's own code: no function nested in the
 * hook and no object literal (such as the query options) stands between.
 */
const belongsToHook = (
  node: TSESTree.Node | null | undefined,
  hook: FunctionNode,
): boolean => {
  if (node === null || node === undefined) return false
  if (node === hook) return true
  if (isFunction(node) || node.type === 'ObjectExpression') return false
  return belongsToHook(node.parent, hook)
}

/**
 * A reason in place: a comment on the hook's declaration, or one in the hook's
 * own code, not inside a nested function or the options object it passes on.
 */
const hasComment = (
  hook: FunctionNode,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  sourceCode.getCommentsBefore(declaringStatement(hook)).length > 0 ||
  sourceCode
    .getCommentsInside(hook)
    .some((comment) =>
      belongsToHook(sourceCode.getNodeByRangeIndex(comment.range[0]), hook),
    )

/**
 * tanstack-query.md "Define data as query-options factories, not custom hook
 * wrappers" (Default): a `use…` function that calls a TanStack Query hook and
 * returns its result as it is wraps the hook. Callers use the options factory
 * with the hook directly; a wrapper a genuine cross-cutting concern forces
 * carries a comment that says so.
 */
export const noWrapperQueryHook = createRule({
  name: 'no-wrapper-query-hook',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'No use… hook that returns a TanStack Query hook’s result unless a comment gives the reason',
    },
    messages: {
      wrapper:
        'This hook only wraps {{queryHook}}. Export the query-options factory and call {{queryHook}}(getThingQueryOptions(…)) where the data is used; if a cross-cutting concern forces the wrapper, say why in a comment on the hook.',
    },
    schema: [],
  },
  create(context) {
    const sourceCode = context.sourceCode
    const reportWrapperReturn = (
      value: TSESTree.Node,
      hook: FunctionNode,
    ): void => {
      if (!/^use[A-Z]/u.test(functionName(hook) ?? '')) return
      const call = returnedQueryHookCall(value, hook, sourceCode)
      if (
        call === undefined ||
        call.callee.type !== 'Identifier' ||
        hasComment(hook, sourceCode)
      ) {
        return
      }
      context.report({
        node: value,
        messageId: 'wrapper',
        data: { queryHook: call.callee.name },
      })
    }
    return {
      ReturnStatement(statement) {
        const hook = enclosingFunction(statement)
        if (statement.argument !== null && hook !== undefined) {
          reportWrapperReturn(statement.argument, hook)
        }
      },
      ArrowFunctionExpression(arrow) {
        if (arrow.body.type !== 'BlockStatement')
          reportWrapperReturn(arrow.body, arrow)
      },
    }
  },
})
