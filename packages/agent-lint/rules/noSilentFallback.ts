import {
  AST_NODE_TYPES,
  ESLintUtils,
  type ParserServices,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match } from 'ts-pattern'
import ts from 'typescript'
import { calleeName, descendants, isFunction } from './ast.ts'
import { createRule } from './create.ts'

/** The shortest comment that can say why an error is dropped. */
const REASON_LENGTH = 15

const isNumberLiteral = (node: TSESTree.Node): boolean =>
  node.type === 'Literal' &&
  (typeof node.value === 'number' || typeof node.value === 'bigint')

/** Nothing, undefined, null, a boolean, a number, '', [] or {}. */
const isEmptyValue = (node: TSESTree.Node | null | undefined): boolean => {
  if (node === null || node === undefined) return true
  if (node.type === 'Identifier') return node.name === 'undefined'
  if (node.type === 'UnaryExpression' && node.operator === '-') {
    return isNumberLiteral(node.argument)
  }
  if (node.type === 'Literal') {
    return (
      node.value === null ||
      typeof node.value === 'boolean' ||
      typeof node.value === 'number' ||
      typeof node.value === 'bigint' ||
      node.value === ''
    )
  }
  if (node.type === 'ArrayExpression') return node.elements.length === 0
  if (node.type === 'ObjectExpression') return node.properties.length === 0
  return false
}

/** A catch's only statement gives up quietly: returns, skips or sets an empty value. */
const givesUpQuietly = (statement: TSESTree.Statement): boolean => {
  if (statement.type === 'ReturnStatement') {
    return isEmptyValue(statement.argument)
  }
  if (statement.type === 'ContinueStatement') return true
  return (
    statement.type === 'ExpressionStatement' &&
    statement.expression.type === 'AssignmentExpression' &&
    isEmptyValue(statement.expression.right)
  )
}

/** What a `.catch` handler resolves with, or undefined when it does more than return. */
const resolvedValue = (
  handler: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
): { readonly value: TSESTree.Node | null } | undefined => {
  if (handler.body.type !== 'BlockStatement') return { value: handler.body }
  const statements = handler.body.body
  if (statements.length === 0) return { value: null }
  const [only] = statements
  return statements.length === 1 && only?.type === 'ReturnStatement'
    ? { value: only.argument }
    : undefined
}

const isStatementPosition = (node: TSESTree.Node): boolean => {
  const parent = node.parent
  if (parent?.type === 'ExpressionStatement') return true
  const isWrapped =
    parent?.type === 'AwaitExpression' ||
    (parent?.type === 'UnaryExpression' && parent.operator === 'void')
  return isWrapped && parent.parent?.type === 'ExpressionStatement'
}

/**
 * True when a comment inside the catch says why the error is dropped: in its
 * block or handler, or between `.catch(` and the handler. A comment above the
 * `try` or on the function around it does not count.
 */
const isExplained = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  inner: TSESTree.Node,
): boolean =>
  [
    ...sourceCode.getCommentsBefore(inner),
    ...sourceCode.getCommentsInside(inner),
  ].some((comment) => comment.value.trim().length >= REASON_LENGTH)

const usesItsError = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  node:
    | TSESTree.CatchClause
    | TSESTree.ArrowFunctionExpression
    | TSESTree.FunctionExpression,
): boolean =>
  sourceCode
    .getDeclaredVariables(node)
    .some((variable) => variable.references.length > 0)

/** The name of the object a method is called on: `logger` in `this.logger.warn()`. */
const receiverName = (callee: TSESTree.Node): string | undefined => {
  if (callee.type !== 'MemberExpression') return undefined
  return match(callee.object)
    .with({ type: AST_NODE_TYPES.Identifier }, (identifier) => identifier.name)
    .with({ type: AST_NODE_TYPES.MemberExpression }, (member) =>
      calleeName(member),
    )
    .otherwise(() => undefined)
}

/**
 * A call that shows, logs, records or retries the failure: a name holding
 * `Error`, `Fail`, `Toast` or `Retry` (`setError`, `analytics.fail`,
 * `showToast`, `retryChunk`), `log` and `report` alone or followed by a
 * capital (`logWarning`, `reportIssue`, not `logout`), and `err`, `errAsync`
 * and `reject`, which turn it into a failure value.
 */
const HANDLING_CALL =
  /^(?:err|errAsync|reject|log(?:[A-Z]\w*)?|report(?:[A-Z]\w*)?|captureException|\w*(?:[eE]rror|[fF]ail|[tT]oast|[rR]etry)\w*)$/
/** An object whose methods log or show: `console`, `logger`, `this.logger`, `toast`. */
const HANDLING_RECEIVER = /^(?:console|log|\w*[lL]ogger|toast|Sentry)$/
/** Text that names a failure, in a message, a status or a reason. */
const FAILURE_TEXT =
  /\b(?:error|errors|fail|failed|failure|invalid|valid|malformed|unavailable|unable|could not|cannot)\b/i
/** A flag that marks a result as failed: `{ ok: false }`, `{ success: false }`. */
const FAILURE_FLAG = /^(?:ok|success|succeeded|valid|isValid|isOk|isSuccess)$/

const isFailureFlag = (node: TSESTree.Property): boolean =>
  node.key.type === 'Identifier' &&
  FAILURE_FLAG.test(node.key.name) &&
  node.value.type === 'Literal' &&
  node.value.value === false

/** An HTTP error status, 400 to 599: the response tells the client of the failure. */
const isErrorStatus = (node: TSESTree.Node): boolean =>
  node.type === 'Literal' &&
  typeof node.value === 'number' &&
  Number.isInteger(node.value) &&
  node.value >= 400 &&
  node.value <= 599

/**
 * Calls that make a response, by the position of their status argument:
 * a context's `json`, `text`, `body`, `html` and `newResponse` take it second
 * (`c.json(body, 404)`), its `status` first (`c.status(500)`).
 */
const STATUS_ARGUMENT_POSITION: ReadonlyMap<string, number> = new Map([
  ['json', 1],
  ['text', 1],
  ['body', 1],
  ['html', 1],
  ['newResponse', 1],
  ['status', 0],
])

/** The name of a declared parameter that takes an HTTP status. */
const STATUS_PARAMETER = /^(?:status|statusCode)$/

type CallNode = TSESTree.CallExpression | TSESTree.NewExpression

/**
 * The declared name of the parameter a call's argument at a position goes to,
 * read from the resolved signature's declaration; undefined without types.
 */
type ParameterName = (call: CallNode, position: number) => string | undefined

/**
 * A call given an HTTP error status where it takes one: a response-making
 * call by name and position (`c.json(body, 404)`), or a function whose
 * declared parameter at that position is named `status` or `statusCode`
 * (`respond(c, body, 404)`).
 */
const hasErrorStatusArgument = (
  node: CallNode,
  parameterName: ParameterName,
): boolean => {
  const position = STATUS_ARGUMENT_POSITION.get(calleeName(node.callee) ?? '')
  const argument = position === undefined ? undefined : node.arguments[position]
  if (argument !== undefined && isErrorStatus(argument)) return true
  return node.arguments.some(
    (candidate, index) =>
      isErrorStatus(candidate) &&
      STATUS_PARAMETER.test(parameterName(node, index) ?? ''),
  )
}

/** Reads a parameter's declared name through the type checker, when the file has types. */
const parameterNameReader = (services: ParserServices): ParameterName => {
  if (services.program === null) return () => undefined
  const checker = services.program.getTypeChecker()
  const nodeMap = services.esTreeNodeToTSNodeMap
  return (call, position) => {
    const parameter = checker
      .getResolvedSignature(nodeMap.get(call))
      ?.getDeclaration()?.parameters[position]
    return parameter !== undefined &&
      parameter.dotDotDotToken === undefined &&
      ts.isIdentifier(parameter.name)
      ? parameter.name.text
      : undefined
  }
}

/** A `status` property holding an HTTP error status: `{ status: 400 }`. */
const isErrorStatusProperty = (node: TSESTree.Property): boolean =>
  ((node.key.type === 'Identifier' && node.key.name === 'status') ||
    (node.key.type === 'Literal' && node.key.value === 'status')) &&
  isErrorStatus(node.value)

/** A named constant (`FALLBACK_PRICE`) chosen as the default on purpose. */
const isNamedDefault = (node: TSESTree.Node): boolean =>
  node.type === 'ReturnStatement' &&
  node.argument?.type === 'Identifier' &&
  /^[A-Z][A-Z0-9_]*$/.test(node.argument.name)

/**
 * True when a node of the catch handles the failure without reading the error
 * object: it rethrows, builds an error, calls something that shows, logs,
 * records, retries or returns the failure, answers with an HTTP error status,
 * carries a failure's text or flag, or falls back to a named default.
 */
const handlesTheFailure = (
  node: TSESTree.Node,
  parameterName: ParameterName,
): boolean => {
  if (node.type === 'ThrowStatement' || isNamedDefault(node)) return true
  if (node.type === 'Property') {
    return isFailureFlag(node) || isErrorStatusProperty(node)
  }
  if (node.type === 'Literal') {
    return typeof node.value === 'string' && FAILURE_TEXT.test(node.value)
  }
  if (node.type === 'TemplateElement') return FAILURE_TEXT.test(node.value.raw)
  if (node.type !== 'NewExpression' && node.type !== 'CallExpression') {
    return false
  }
  return (
    HANDLING_CALL.test(calleeName(node.callee) ?? '') ||
    HANDLING_RECEIVER.test(receiverName(node.callee) ?? '') ||
    hasErrorStatusArgument(node, parameterName)
  )
}

/**
 * core.md "Errors as values" (Must) and the TypeScript README: a failure is
 * handled, propagated or reported, never swallowed. Reports a catch that does
 * not read its error and does nothing with the failure: it does not rethrow,
 * build or return an error, call something that shows, logs, records or
 * retries it, answer with an HTTP error status in the status argument of a
 * response-making call, in a parameter declared `status` or `statusCode`, or
 * in a `status` property (`c.json(body, 404)`, `respond(c, body, 404)`,
 * `{ status: 400 }`), carry a failure's text or flag, or fall back to a named
 * constant. A catch whose one statement returns nothing or an empty value,
 * skips a loop turn or sets an empty value keeps its own message, and so does
 * a promise `.catch` that resolves with an empty value while its result is
 * used. A negative number counts as empty. A comment of 15 characters or
 * more says why dropping the error is right (a probe, cleanup that must not
 * throw), inside the catch only: not above the `try` and not on the function
 * around it. A discarded
 * `.catch(() => undefined)` and an empty catch are no-empty-catch's.
 */
export const noSilentFallback = createRule({
  name: 'no-silent-fallback',
  meta: {
    type: 'problem',
    docs: {
      description:
        'A catch that drops its error, handling the failure in no way, says why',
    },
    messages: {
      dropped:
        'This catch drops the error: it does not read it, rethrow it, return it as a failure value or an HTTP error status, log it or show it. Handle or propagate the failure; if dropping it is right, say why in a comment of 15 characters or more inside the catch.',
      silent:
        'This catch drops the error and carries on with an empty value. Propagate it, return it as a value or log it; if dropping it is right, say why in a comment of 15 characters or more inside the catch.',
    },
    schema: [],
  },
  create(context) {
    const sourceCode = context.sourceCode
    const parameterName = parameterNameReader(
      ESLintUtils.getParserServices(context, true),
    )
    return {
      CatchClause(node) {
        const [only, ...rest] = node.body.body
        if (only === undefined) return
        if (usesItsError(sourceCode, node)) return
        if (isExplained(sourceCode, node.body)) return
        if (rest.length === 0 && givesUpQuietly(only)) {
          context.report({ node, messageId: 'silent' })
          return
        }
        const isHandled = descendants(
          node.body,
          sourceCode.visitorKeys,
          isFunction,
        ).some((candidate) => handlesTheFailure(candidate, parameterName))
        if (!isHandled) context.report({ node, messageId: 'dropped' })
      },
      CallExpression(node) {
        const callee = node.callee
        const [handler, ...others] = node.arguments
        if (
          callee.type !== 'MemberExpression' ||
          callee.property.type !== 'Identifier' ||
          callee.property.name !== 'catch' ||
          handler === undefined ||
          others.length > 0 ||
          (handler.type !== 'ArrowFunctionExpression' &&
            handler.type !== 'FunctionExpression')
        ) {
          return
        }
        const resolved = resolvedValue(handler)
        if (resolved === undefined || !isEmptyValue(resolved.value)) return
        if (isStatementPosition(node)) return
        if (usesItsError(sourceCode, handler)) return
        if (isExplained(sourceCode, handler)) return
        context.report({ node: handler, messageId: 'silent' })
      },
    }
  },
})
