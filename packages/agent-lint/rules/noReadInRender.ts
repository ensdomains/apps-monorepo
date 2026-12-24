import { AST_NODE_TYPES, ESLintUtils } from '@typescript-eslint/utils'
import { match } from 'ts-pattern'
import ts from 'typescript'
import { type FunctionNode, functionName, outermostWrapper } from './ast.ts'
import { createRule } from './create.ts'
import {
  directWork,
  helperReach,
  isNewXmlHttpRequest,
} from './noEffectHelperIo.ts'
import { typedChainRead } from './typedChainRead.ts'

const isComponentOrHookName = (name: string): boolean =>
  /^(?:[A-Z]|use[A-Z0-9])/u.test(name)

/** The name of a component written as `memo(…)` or `forwardRef(…)`, nested or not, bare or on `React`. */
const wrappedName = (node: FunctionNode): string | undefined =>
  match(outermostWrapper(node).parent)
    .with(
      {
        type: AST_NODE_TYPES.VariableDeclarator,
        id: { type: AST_NODE_TYPES.Identifier },
      },
      (declarator) => declarator.id.name,
    )
    .otherwise(() => undefined)

/** Calls that run the function they are handed while the component renders. */
const RENDER_TIME_CALLERS: ReadonlySet<string> = new Set([
  'useMemo',
  'useState',
  'map',
  'flatMap',
  'filter',
  'forEach',
  'reduce',
  'some',
  'every',
  'find',
  'findIndex',
])

const calleeText = (call: ts.CallExpression): string =>
  ts.isPropertyAccessExpression(call.expression)
    ? call.expression.name.text
    : call.expression.getText()

/** A function written in the body that runs only later: a handler, a callback, an effect, a query function. */
const runsLater = (node: ts.Node): boolean =>
  ts.isFunctionLike(node) &&
  !(
    ts.isCallExpression(node.parent) &&
    node.parent.arguments.some((argument) => argument === node) &&
    RENDER_TIME_CALLERS.has(calleeText(node.parent))
  )

/** Every node under `node` that runs when it runs, without the functions that run later. */
const runningNow = (node: ts.Node): ReadonlyArray<ts.Node> =>
  node
    .getChildren()
    .filter((child) => !runsLater(child))
    .flatMap((child) => [child, ...runningNow(child)])

/**
 * tanstack-query.md "TanStack Query owns all server and async state" and
 * web3.md "Read on-chain state through wagmi hooks in components": a network,
 * chain or ENS client read that runs while a component or a `use…` hook
 * renders, written in place or reached through helpers of this repository up
 * to three deep. A chain read written in place counts by its name or its
 * type; one reached through a helper counts by its name. Functions written in
 * the body that run later (event handlers, effects, `queryFn`, `mutationFn`)
 * are left out: web3.md names only a read "in a render or effect", the
 * effect rules report the effect, and a read in a handler may be a step of a
 * write. Another hook called there is read on its own visit.
 */
export const noReadInRender = createRule({
  name: 'no-read-in-render',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Do not read server or chain data while a component or hook renders',
    },
    messages: {
      reads:
        'This call reads data while a component or hook renders ({{path}}). Read it through a query-options factory and useQuery, useSuspenseQuery or useQueries, or through a wagmi read hook.',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    const { reachOfCall } = helperReach(checker, runningNow)
    const isTypedRead = typedChainRead(checker)

    /** The read a call does in place, or through helpers; another hook is read on its own visit. */
    const readReachOf = (call: ts.CallExpression) => {
      if (directWork(call) === 'fetches' || isTypedRead(call)) {
        return { kind: 'fetches', path: [call.expression.getText()] }
      }
      return isComponentOrHookName(calleeText(call))
        ? undefined
        : reachOfCall(call, 1, undefined, false)
    }

    const reportRenderReads = (node: FunctionNode): void => {
      const name = functionName(node) ?? wrappedName(node)
      if (name === undefined || !isComponentOrHookName(name)) return
      const body = services.esTreeNodeToTSNodeMap.get(node.body)
      const running = [body, ...runningNow(body)]
      for (const request of running.filter(isNewXmlHttpRequest)) {
        context.report({
          node: services.tsNodeToESTreeNodeMap.get(request),
          messageId: 'reads',
          data: { path: 'new XMLHttpRequest' },
        })
      }
      for (const call of running.filter(ts.isCallExpression)) {
        const reach = readReachOf(call)
        if (reach?.kind === 'fetches') {
          context.report({
            node: services.tsNodeToESTreeNodeMap.get(call),
            messageId: 'reads',
            data: { path: reach.path.join(' > ') },
          })
        }
      }
    }

    return {
      FunctionDeclaration: reportRenderReads,
      FunctionExpression: reportRenderReads,
      ArrowFunctionExpression: reportRenderReads,
    }
  },
})
