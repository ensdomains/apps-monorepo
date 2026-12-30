import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match, P } from 'ts-pattern'
import { createRule } from './create.ts'
import { isResultType } from './neverthrowTypes.ts'

const unwrapVoid = (node: TSESTree.Expression): TSESTree.Expression =>
  node.type === 'UnaryExpression' && node.operator === 'void'
    ? node.argument
    : node

/** Expression wrappers that pass their value through unchanged. */
const WRAPPERS: ReadonlySet<string> = new Set([
  'TSNonNullExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
  'ChainExpression',
])

/** The outermost node that still holds `node`'s value: `r!`, `r as T`, `r?.x()`. */
const unwrapped = (node: TSESTree.Node): TSESTree.Node => {
  const parent = node.parent
  return parent !== undefined && WRAPPERS.has(parent.type)
    ? unwrapped(parent)
    : node
}

const EXITS: ReadonlySet<string> = new Set([
  'ReturnStatement',
  'ThrowStatement',
  'BreakStatement',
  'ContinueStatement',
])

/** True when the statement always leaves its block: it ends in return, throw, break or continue. */
const endsInExit = (statement: TSESTree.Statement): boolean => {
  if (statement.type === 'BlockStatement') {
    const last = statement.body.at(-1)
    return last !== undefined && endsInExit(last)
  }
  return EXITS.has(statement.type)
}

/** True when another statement follows this one in its block. */
const hasNextStatement = (statement: TSESTree.Statement): boolean => {
  const parent = statement.parent
  if (
    parent?.type !== 'BlockStatement' &&
    parent?.type !== 'Program' &&
    parent?.type !== 'SwitchCase'
  ) {
    return false
  }
  const siblings: ReadonlyArray<TSESTree.Node> = match(parent)
    .with(
      { type: AST_NODE_TYPES.SwitchCase },
      (switchCase) => switchCase.consequent,
    )
    .with(
      { type: P.union(AST_NODE_TYPES.BlockStatement, AST_NODE_TYPES.Program) },
      (block) => block.body,
    )
    .exhaustive()
  return siblings.indexOf(statement) < siblings.length - 1
}

/**
 * False when an `isOk()` test drops the failure: it is the test of an `if`
 * with no `else` whose body does not leave the block before more code, or a
 * statement of its own (`r.isOk() && f()`). Any other use of its value
 * (returned, stored, passed on, negated, a `?:` test) hands the outcome on,
 * as `unwrapOr` does. `&&` chains are judged as a whole.
 */
const hasFailureBranch = (test: TSESTree.Node): boolean => {
  const parent = test.parent
  if (parent === undefined) return true
  if (parent.type === 'LogicalExpression' && parent.operator === '&&') {
    return hasFailureBranch(parent)
  }
  if (parent.type === 'ExpressionStatement') return false
  if (parent.type !== 'IfStatement' || parent.test !== test) return true
  return (
    parent.alternate !== null ||
    (endsInExit(parent.consequent) && hasNextStatement(parent))
  )
}

/** The methods a Result can be read through without handling its failure. */
const UNHANDLED_READS: ReadonlySet<string> = new Set(['value', 'error'])

/**
 * How a read of a Result-typed name treats the Result: it handles or passes
 * on the failure, it tests `isOk()` with no failure branch, or it only looks.
 * Matching it, calling any method on it but `isOk`, checking it with
 * `isErr()`, returning, yielding, awaiting, storing it or passing it to a
 * function all count as handling. A read the statement check already reports
 * (`r;`, `void r`) counts as handled, so the Result is reported once.
 */
const readKind = (
  identifier: TSESTree.Node,
): 'handled' | 'okWithoutFailure' | 'looked' => {
  const node = unwrapped(identifier)
  const parent = node.parent
  if (parent === undefined) return 'looked'
  if (parent.type === 'MemberExpression' && parent.object === node) {
    const method =
      parent.property.type === 'Identifier' && !parent.computed
        ? parent.property.name
        : undefined
    const call = unwrapped(parent).parent
    const isCalled =
      call?.type === 'CallExpression' &&
      unwrapped(call.callee) === unwrapped(parent)
    if (method === undefined || UNHANDLED_READS.has(method) || !isCalled) {
      return 'looked'
    }
    if (method !== 'isOk') return 'handled'
    return hasFailureBranch(unwrapped(call)) ? 'handled' : 'okWithoutFailure'
  }
  if (parent.type === 'UnaryExpression') {
    return match(parent.operator)
      .returnType<'handled' | 'looked'>()
      .with('void', () => 'handled')
      .with(P.union('-', '!', '+', '~', 'typeof', 'delete'), () => 'looked')
      .exhaustive()
  }
  if (parent.type === 'BinaryExpression') return 'looked'
  if (parent.type === 'LogicalExpression') {
    return parent.operator === '&&' || parent.left === node
      ? 'looked'
      : 'handled'
  }
  const isTest =
    (parent.type === 'IfStatement' ||
      parent.type === 'WhileStatement' ||
      parent.type === 'DoWhileStatement' ||
      parent.type === 'ForStatement' ||
      parent.type === 'ConditionalExpression') &&
    parent.test === node
  return isTest ? 'looked' : 'handled'
}

/** True when the declaration is exported, so its reads may be in other files. */
const isExported = (declarator: TSESTree.VariableDeclarator): boolean =>
  declarator.parent.parent?.type === 'ExportNamedDeclaration'

/**
 * neverthrow.md "Always handle both ok and err" (Must), core.md "Errors as
 * values" (no discarded failure result, Must): a statement whose value is a
 * Result or ResultAsync throws the failure away. `void` makes the discard
 * explicit but still discards it. The same neverthrow.md heading: a Result
 * bound to a name is matched, checked with `isErr()`, returned, passed on or
 * yielded somewhere, and `isOk()` alone is no check unless it has a failure
 * branch.
 */
export const mustUseResult = createRule({
  name: 'must-use-result',
  meta: {
    type: 'problem',
    docs: { description: 'Never discard a neverthrow Result or ResultAsync' },
    messages: {
      discarded:
        'This Result is thrown away, and with it any failure. Handle it (match, isErr, yield* in a ResultFn generator) or return it.',
      unhandled:
        '`{{name}}` holds a Result whose failure is never handled. Match it, check it with isErr, return it, pass it on or yield it.',
      okWithoutFailure:
        'This isOk() test has no failure branch, and `{{name}}` is not handled anywhere else. Add an else, check isErr, or match the Result.',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()

    const checkBinding = (declarator: TSESTree.VariableDeclarator): void => {
      const id = declarator.id
      if (id.type !== 'Identifier' || isExported(declarator)) return
      const type = checker.getTypeAtLocation(
        services.esTreeNodeToTSNodeMap.get(id),
      )
      if (!isResultType(type)) return
      const variable = context.sourceCode
        .getDeclaredVariables(declarator)
        .find((declared: TSESLint.Scope.Variable) => declared.name === id.name)
      if (variable === undefined) return
      const reads = variable.references
        .filter((reference) => reference.isRead())
        .map((reference) => ({
          identifier: reference.identifier,
          kind: readKind(reference.identifier),
        }))
      if (reads.some((read) => read.kind === 'handled')) return
      const okTests = reads.filter((read) => read.kind === 'okWithoutFailure')
      const data = { name: id.name }
      if (okTests.length === 0) {
        context.report({ node: id, messageId: 'unhandled', data })
        return
      }
      for (const read of okTests) {
        context.report({
          node: read.identifier,
          messageId: 'okWithoutFailure',
          data,
        })
      }
    }

    return {
      VariableDeclarator: checkBinding,
      ExpressionStatement(statement) {
        const expression = unwrapVoid(statement.expression)
        // `yield* new SomeError(...)` is the guard that ends a ResultFn generator.
        if (
          expression.type === 'AssignmentExpression' ||
          expression.type === 'YieldExpression'
        ) {
          return
        }
        const type = checker.getTypeAtLocation(
          services.esTreeNodeToTSNodeMap.get(expression),
        )
        if (isResultType(type)) {
          context.report({ node: expression, messageId: 'discarded' })
        }
      },
    }
  },
})
