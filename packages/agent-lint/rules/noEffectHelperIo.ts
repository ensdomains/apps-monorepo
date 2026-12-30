import { ESLintUtils, type TSESTree } from '@typescript-eslint/utils'
import ts from 'typescript'
import { createRule } from './create.ts'
import { typedChainRead } from './typedChainRead.ts'

/** How many helpers deep a call is followed from the effect. */
const MAX_DEPTH = 3

const EFFECT_HOOKS: ReadonlySet<string> = new Set([
  'useEffect',
  'useLayoutEffect',
])

const NETWORK_FUNCTIONS: ReadonlySet<string> = new Set(['fetch', 'axios', 'ky'])
const NETWORK_OBJECTS: ReadonlySet<string> = new Set(['axios', 'ky'])
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['window', 'globalThis'])

/**
 * viem and wagmi reads, called on a client or imported bare. `getTransaction`
 * is not among them: it reads the chain only on a client (see
 * `CLIENT_ONLY_READS`).
 */
const CLIENT_READ_METHODS: ReadonlySet<string> = new Set([
  'readContract',
  'readContracts',
  'multicall',
  'simulateContract',
  'getBalance',
  'getBlock',
  'getBlockNumber',
  'getBytecode',
  'getCode',
  'getLogs',
  'getContractEvents',
  'getStorageAt',
  'getTransactionReceipt',
  'getEnsName',
  'getEnsAddress',
  'getEnsAvatar',
  'getEnsText',
  'getEnsResolver',
])

/**
 * Reads whose name a local lookup shares, taken for a chain read only on a
 * receiver whose name says client: the transaction manager's
 * `getTransaction` looks up a transaction it already holds.
 */
const CLIENT_ONLY_READS: ReadonlySet<string> = new Set(['getTransaction'])

const BARE_CLIENT_READS: ReadonlySet<string> = new Set([
  'readContract',
  'readContracts',
  'multicall',
  'simulateContract',
  'getEnsName',
  'getEnsAddress',
  'getEnsAvatar',
  'getEnsText',
  'getEnsResolver',
])

/** ENSjs reads, which take the client as their first argument. */
const ENSJS_READS: ReadonlySet<string> = new Set([
  'getRecords',
  'getOwner',
  'getExpiry',
  'getName',
  'getResolver',
  'getPrice',
  'getAvailable',
  'getWrapperData',
  'getWrapperName',
  'getAddressRecord',
  'getTextRecord',
  'getContentHashRecord',
  'getAbiRecord',
  'getSupportedInterfaces',
  'getDecodedName',
  'getNamesForAddress',
  'getSubnames',
  'getNameHistory',
  'getSubgraphRecords',
  'getSubgraphRegistrant',
  'getDnsOwner',
  'getDnsImportData',
])

const TRANSACTION_STARTS: ReadonlySet<string> = new Set([
  'startTransaction',
  'writeContract',
  'writeContractAsync',
  'sendTransaction',
  'sendTransactionAsync',
])

/** Options whose function TanStack Query runs, not the effect. */
const QUERY_FUNCTION_KEYS: ReadonlySet<string> = new Set([
  'queryFn',
  'mutationFn',
])

type Reach = {
  readonly kind: 'fetches' | 'sendsRequest' | 'startsWrite'
  /** The helpers followed, then the call that does the work. */
  readonly path: ReadonlyArray<string>
}

/** A node's children, with the syntax lists and tokens TypeScript keeps between them. */
const childrenOf = (node: ts.Node): ReadonlyArray<ts.Node> => node.getChildren()

/** The first value `find` gives that is not undefined, trying the candidates in order. */
const firstDefined = <Candidate, Value>(
  candidates: ReadonlyArray<Candidate>,
  find: (candidate: Candidate) => Value | undefined,
): Value | undefined => {
  for (const candidate of candidates) {
    const value = find(candidate)
    if (value !== undefined) return value
  }
  return undefined
}

const isQueryFunction = (node: ts.Node): boolean =>
  ts.isPropertyAssignment(node) &&
  ts.isIdentifier(node.name) &&
  QUERY_FUNCTION_KEYS.has(node.name.text)

/** Every node under `node`, nested functions included. */
const descendantsOf = (node: ts.Node): ReadonlyArray<ts.Node> =>
  childrenOf(node).flatMap((child) => [child, ...descendantsOf(child)])

/** `target.addEventListener(type, listener)`: the listener it registers. */
const registeredListener = (node: ts.Node): ts.Expression | undefined =>
  ts.isCallExpression(node) &&
  (ts.isPropertyAccessExpression(node.expression)
    ? node.expression.name.text
    : node.expression.getText()) === 'addEventListener'
    ? node.arguments[1]
    : undefined

const isFunctionExpression = (node: ts.Node): boolean =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node)

/** The function a variable or function declaration under `node` names `name`. */
const functionNamed = (node: ts.Node, name: string): ts.Node | undefined => {
  if (ts.isFunctionDeclaration(node) && node.name?.text === name) return node
  return ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    node.name.text === name &&
    node.initializer !== undefined &&
    isFunctionExpression(node.initializer)
    ? node.initializer
    : undefined
}

/**
 * The functions under `node` that run only as event listeners, on the user's
 * or the browser's event and not when `node` runs: a function written in an
 * `addEventListener` call, or one named there that nothing under `node` calls.
 */
const listenersUnder = (node: ts.Node): ReadonlySet<ts.Node> => {
  const descendants = descendantsOf(node)
  const listeners = descendants.flatMap((descendant) => {
    const listener = registeredListener(descendant)
    return listener === undefined ? [] : [listener]
  })
  const calledNames = new Set(
    descendants.flatMap((descendant) =>
      ts.isCallExpression(descendant) && ts.isIdentifier(descendant.expression)
        ? [descendant.expression.text]
        : [],
    ),
  )
  const listenerNames = new Set(
    listeners.flatMap((listener) =>
      ts.isIdentifier(listener) && !calledNames.has(listener.text)
        ? [listener.text]
        : [],
    ),
  )
  const named = descendants.flatMap((descendant) =>
    [...listenerNames].flatMap((name) => {
      const listener = functionNamed(descendant, name)
      return listener === undefined ? [] : [listener]
    }),
  )
  return new Set([...listeners.filter(isFunctionExpression), ...named])
}

/** Every node under `node` inside an event listener registered there. */
const insideListenersUnder = (node: ts.Node): ReadonlySet<ts.Node> =>
  new Set([...listenersUnder(node)].flatMap(descendantsOf))

/**
 * Every node under `node` that runs when `node` runs, nested functions and
 * event listeners included, except inside a function TanStack Query runs
 * (`queryFn`, `mutationFn`).
 */
const runningUnder = (node: ts.Node): ReadonlyArray<ts.Node> =>
  childrenOf(node).flatMap((child) =>
    isQueryFunction(child) ? [] : [child, ...runningUnder(child)],
  )

const callsUnder = (node: ts.Node): ReadonlyArray<ts.CallExpression> =>
  runningUnder(node).filter(ts.isCallExpression)

export const isNewXmlHttpRequest = (node: ts.Node): boolean =>
  ts.isNewExpression(node) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === 'XMLHttpRequest'

const AXIOS_WRITES: ReadonlySet<string> = new Set([
  'post',
  'put',
  'patch',
  'delete',
])

/** `fetch(url, { method: 'POST' })`: a request that sends, by its literal method. */
const hasSendingMethod = (options: ts.Expression | undefined): boolean =>
  options !== undefined &&
  ts.isObjectLiteralExpression(options) &&
  options.properties.some(
    (property) =>
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
      property.name.text === 'method' &&
      ts.isStringLiteralLike(property.initializer) &&
      !/^(?:get|head)$/iu.test(property.initializer.text),
  )

/** A network call: a read, or a request that sends by its method. */
const networkWork = (call: ts.CallExpression): Reach['kind'] =>
  hasSendingMethod(call.arguments[1]) ? 'sendsRequest' : 'fetches'

/** The kind of work a call does by itself, read from its name. */
export const directWork = (
  call: ts.CallExpression,
): Reach['kind'] | undefined => {
  const callee = call.expression
  if (ts.isIdentifier(callee)) {
    const name = callee.text
    if (TRANSACTION_STARTS.has(name)) return 'startsWrite'
    const [first] = call.arguments
    const isEnsjsRead =
      ENSJS_READS.has(name) &&
      first !== undefined &&
      /client/iu.test(first.getText())
    if (NETWORK_FUNCTIONS.has(name)) return networkWork(call)
    return BARE_CLIENT_READS.has(name) || isEnsjsRead ? 'fetches' : undefined
  }
  if (!ts.isPropertyAccessExpression(callee)) return undefined
  const name = callee.name.text
  const object = ts.isIdentifier(callee.expression)
    ? callee.expression.text
    : undefined
  if (TRANSACTION_STARTS.has(name)) return 'startsWrite'
  const isGlobalFetch =
    name === 'fetch' && object !== undefined && GLOBAL_OBJECTS.has(object)
  if (isGlobalFetch) return networkWork(call)
  if (object !== undefined && NETWORK_OBJECTS.has(object)) {
    return AXIOS_WRITES.has(name) ? 'sendsRequest' : 'fetches'
  }
  const isClientOnlyRead =
    CLIENT_ONLY_READS.has(name) && /client/iu.test(callee.expression.getText())
  return CLIENT_READ_METHODS.has(name) || isClientOnlyRead
    ? 'fetches'
    : undefined
}

/**
 * A network call, a chain or ENS client read, or a `new XMLHttpRequest`
 * written in place: the plugin no-effect-data-fetching's to report.
 */
export const isDirectRead = (node: ts.Node): boolean =>
  isNewXmlHttpRequest(node) ||
  (ts.isCallExpression(node) &&
    (directWork(node) ?? 'startsWrite') !== 'startsWrite')

/** The name an expression gives a function: `refresh`, or `latest` of `chain.latest`. */
const nameOf = (expression: ts.Expression): string =>
  ts.isPropertyAccessExpression(expression)
    ? expression.name.text
    : expression.getText()

const calleeName = (call: ts.CallExpression): string => nameOf(call.expression)

/** Timers that run the function they are handed because the caller ran. */
const TIMERS: ReadonlySet<string> = new Set([
  'setTimeout',
  'setInterval',
  'requestAnimationFrame',
])

/**
 * The function a call runs: its callee, or the function a timer is handed by
 * name (`setInterval(refresh, 5000)`), which runs because the call ran.
 */
const functionRunBy = (call: ts.CallExpression): ts.Expression => {
  const [first] = call.arguments
  const isTimer =
    TIMERS.has(calleeName(call)) &&
    (ts.isIdentifier(call.expression) ||
      (ts.isPropertyAccessExpression(call.expression) &&
        ts.isIdentifier(call.expression.expression) &&
        GLOBAL_OBJECTS.has(call.expression.expression.text)))
  return isTimer &&
    first !== undefined &&
    (ts.isIdentifier(first) || ts.isPropertyAccessExpression(first))
    ? first
    : call.expression
}

/** The function a `useCallback` wraps, or the function itself. */
const functionOf = (expression: ts.Expression): ts.Node | undefined => {
  if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) {
    return expression
  }
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression)
  ) {
    return functionOf(expression.expression)
  }
  if (ts.isCallExpression(expression)) {
    const name = calleeName(expression)
    const [first] = expression.arguments
    return name === 'useCallback' && first !== undefined
      ? functionOf(first)
      : undefined
  }
  return undefined
}

/** The body of a declared function, method or function-valued variable. */
const bodyOf = (declaration: ts.Declaration): ts.Node | undefined => {
  if (
    ts.isFunctionDeclaration(declaration) ||
    ts.isMethodDeclaration(declaration)
  ) {
    return declaration.body
  }
  if (
    (ts.isVariableDeclaration(declaration) ||
      ts.isPropertyAssignment(declaration)) &&
    declaration.initializer !== undefined
  ) {
    return functionOf(declaration.initializer)
  }
  return undefined
}

/** Code of this repository: not a declaration file and not an installed package. */
const isOwnCode = (declaration: ts.Declaration): boolean => {
  const file = declaration.getSourceFile()
  return !file.isDeclarationFile && !file.fileName.includes('/node_modules/')
}

/**
 * What a call reaches through helpers of this repository, read with
 * `checker`: the first fetch, request or transaction start, and the path to
 * it, up to three helpers deep. `nodesRun` gives the nodes of a helper's body
 * that run when the helper runs. A chain read counts here by its name only.
 */
export const helperReach = (
  checker: ts.TypeChecker,
  nodesRun: (body: ts.Node) => ReadonlyArray<ts.Node> = runningUnder,
) => {
  const declarationsOf = (
    reference: ts.Expression,
  ): ReadonlyArray<ts.Declaration> => {
    const callee = ts.isPropertyAccessExpression(reference)
      ? reference.name
      : reference
    const symbol = checker.getSymbolAtLocation(callee)
    if (symbol === undefined) return []
    const target =
      (symbol.flags & ts.SymbolFlags.Alias) === 0
        ? symbol
        : checker.getAliasedSymbol(symbol)
    return (target.getDeclarations() ?? []).filter(isOwnCode)
  }

  /**
   * What the helpers a call reaches do, `depth` helpers deep. A write counts
   * only while `shouldCountWrites`: not once the path runs through an event
   * listener, where a read still counts.
   */
  const reachOfCall = (
    call: ts.CallExpression,
    depth: number,
    inside: ts.Node | undefined,
    shouldCountWrites: boolean,
  ): Reach | undefined => {
    if (depth > MAX_DEPTH) return undefined
    const reference = functionRunBy(call)
    const name = nameOf(reference)
    const declarations = declarationsOf(reference).filter(
      (declaration) =>
        inside === undefined ||
        declaration.getSourceFile() !== inside.getSourceFile() ||
        declaration.pos < inside.pos ||
        declaration.end > inside.end,
    )
    const bodies = declarations.flatMap((declaration) => {
      const body = bodyOf(declaration)
      return body === undefined ? [] : [body]
    })
    const reach = firstDefined(bodies, (body) =>
      reachOfBody(body, depth, shouldCountWrites),
    )
    return reach === undefined
      ? undefined
      : { kind: reach.kind, path: [name, ...reach.path] }
  }

  /** The first fetch or start among `nodes`, by itself or further down. */
  const reachAmong = (
    nodes: ReadonlyArray<ts.Node>,
    depth: number,
    shouldCountWrites: boolean,
  ): Reach | undefined => {
    if (nodes.some(isNewXmlHttpRequest)) {
      return { kind: 'fetches', path: ['new XMLHttpRequest'] }
    }
    const calls = nodes.filter(ts.isCallExpression)
    const direct = calls
      .map((call) => ({ call, kind: directWork(call) }))
      .find(
        (entry) =>
          entry.kind === 'fetches' ||
          (entry.kind !== undefined && shouldCountWrites),
      )
    if (direct?.kind !== undefined) {
      return { kind: direct.kind, path: [calleeName(direct.call)] }
    }
    return firstDefined(calls, (call) =>
      reachOfCall(call, depth + 1, undefined, shouldCountWrites),
    )
  }

  /**
   * The first fetch or start inside a helper's body: outside its event
   * listeners first, then the reads inside them.
   */
  const reachOfBody = (
    body: ts.Node,
    depth: number,
    shouldCountWrites: boolean,
  ): Reach | undefined => {
    const insideListeners = insideListenersUnder(body)
    const running = nodesRun(body)
    return (
      reachAmong(
        running.filter((node) => !insideListeners.has(node)),
        depth,
        shouldCountWrites,
      ) ??
      reachAmong(
        running.filter((node) => insideListeners.has(node)),
        depth,
        false,
      )
    )
  }
  return { reachOfCall }
}

/**
 * react.md "Never use useEffect for data fetching" (Must), tanstack-query.md
 * "TanStack Query owns all server and async state" (Default; its narrower ban
 * on fetching in a useEffect is Must), web3.md "Every write goes through the
 * transaction manager" and xstate.md "Never chain transactions with
 * useEffect" (Must): an effect that calls a helper of this repository which,
 * itself or through further helpers up to three deep, fetches, reads a chain
 * or ENS client, or starts a transaction. A request
 * sent with a method other than GET counts too: the TanStack Query page holds
 * the write path to the same no-effect rule. The plugins
 * no-effect-data-fetching and no-effect-transactions report the direct
 * calls they know by name; this rule reports a chain read written in the
 * effect that only its type makes known, and follows the helpers they cannot
 * see, where a read counts by its name. Functions the effect defines itself
 * are read in place, not followed, and a function handed to TanStack Query
 * as `queryFn` or `mutationFn` is not the effect's. A read inside an event
 * listener the effect registers counts; a write there runs on the event and
 * is left out.
 */
export const noEffectHelperIo = createRule({
  name: 'no-effect-helper-io',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Do not fetch data or start a transaction from an effect through a helper',
    },
    messages: {
      fetches:
        'This call fetches data from an effect ({{path}}). Read the data through TanStack Query (useQuery, useQueries, useSuspenseQuery) instead; from an event listener, invalidate the query or set state that its key holds.',
      sendsRequest:
        'This call sends a network request from an effect ({{path}}). Read server state through TanStack Query, and send writes through useMutation from the user action.',
      startsWrite:
        "This call starts a transaction from an effect ({{path}}). Start writes from the user action, and run dependent steps in an XState machine or the app's step runner, each advancing only when the previous one is confirmed.",
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    const { reachOfCall } = helperReach(checker)
    const isTypedRead = typedChainRead(checker)

    const isEffect = (callee: TSESTree.Expression): boolean =>
      (callee.type === 'Identifier' && EFFECT_HOOKS.has(callee.name)) ||
      (callee.type === 'MemberExpression' &&
        callee.object.type === 'Identifier' &&
        callee.object.name === 'React' &&
        callee.property.type === 'Identifier' &&
        EFFECT_HOOKS.has(callee.property.name))

    return {
      CallExpression(node) {
        const [callback] = node.arguments
        if (
          !isEffect(node.callee) ||
          callback === undefined ||
          (callback.type !== 'ArrowFunctionExpression' &&
            callback.type !== 'FunctionExpression')
        ) {
          return
        }
        const effect = services.esTreeNodeToTSNodeMap.get(callback)
        const insideListeners = insideListenersUnder(effect)
        for (const call of callsUnder(effect)) {
          if (directWork(call) !== undefined) continue
          const reach: Reach | undefined = isTypedRead(call)
            ? { kind: 'fetches', path: [calleeName(call)] }
            : reachOfCall(call, 1, effect, !insideListeners.has(call))
          if (reach !== undefined) {
            context.report({
              node: services.tsNodeToESTreeNodeMap.get(call),
              messageId: reach.kind,
              data: { path: reach.path.join(' > ') },
            })
          }
        }
      },
    }
  },
})
