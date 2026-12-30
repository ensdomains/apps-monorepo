import type { TSESLint, TSESTree } from '@typescript-eslint/utils'
import {
  ARRAY_MUTATING_METHODS,
  COLLECTION_WRITES,
  childNodes,
  enclosingFunction,
  type FunctionNode,
  functionName,
  isFunction,
  wrapperCall,
} from './ast.ts'
import { createRule } from './create.ts'

/**
 * The name a component or hook is known by: its own, or that of the variable
 * receiving it, also through `memo(…)` and `forwardRef(…)`, nested or not.
 */
const ownerName = (node: TSESTree.Node): string | undefined => {
  if (isFunction(node) && node.type === 'FunctionDeclaration') {
    return node.id?.name
  }
  const parent = node.parent
  if (
    parent?.type === 'VariableDeclarator' &&
    parent.id.type === 'Identifier'
  ) {
    return parent.id.name
  }
  const call = wrapperCall(node)
  return call === undefined ? undefined : ownerName(call)
}

/** 'this component' or 'this hook' for a top-level component or hook. */
const ownerKind = (fn: FunctionNode): string | undefined => {
  if (enclosingFunction(fn) !== undefined) return undefined
  const name = ownerName(fn) ?? ''
  if (/^use[A-Z]/u.test(name)) return 'this hook'
  if (/^[A-Z]/u.test(name)) return 'this component'
  return undefined
}

/** Only declared helpers: an inline callback belongs where it is used. */
const isDeclaredHelper = (fn: FunctionNode): boolean =>
  (fn.type === 'FunctionDeclaration' ||
    fn.parent?.type === 'VariableDeclarator') &&
  !/^[A-Z]/u.test(functionName(fn) ?? '')

/** `let f = () => {}` reassigned later is a placeholder, not a helper. */
const isReassignedLet = (
  fn: FunctionNode,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const declarator = fn.parent
  if (
    declarator?.type !== 'VariableDeclarator' ||
    declarator.parent.type !== 'VariableDeclaration' ||
    declarator.parent.kind !== 'let'
  ) {
    return false
  }
  return sourceCode
    .getDeclaredVariables(declarator)
    .some((variable) =>
      variable.references.some((ref) => ref.isWrite() && !ref.init),
    )
}

/** True when the function reads anything declared outside module scope. */
const hasOuterReference = (
  fn: FunctionNode,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const scope = sourceCode.scopeManager?.acquire(fn)
  if (scope === null || scope === undefined) return true
  return scope.through.some((reference) => {
    const home = reference.resolved?.scope.type
    return home !== undefined && home !== 'module' && home !== 'global'
  })
}

type Scope = TSESLint.Scope.Scope

const scopesUnder = (scope: Scope): ReadonlyArray<Scope> => [
  scope,
  ...scope.childScopes.flatMap(scopesUnder),
]

const within = (inner: TSESTree.Node, outer: TSESTree.Node): boolean =>
  inner.range[0] >= outer.range[0] && inner.range[1] <= outer.range[1]

/** An array or object literal, also with `as const` or `satisfies`. */
const literalOf = (
  node: TSESTree.Expression,
): TSESTree.ArrayExpression | TSESTree.ObjectExpression | undefined => {
  if (node.type === 'ArrayExpression' || node.type === 'ObjectExpression') {
    return node
  }
  return node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression'
    ? literalOf(node.expression)
    : undefined
}

/**
 * True when every name the literal reads is declared inside it or at module
 * scope: it uses no prop, state, hook result or other local of its owner.
 */
const readsNothingLocal = (
  literal: TSESTree.Node,
  owner: FunctionNode,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const scope = sourceCode.scopeManager?.acquire(owner)
  if (scope === null || scope === undefined) return false
  return scopesUnder(scope)
    .flatMap((each) => each.references)
    .filter((reference) => within(reference.identifier, literal))
    .every((reference) => {
      const variable = reference.resolved
      if (variable === null) return true
      const home = variable.scope.type
      return (
        home === 'module' ||
        home === 'global' ||
        variable.defs.every((definition) => within(definition.name, literal))
      )
    })
}

/** Expressions that run something, or make something new, when evaluated. */
const BUILDING_EXPRESSIONS: ReadonlySet<string> = new Set([
  'CallExpression',
  'NewExpression',
  'TaggedTemplateExpression',
  'AwaitExpression',
  'YieldExpression',
  'ImportExpression',
])

/**
 * True when evaluating the node calls a function or constructs an object.
 * A function the literal holds is not run while it is built, so its body
 * does not count.
 */
const runsWhileBuilt = (
  node: TSESTree.Node,
  keys: TSESLint.SourceCode.VisitorKeys,
): boolean => {
  if (isFunction(node)) return false
  if (BUILDING_EXPRESSIONS.has(node.type)) return true
  return childNodes(node, keys).some((child) => runsWhileBuilt(child, keys))
}

/** True when a function lies between the node and the literal around it. */
const insideHeldFunction = (
  node: TSESTree.Node,
  literal: TSESTree.Node,
): boolean => {
  const parent = node.parent
  if (parent === undefined || parent === null || parent === literal) {
    return false
  }
  return isFunction(parent) || insideHeldFunction(parent, literal)
}

/** Globals whose value never changes. */
const FIXED_GLOBALS: ReadonlySet<string> = new Set([
  'undefined',
  'NaN',
  'Infinity',
])

type Variable = TSESLint.Scope.Variable

/**
 * True when the name may hold another value at another time: a global other
 * than `undefined`, `NaN` or `Infinity`, or a module-scope `let` or `var`, or
 * a name assigned after its declaration.
 */
const mayChange = (variable: Variable | null, name: string): boolean => {
  if (variable === null || variable.scope.type === 'global') {
    return !FIXED_GLOBALS.has(name)
  }
  return (
    variable.defs.some(
      (definition) =>
        definition.parent?.type === 'VariableDeclaration' &&
        definition.parent.kind !== 'const',
    ) ||
    variable.references.some(
      (reference) => reference.isWrite() && !reference.init,
    )
  )
}

/**
 * True when building the literal reads a value that may change between
 * renders: hoisting it would fix that value once, at module load.
 */
const readsChangingValue = (
  literal: TSESTree.Node,
  owner: FunctionNode,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const scope = sourceCode.scopeManager?.acquire(owner)
  if (scope === null || scope === undefined) return true
  return scopesUnder(scope)
    .flatMap((each) => each.references)
    .filter(
      (reference) =>
        reference.isValueReference &&
        within(reference.identifier, literal) &&
        !insideHeldFunction(reference.identifier, literal),
    )
    .some((reference) =>
      mayChange(reference.resolved, reference.identifier.name),
    )
}

const MUTATING_FUNCTIONS: ReadonlySet<string> = new Set([
  'Object.assign',
  'Object.defineProperty',
  'Object.defineProperties',
  'Object.setPrototypeOf',
  'Reflect.set',
  'Reflect.defineProperty',
  'Reflect.deleteProperty',
  'Reflect.setPrototypeOf',
])

const calleeName = (callee: TSESTree.Expression): string | undefined =>
  callee.type === 'MemberExpression' &&
  !callee.computed &&
  callee.object.type === 'Identifier' &&
  callee.property.type === 'Identifier'
    ? `${callee.object.name}.${callee.property.name}`
    : undefined

/** The outermost `name.a[b].c` that starts at this use of a name. */
const memberChainTop = (node: TSESTree.Node): TSESTree.Node => {
  const parent = node.parent
  return (parent?.type === 'MemberExpression' && parent.object === node) ||
    parent?.type === 'TSNonNullExpression' ||
    parent?.type === 'ChainExpression'
    ? memberChainTop(parent)
    : node
}

/** True when this use writes to the value or to anything inside it. */
const mutates = (
  use: TSESTree.Identifier | TSESTree.JSXIdentifier,
): boolean => {
  const top = memberChainTop(use)
  const parent = top.parent
  if (parent === undefined) return false
  if (top !== use) {
    if (
      (parent.type === 'AssignmentExpression' && parent.left === top) ||
      parent.type === 'UpdateExpression' ||
      (parent.type === 'UnaryExpression' && parent.operator === 'delete')
    ) {
      return true
    }
    const method =
      top.type === 'MemberExpression' &&
      !top.computed &&
      top.property.type === 'Identifier'
        ? top.property.name
        : undefined
    return (
      parent.type === 'CallExpression' &&
      parent.callee === top &&
      method !== undefined &&
      (ARRAY_MUTATING_METHODS.has(method) || COLLECTION_WRITES.has(method))
    )
  }
  return (
    parent.type === 'CallExpression' &&
    parent.arguments[0] === use &&
    MUTATING_FUNCTIONS.has(calleeName(parent.callee) ?? '')
  )
}

/** The literal's name is never used to write to it after its declaration. */
const neverMutated = (
  declarator: TSESTree.VariableDeclarator,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  sourceCode
    .getDeclaredVariables(declarator)
    .every((variable) =>
      variable.references.every(
        (reference) =>
          reference.init === true ||
          (reference.isReadOnly() && !mutates(reference.identifier)),
      ),
    )

/**
 * react.md "Hoist static values and pure functions out of the body" (Default),
 * STYLEGUIDE.md "Extract Static Values and Pure Functions": a helper declared
 * inside a component or hook that uses nothing from it (no props, state, hooks
 * or other locals) belongs at module scope. Unlike unicorn's
 * consistent-function-scoping, a helper that closes over the component's
 * locals stays, inline callbacks are left alone, and only components and
 * hooks are checked. A `const` holding an array or object literal that reads
 * nothing from its owner and is never written to after its declaration is a
 * constant or config object and belongs at module scope too; an accumulator
 * filled during the render stays.
 */
export const hoistPureHelpers = createRule({
  name: 'hoist-pure-helpers',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Move helpers that use nothing from their component to module scope',
    },
    messages: {
      hoist:
        'This function uses nothing from {{owner}}; move it to module scope so it is not rebuilt on every render.',
      hoistValue:
        'This value uses nothing from {{owner}} and is never changed; move it to module scope so it is not rebuilt on every render.',
    },
    schema: [],
  },
  create(context) {
    const check = (fn: FunctionNode): void => {
      const owner = enclosingFunction(fn)
      const kind = owner === undefined ? undefined : ownerKind(owner)
      if (
        kind === undefined ||
        !isDeclaredHelper(fn) ||
        isReassignedLet(fn, context.sourceCode) ||
        hasOuterReference(fn, context.sourceCode)
      ) {
        return
      }
      context.report({ node: fn, messageId: 'hoist', data: { owner: kind } })
    }
    const checkValue = (declarator: TSESTree.VariableDeclarator): void => {
      const owner = enclosingFunction(declarator)
      const kind = owner === undefined ? undefined : ownerKind(owner)
      const literal =
        declarator.init === null ? undefined : literalOf(declarator.init)
      if (
        owner === undefined ||
        kind === undefined ||
        literal === undefined ||
        declarator.id.type !== 'Identifier' ||
        declarator.parent.type !== 'VariableDeclaration' ||
        declarator.parent.kind !== 'const' ||
        !readsNothingLocal(
          declarator.init ?? literal,
          owner,
          context.sourceCode,
        ) ||
        runsWhileBuilt(
          declarator.init ?? literal,
          context.sourceCode.visitorKeys,
        ) ||
        readsChangingValue(
          declarator.init ?? literal,
          owner,
          context.sourceCode,
        ) ||
        !neverMutated(declarator, context.sourceCode)
      ) {
        return
      }
      context.report({
        node: declarator,
        messageId: 'hoistValue',
        data: { owner: kind },
      })
    }
    return {
      ArrowFunctionExpression: check,
      FunctionExpression: check,
      FunctionDeclaration: check,
      VariableDeclarator: checkValue,
    }
  },
})
