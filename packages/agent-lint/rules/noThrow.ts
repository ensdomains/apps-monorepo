import {
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import ts from 'typescript'
import { type FunctionNode, isAbsent, isFunction, namingNode } from './ast.ts'
import { createRule } from './create.ts'
import {
  type Imported,
  importOf,
  isLibraryCallbackPosition,
  isTanstackImport,
} from './libraryCallbacks.ts'

/** TanStack Router's control flow, thrown but not an error. */
const ROUTER_THROWS: ReadonlySet<string> = new Set(['redirect', 'notFound'])

/** A function a library calls and expects to throw: written in place, or passed by its name. */
const isLibraryCallback = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  fn: FunctionNode,
): boolean => {
  if (isLibraryCallbackPosition(sourceCode, fn)) return true
  const named = namingNode(fn)
  if (named === undefined) return false
  return sourceCode
    .getDeclaredVariables(named)
    .filter((variable) =>
      variable.defs.some(
        (definition) =>
          definition.type === 'FunctionName' || definition.type === 'Variable',
      ),
    )
    .some((variable) =>
      variable.references.some((reference) =>
        isLibraryCallbackPosition(sourceCode, reference.identifier),
      ),
    )
}

const isInsideLibraryCallback = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  node: TSESTree.Node | null | undefined,
): boolean => {
  if (isAbsent(node)) return false
  if (isFunction(node) && isLibraryCallback(sourceCode, node)) return true
  return isInsideLibraryCallback(sourceCode, node.parent)
}

const isHonoImport = (imported: Imported | undefined): boolean =>
  (imported?.source === 'hono' ||
    imported?.source.startsWith('hono/') === true) &&
  imported.name === 'HTTPException'

/**
 * A library's own way to end a request: TanStack Router's `redirect(...)` and
 * `notFound()`, and Hono's `new HTTPException(status)`, which Hono answers
 * with that status.
 */
const isControlThrow = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  argument: TSESTree.Expression,
): boolean => {
  if (argument.type === 'CallExpression') {
    return (
      argument.callee.type === 'Identifier' &&
      isTanstackImport(importOf(sourceCode, argument.callee), ROUTER_THROWS)
    )
  }
  return (
    argument.type === 'NewExpression' &&
    argument.callee.type === 'Identifier' &&
    isHonoImport(importOf(sourceCode, argument.callee))
  )
}

const testsForErr = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  test: TSESTree.Expression,
  owner: string,
): boolean => {
  if (test.type === 'CallExpression') {
    return sourceCode.getText(test.callee) === `${owner}.isErr`
  }
  return (
    test.type === 'UnaryExpression' &&
    test.operator === '!' &&
    test.argument.type === 'CallExpression' &&
    sourceCode.getText(test.argument.callee) === `${owner}.isOk`
  )
}

const isUnderErrGuard = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  node: TSESTree.Node | null | undefined,
  owner: string,
): boolean => {
  if (isAbsent(node) || isFunction(node)) return false
  if (
    node.type === 'IfStatement' &&
    testsForErr(sourceCode, node.test, owner)
  ) {
    return true
  }
  return isUnderErrGuard(sourceCode, node.parent, owner)
}

/** `throw result.error` under `if (result.isErr())`: no-throw-result-error reports it. */
const isGuardedResultError = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  argument: TSESTree.Expression,
): boolean =>
  argument.type === 'MemberExpression' &&
  !argument.computed &&
  argument.property.type === 'Identifier' &&
  argument.property.name === 'error' &&
  isUnderErrGuard(
    sourceCode,
    argument.parent,
    sourceCode.getText(argument.object),
  )

/** Every possible value carries a `_tag`, as TaggedError classes do. */
const isTagged = (checker: ts.TypeChecker, type: ts.Type): boolean => {
  const constraint = type.isTypeParameter()
    ? checker.getBaseConstraintOfType(type)
    : type
  if (constraint === undefined) return false
  if (constraint.isUnion()) {
    return constraint.types.every((member) => isTagged(checker, member))
  }
  const opaque = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never
  return (
    (constraint.getFlags() & opaque) === 0 &&
    constraint.getProperty('_tag') !== undefined
  )
}

/**
 * core.md "Errors as values" (Must): a failure is a value, and only a
 * programmer error takes the exceptional path. Every throw is reported except
 * a TaggedError thrown inside a function a library expects to throw (queryFn,
 * mutationFn, a router loader or beforeLoad, an XState fromPromise or
 * fromCallback actor, a TanStack Start server function, its validator or
 * middleware, a Worker's scheduled or queue handler), written in place or
 * passed by its name from the same file; TanStack Router's redirect and
 * notFound and Hono's HTTPException; and a
 * guarded `throw result.error`, which no-throw-result-error reports. A state
 * only a bug can reach is asserted with invariant() from
 * @ens-apps/utils/invariant, which is a call, not a throw.
 */
export const noThrow = createRule({
  name: 'no-throw',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Throw only a TaggedError where a library expects a throw; assert impossible states with invariant and return other failures as values',
    },
    messages: {
      thrown:
        "Do not throw here. If only a bug in our code can reach this line, assert the belief with invariant(condition, message) from @ens-apps/utils/invariant. If something outside the code (network, user, storage, chain) can cause it, return the failure as a value: a Result carrying a TaggedError. A throw belongs only in a function a library expects to throw (queryFn, mutationFn, a router loader or beforeLoad, an XState fromPromise or fromCallback actor, a server function or its validator, a Worker's scheduled handler), and there it throws a TaggedError.",
      untagged:
        "This function's library expects a throw, so throw a TaggedError class, not a bare Error or another value: the caller matches on its _tag. Better still, return a Result and let resultQueryOptions, resultMutationOptions or fromResultAsync throw for you. For a state only a bug can reach, use invariant(condition, message) from @ens-apps/utils/invariant.",
    },
    schema: [],
  },
  create(context) {
    const sourceCode = context.sourceCode
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    return {
      ThrowStatement(node) {
        const argument = node.argument
        if (
          isControlThrow(sourceCode, argument) ||
          isGuardedResultError(sourceCode, argument)
        ) {
          return
        }
        if (!isInsideLibraryCallback(sourceCode, node.parent)) {
          context.report({ node, messageId: 'thrown' })
          return
        }
        if (isTagged(checker, services.getTypeAtLocation(argument))) return
        context.report({ node, messageId: 'untagged' })
      },
    }
  },
})
