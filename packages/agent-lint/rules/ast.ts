import {
  AST_NODE_TYPES,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match } from 'ts-pattern'

export type FunctionNode =
  | TSESTree.ArrowFunctionExpression
  | TSESTree.FunctionExpression
  | TSESTree.FunctionDeclaration

export const isFunction = (node: TSESTree.Node): node is FunctionNode =>
  node.type === 'ArrowFunctionExpression' ||
  node.type === 'FunctionExpression' ||
  node.type === 'FunctionDeclaration'

/** The root Program's parent is null. */
export const isAbsent = (
  node: TSESTree.Node | null | undefined,
): node is null | undefined => node === null || node === undefined

/** The nearest function around `node`, not `node` itself. */
export const enclosingFunction = (
  node: TSESTree.Node,
): FunctionNode | undefined => {
  const parent = node.parent
  if (isAbsent(parent)) return undefined
  return isFunction(parent) ? parent : enclosingFunction(parent)
}

/** The function whose returned value `node` is: an arrow's expression body, or the argument of a `return`. */
export const returningFunction = (
  node: TSESTree.Node,
): FunctionNode | undefined => {
  const parent = node.parent
  if (parent?.type === 'ArrowFunctionExpression' && parent.body === node) {
    return parent
  }
  return match(parent)
    .with({ type: AST_NODE_TYPES.ReturnStatement }, (returnStatement) =>
      enclosingFunction(returnStatement),
    )
    .otherwise(() => undefined)
}

/** The declaration that names `functionNode`, when it has a name in this file. */
export const namingNode = (
  functionNode: FunctionNode,
): TSESTree.FunctionDeclaration | TSESTree.VariableDeclarator | undefined => {
  if (functionNode.type === 'FunctionDeclaration') return functionNode
  const parent = functionNode.parent
  return parent?.type === 'VariableDeclarator' && parent.init === functionNode
    ? parent
    : undefined
}

/** The name a function is known by: its own declaration's, or the variable it initialises. */
export const functionName = (functionNode: FunctionNode): string | undefined =>
  match(namingNode(functionNode)?.id)
    .with({ type: AST_NODE_TYPES.Identifier }, (identifier) => identifier.name)
    .otherwise(() => undefined)

/** The name a call is made by: `save` in `save()` and in `store.save()`, none in `store[key]()`. */
export const calleeName = (callee: TSESTree.Node): string | undefined => {
  if (callee.type === 'Identifier') return callee.name
  return callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property.type === 'Identifier'
    ? callee.property.name
    : undefined
}

const COMPONENT_WRAPPERS: ReadonlySet<string> = new Set(['memo', 'forwardRef'])

/** The `memo(…)` or `forwardRef(…)` call that takes `node` as its first argument, bare or on any object (`React.memo`, `R.forwardRef`). */
export const wrapperCall = (
  node: TSESTree.Node,
): TSESTree.CallExpression | undefined =>
  match(node.parent)
    .with({ type: AST_NODE_TYPES.CallExpression }, (call) =>
      call.arguments[0] === node &&
      COMPONENT_WRAPPERS.has(calleeName(call.callee) ?? '')
        ? call
        : undefined,
    )
    .otherwise(() => undefined)

/** The outermost `memo(…)` or `forwardRef(…)` around `node`, through nested ones; `node` itself when none. */
export const outermostWrapper = (node: TSESTree.Node): TSESTree.Node => {
  const call = wrapperCall(node)
  return call === undefined ? node : outermostWrapper(call)
}

/** The expression inside `x!`, `x as T`, `<T>x`, `x satisfies T` and `x?.y`. */
export const withoutWrappers = (node: TSESTree.Node): TSESTree.Node =>
  node.type === 'TSNonNullExpression' ||
  node.type === 'TSAsExpression' ||
  node.type === 'TSTypeAssertion' ||
  node.type === 'TSSatisfiesExpression' ||
  node.type === 'ChainExpression'
    ? withoutWrappers(node.expression)
    : node

const isNode = (value: unknown): value is TSESTree.Node =>
  typeof value === 'object' &&
  value !== null &&
  'type' in value &&
  typeof value.type === 'string'

/** The nodes directly under `node`, following the parser's visitor keys. */
export const childNodes = (
  node: TSESTree.Node,
  keys: TSESLint.SourceCode.VisitorKeys,
): ReadonlyArray<TSESTree.Node> =>
  (keys[node.type] ?? []).flatMap((key) => {
    const value: unknown = Reflect.get(node, key)
    const items: ReadonlyArray<unknown> = Array.isArray(value) ? value : [value]
    return items.filter(isNode)
  })

/** `node` and every node under it, without entering a node `isBoundary` accepts. */
export const descendants = (
  node: TSESTree.Node,
  keys: TSESLint.SourceCode.VisitorKeys,
  isBoundary: (child: TSESTree.Node) => boolean = () => false,
): ReadonlyArray<TSESTree.Node> => [
  node,
  ...childNodes(node, keys)
    .filter((child) => !isBoundary(child))
    .flatMap((child) => descendants(child, keys, isBoundary)),
]

/** Array methods that change the array in place. */
export const ARRAY_MUTATING_METHODS: ReadonlySet<string> = new Set([
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'sort',
  'reverse',
  'fill',
  'copyWithin',
])

/** The methods that change a Map, Set, WeakMap or WeakSet in place. */
export const COLLECTION_WRITES: ReadonlySet<string> = new Set([
  'set',
  'add',
  'delete',
  'clear',
])
