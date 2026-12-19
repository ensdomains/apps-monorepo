import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils'
import { match } from 'ts-pattern'
import { calleeName } from './ast.ts'
import { createRule } from './create.ts'

/** Testing Library's eight query kinds: a helper such as `findByName` is none of them. */
const KIND =
  '(?:Role|Text|LabelText|PlaceholderText|AltText|Title|DisplayValue|TestId)'
const QUERY = new RegExp(`^(?:get|query|find)(?:All)?By${KIND}$`, 'u')
const SYNC_QUERY = new RegExp(`^(?:get|query)(?:All)?By${KIND}$`, 'u')
const FIND_QUERY = new RegExp(`^find(?:All)?By${KIND}$`, 'u')

/**
 * Testing Library's own lists. `toBeVisible` is not among them: an element
 * can be present and hidden, and findBy waits for presence only.
 */
const PRESENCE_MATCHERS: ReadonlySet<string> = new Set([
  'toBeOnTheScreen',
  'toBeInTheDocument',
  'toBeTruthy',
  'toBeDefined',
])
const ABSENCE_MATCHERS: ReadonlySet<string> = new Set(['toBeNull', 'toBeFalsy'])

const withoutAwait = (node: TSESTree.Node): TSESTree.Node =>
  match(node)
    .with(
      { type: AST_NODE_TYPES.AwaitExpression },
      (awaited) => awaited.argument,
    )
    .otherwise(() => node)

const propertyName = (node: TSESTree.MemberExpression): string | undefined =>
  match(node.property)
    .with({ type: AST_NODE_TYPES.Identifier }, (identifier) => identifier.name)
    .otherwise(() => undefined)

/** The query a call makes: `getByRole(…)`, `screen.findByText(…)`, `within(row).queryByRole(…)`. */
const queryName = (node: TSESTree.Node, query: RegExp): string | undefined => {
  const call = withoutAwait(node)
  if (call.type !== 'CallExpression') return undefined
  const name = calleeName(call.callee)
  return name !== undefined && query.test(name) ? name : undefined
}

/** The query in `expect(<query>).toBeInTheDocument()` or `expect(<query>).not.toBeNull()`. */
const presenceAssertedQuery = (
  node: TSESTree.Node,
  query: RegExp,
): string | undefined => {
  const call = withoutAwait(node)
  if (call.type !== 'CallExpression' || call.callee.type !== 'MemberExpression')
    return undefined
  const matcher = propertyName(call.callee) ?? ''
  const target = call.callee.object
  const isNegated =
    target.type === 'MemberExpression' && propertyName(target) === 'not'
  const expectCall = isNegated ? target.object : target
  const isPresence = isNegated
    ? ABSENCE_MATCHERS.has(matcher)
    : PRESENCE_MATCHERS.has(matcher)
  if (
    !isPresence ||
    expectCall.type !== 'CallExpression' ||
    expectCall.callee.type !== 'Identifier' ||
    expectCall.callee.name !== 'expect' ||
    expectCall.arguments[0] === undefined
  ) {
    return undefined
  }
  return queryName(expectCall.arguments[0], query)
}

const waitedQuery = (node: TSESTree.Node, query: RegExp): string | undefined =>
  queryName(node, query) ?? presenceAssertedQuery(node, query)

/** The expression of a block's only statement, when it is an expression or a return. */
const onlyExpression = (
  block: TSESTree.BlockStatement,
): TSESTree.Node | undefined => {
  const [statement, ...rest] = block.body
  if (statement === undefined || rest.length > 0) return undefined
  if (statement.type === 'ExpressionStatement') return statement.expression
  if (statement.type === 'ReturnStatement')
    return statement.argument ?? undefined
  return undefined
}

/** `async () => { const button = await findByRole(…); … }`, the block form prefer-find-by reads. */
const declaredFindQuery = (
  callback: TSESTree.ArrowFunctionExpression,
  block: TSESTree.BlockStatement,
): string | undefined => {
  if (!callback.async) return undefined
  return block.body
    .flatMap((statement) =>
      match(statement)
        .with(
          { type: AST_NODE_TYPES.VariableDeclaration },
          (declaration) => declaration.declarations,
        )
        .otherwise(() => []),
    )
    .map((declarator) =>
      match(declarator.init)
        .with({ type: AST_NODE_TYPES.AwaitExpression }, (awaited) =>
          queryName(awaited, FIND_QUERY),
        )
        .otherwise(() => undefined),
    )
    .find((name) => name !== undefined)
}

/**
 * The query a `waitFor` callback waits for, when findBy would wait for it
 * instead. testing-library/prefer-find-by already reports an awaited
 * `waitFor` whose arrow is one expression or an async block that declares a
 * findBy result; this takes the same forms unawaited, and a block of exactly
 * one statement awaited or not. A longer block has no findBy form and passes.
 */
const reportedQuery = (
  callback: TSESTree.ArrowFunctionExpression,
  isAwaited: boolean,
): string | undefined => {
  if (callback.body.type !== 'BlockStatement') {
    return isAwaited ? undefined : waitedQuery(callback.body, SYNC_QUERY)
  }
  const expression = onlyExpression(callback.body)
  const single =
    expression === undefined ? undefined : waitedQuery(expression, QUERY)
  return (
    single ??
    (isAwaited ? undefined : declaredFindQuery(callback, callback.body))
  )
}

/**
 * testing.md "Test from the user's perspective": wait for an element with a
 * bare findBy query, not with waitFor around a getBy, queryBy or findBy query
 * or its presence assertion. An absence assertion is what waitFor is for.
 */
export const findByInWaitFor = createRule({
  name: 'find-by-in-wait-for',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Wait for an element with a findBy query, not with waitFor around a query',
    },
    messages: {
      findBy:
        'Wait for the element with a bare findBy query, not with waitFor around `{{query}}`.',
    },
    schema: [],
  },
  create(context) {
    return {
      'CallExpression[callee.type="Identifier"][callee.name="waitFor"]'(
        call: TSESTree.CallExpression,
      ) {
        const callback = call.arguments[0]
        if (callback?.type !== 'ArrowFunctionExpression') return
        const query = reportedQuery(
          callback,
          call.parent.type === 'AwaitExpression',
        )
        if (query !== undefined) {
          context.report({ node: call, messageId: 'findBy', data: { query } })
        }
      },
    }
  },
})
