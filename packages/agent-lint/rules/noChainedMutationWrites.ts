import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match } from 'ts-pattern'
import ts from 'typescript'
import {
  calleeName,
  descendants,
  enclosingFunction,
  isAbsent,
  isFunction,
  withoutWrappers,
} from './ast.ts'
import { createRule } from './create.ts'
import { directWork, helperReach, isDirectRead } from './noEffectHelperIo.ts'

const MUTATION_METHODS: ReadonlySet<string> = new Set(['mutate', 'mutateAsync'])

/** The method whose promise a chain awaits: `mutate` returns nothing. */
const AWAITED_METHODS: ReadonlySet<string> = new Set(['mutateAsync'])

/** The callbacks that run once a mutation has settled, success first. */
const SETTLED_CALLBACKS: ReadonlySet<string> = new Set([
  'onSuccess',
  'onSettled',
])

/** Options whose function TanStack Query runs, not the code around them. */
const QUERY_FUNCTION_KEYS: ReadonlySet<string> = new Set([
  'queryFn',
  'mutationFn',
])

const isHookName = (name: string): boolean => /^use[A-Z0-9]/u.test(name)

/** The expression inside parentheses, `as`, `satisfies` and `!`. */
const unwrapped = (expression: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(expression) ||
  ts.isAsExpression(expression) ||
  ts.isSatisfiesExpression(expression) ||
  ts.isNonNullExpression(expression)
    ? unwrapped(expression.expression)
    : expression

const isFunctionValue = (
  node: ts.Node,
): node is ts.ArrowFunction | ts.FunctionExpression =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node)

const isQueryFunction = (node: ts.Node): boolean =>
  ts.isPropertyAssignment(node) &&
  ts.isIdentifier(node.name) &&
  QUERY_FUNCTION_KEYS.has(node.name.text)

/** Every node under `node`, nested functions included, except a function TanStack Query runs. */
const nodesUnder = (node: ts.Node): ReadonlyArray<ts.Node> =>
  node
    .getChildren()
    .flatMap((child) =>
      isQueryFunction(child) ? [] : [child, ...nodesUnder(child)],
    )

/** The nodes of a body that can start a write: reads and requests left out. */
const writingNodesUnder = (node: ts.Node): ReadonlyArray<ts.Node> =>
  nodesUnder(node).filter((descendant) => !isDirectRead(descendant))

/** Code of this repository: not a declaration file and not an installed package. */
const isOwnCode = (declaration: ts.Declaration): boolean => {
  const file = declaration.getSourceFile()
  return !file.isDeclarationFile && !file.fileName.includes('/node_modules/')
}

/** The function a declaration holds: its body, or the function a variable or property is set to. */
const functionOfDeclaration = (
  declaration: ts.Declaration,
): ts.Node | undefined => {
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
    const value = unwrapped(declaration.initializer)
    return isFunctionValue(value) ? value : undefined
  }
  return undefined
}

/** The expressions a function returns, written in its own body; undefined for a bare `return`. */
const returnedUnder = (
  node: ts.Node,
): ReadonlyArray<ts.Expression | undefined> =>
  node.getChildren().flatMap((child) => {
    if (ts.isFunctionLike(child)) return []
    return ts.isReturnStatement(child)
      ? [child.expression]
      : returnedUnder(child)
  })

const returnedBy = (body: ts.Node): ReadonlyArray<ts.Expression | undefined> =>
  isFunctionValue(body) && !ts.isBlock(body.body)
    ? [body.body]
    : returnedUnder(isFunctionValue(body) ? body.body : body)

/** `node` when it is a `useMutation(…)` call. */
const mutationHookCall = (node: ts.Node): ts.CallExpression | undefined =>
  ts.isCallExpression(node) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === 'useMutation'
    ? node
    : undefined

/** Where the code reads a mutation from: `useMutation(…)`, or our own hook's call. */
type MutationSource = ts.Expression

/**
 * Which mutations start a write, read with `checker`: a `useMutation` whose
 * `mutationFn`, in place or by reference, starts a transaction itself or
 * through helpers of this repository up to three deep, or our own hook whose
 * every return is such a `useMutation`. What cannot be followed does not write.
 */
const writingMutations = (checker: ts.TypeChecker) => {
  const { reachOfCall } = helperReach(checker, writingNodesUnder)

  const declarationsOfSymbol = (
    symbol: ts.Symbol | undefined,
  ): ReadonlyArray<ts.Declaration> => {
    if (symbol === undefined) return []
    const target =
      (symbol.flags & ts.SymbolFlags.Alias) === 0
        ? symbol
        : checker.getAliasedSymbol(symbol)
    return (target.getDeclarations() ?? []).filter(isOwnCode)
  }

  const declarationsOf = (reference: ts.Node): ReadonlyArray<ts.Declaration> =>
    declarationsOfSymbol(checker.getSymbolAtLocation(reference))

  const startsWrite = (body: ts.Node): boolean => {
    const calls = writingNodesUnder(body).filter(ts.isCallExpression)
    return (
      calls.some((call) => directWork(call) === 'startsWrite') ||
      calls.some(
        (call) => reachOfCall(call, 1, undefined, true)?.kind === 'startsWrite',
      )
    )
  }

  /** The functions a reference names: `save`, or `setRecords` of `service.setRecords`. */
  const referencedFunctions = (
    declarations: ReadonlyArray<ts.Declaration>,
  ): ReadonlyArray<ts.Node> =>
    declarations.flatMap((declaration) => {
      const body = functionOfDeclaration(declaration)
      return body === undefined ? [] : [body]
    })

  const mutationFunctions = (
    options: ts.ObjectLiteralExpression,
  ): ReadonlyArray<ts.Node> =>
    options.properties.flatMap((property) => {
      if (
        property.name === undefined ||
        !ts.isIdentifier(property.name) ||
        property.name.text !== 'mutationFn'
      ) {
        return []
      }
      if (ts.isMethodDeclaration(property)) {
        return property.body === undefined ? [] : [property.body]
      }
      if (ts.isShorthandPropertyAssignment(property)) {
        return referencedFunctions(
          declarationsOfSymbol(
            checker.getShorthandAssignmentValueSymbol(property),
          ),
        )
      }
      if (!ts.isPropertyAssignment(property)) return []
      const value = unwrapped(property.initializer)
      if (isFunctionValue(value)) return [value]
      const reference = ts.isPropertyAccessExpression(value)
        ? value.name
        : value
      return referencedFunctions(declarationsOf(reference))
    })

  const isWritingUseMutation = (call: ts.CallExpression): boolean => {
    const [options] = call.arguments
    const literal = options === undefined ? undefined : unwrapped(options)
    return (
      literal !== undefined &&
      ts.isObjectLiteralExpression(literal) &&
      mutationFunctions(literal).some(startsWrite)
    )
  }

  /** The `useMutation` call an expression a hook returns is, or names. */
  const mutationHookCallOf = (
    expression: ts.Expression | undefined,
  ): ts.CallExpression | undefined => {
    const value = expression === undefined ? undefined : unwrapped(expression)
    if (value === undefined) return undefined
    if (!ts.isIdentifier(value)) return mutationHookCall(value)
    return declarationsOf(value)
      .flatMap((declaration) => {
        const call =
          ts.isVariableDeclaration(declaration) &&
          declaration.initializer !== undefined
            ? mutationHookCall(unwrapped(declaration.initializer))
            : undefined
        return call === undefined ? [] : [call]
      })
      .at(0)
  }

  const isWritingHook = (body: ts.Node): boolean => {
    const returned = returnedBy(body)
    return (
      returned.length > 0 &&
      returned.every((expression) => {
        const call = mutationHookCallOf(expression)
        return call !== undefined && isWritingUseMutation(call)
      })
    )
  }

  const isWritingSource = (source: MutationSource): boolean => {
    const value = unwrapped(source)
    if (!ts.isCallExpression(value)) return false
    if (mutationHookCall(value) !== undefined)
      return isWritingUseMutation(value)
    return (
      ts.isIdentifier(value.expression) &&
      isHookName(value.expression.text) &&
      referencedFunctions(declarationsOf(value.expression)).some(isWritingHook)
    )
  }

  return { isWritingSource, isWritingUseMutation, declarationsOf }
}

type MutationCall = {
  readonly method: string
  readonly source: MutationSource
}

const bindingName = (element: ts.BindingElement): string | undefined => {
  const name = element.propertyName ?? element.name
  return ts.isIdentifier(name) ? name.text : undefined
}

/**
 * no-chained-writes (web3.md "Every write goes through the transaction
 * manager", Must): in components and use* hooks, a mutation whose function
 * starts a write is a write too. Reported: a writing mutation's mutate or
 * mutateAsync call, or a transaction start, in a statement after one that
 * awaits a writing mutation's mutateAsync, and a writing mutation's call in
 * the onSuccess or onSettled of a writing mutation. As in the plugin
 * no-chained-writes, the two branches of one if count as one statement, a
 * first write in a part that then leaves the function pairs with none, and a
 * call inside a nested function belongs to that function. A start the plugin
 * already reports is left to it.
 */
export const noChainedMutationWrites = createRule({
  name: 'no-chained-mutation-writes',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Do not chain a write after a mutation that writes, in a component or hook',
    },
    messages: {
      chained:
        "Send dependent writes as one atomic batch where the wallet supports it (`getAtomicBatchSupport`, then one `transactionManager.startTransaction` with an `eoa-batch` request); otherwise run them as ordered steps that each start one write and advance on its confirmation: the Explorer's `TransactionModal` steps (a `Transaction`'s `onStart` starts the write, its `onDone` advances) or an XState machine.",
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    const keys = context.sourceCode.visitorKeys
    const mutations = writingMutations(checker)

    /** The mutation a call is made on, by its method: `approve.mutateAsync()`, or a destructured `mutateAsync`. */
    const mutationCallOf = (
      call: TSESTree.CallExpression,
    ): MutationCall | undefined => {
      const callee = call.callee
      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        callee.property.type === 'Identifier' &&
        MUTATION_METHODS.has(callee.property.name) &&
        callee.object.type === 'Identifier'
      ) {
        const method = callee.property.name
        const source = mutations
          .declarationsOf(services.esTreeNodeToTSNodeMap.get(callee.object))
          .flatMap((declaration) =>
            ts.isVariableDeclaration(declaration) &&
            ts.isIdentifier(declaration.name) &&
            declaration.initializer !== undefined
              ? [declaration.initializer]
              : [],
          )
          .at(0)
        return source === undefined ? undefined : { method, source }
      }
      if (callee.type !== 'Identifier') return undefined
      return mutations
        .declarationsOf(services.esTreeNodeToTSNodeMap.get(callee))
        .flatMap((declaration) => {
          if (!ts.isBindingElement(declaration)) return []
          const method = bindingName(declaration)
          const pattern = declaration.parent
          const declarator = pattern.parent
          return method !== undefined &&
            MUTATION_METHODS.has(method) &&
            ts.isObjectBindingPattern(pattern) &&
            ts.isVariableDeclaration(declarator) &&
            declarator.initializer !== undefined
            ? [{ method, source: declarator.initializer }]
            : []
        })
        .at(0)
    }

    const isWritingMutationCall = (
      node: TSESTree.Node,
      methods: ReadonlySet<string> = MUTATION_METHODS,
    ): boolean => {
      if (node.type !== 'CallExpression') return false
      const mutation = mutationCallOf(node)
      return (
        mutation !== undefined &&
        methods.has(mutation.method) &&
        mutations.isWritingSource(mutation.source)
      )
    }

    const isStart = (node: TSESTree.Node): boolean =>
      node.type === 'CallExpression' &&
      directWork(services.esTreeNodeToTSNodeMap.get(node)) === 'startsWrite'

    /** The nodes a statement runs itself: none of a function it declares or holds. */
    const ownNodes = (
      statement: TSESTree.Node,
    ): ReadonlyArray<TSESTree.Node> =>
      isFunction(statement) ? [] : descendants(statement, keys, isFunction)

    const leaves = (node: TSESTree.Node | undefined): boolean =>
      node?.type === 'ReturnStatement' || node?.type === 'ThrowStatement'

    /** A return or throw, or a block or case that ends in one. */
    const isLeaving = (node: TSESTree.Node): boolean =>
      leaves(node) ||
      (node.type === 'BlockStatement' && leaves(node.body.at(-1))) ||
      (node.type === 'SwitchCase' && leaves(node.consequent.at(-1)))

    /** Whether `node` sits in a part of `statement`, itself included, that then leaves the function. */
    const leavesWithin = (
      node: TSESTree.Node,
      statement: TSESTree.Node,
    ): boolean => {
      const parent = node.parent
      if (isAbsent(parent)) return false
      return (
        isLeaving(parent) ||
        (parent !== statement && leavesWithin(parent, statement))
      )
    }

    /** The statements that run before `node` in each block around it, up to its own function. */
    const earlierStatements = (
      node: TSESTree.Node,
    ): ReadonlyArray<TSESTree.Node> => {
      const parent = node.parent
      if (isAbsent(parent) || isFunction(parent)) return []
      const before = match(parent)
        .with({ type: AST_NODE_TYPES.BlockStatement }, (block) =>
          block.body.filter((statement) => statement.range[1] <= node.range[0]),
        )
        .otherwise(() => [])
      return [...before, ...earlierStatements(parent)]
    }

    /** Whether a statement before `node` writes, by `isFirstWrite`, and goes on to what follows. */
    const followsWrite = (
      node: TSESTree.Node,
      isFirstWrite: (candidate: TSESTree.Node) => boolean,
    ): boolean =>
      earlierStatements(node).some((statement) =>
        ownNodes(statement).some(
          (candidate) =>
            isFirstWrite(candidate) && !leavesWithin(candidate, statement),
        ),
      )

    const isAwaitedWritingMutation = (node: TSESTree.Node): boolean =>
      node.type === 'AwaitExpression' &&
      isWritingMutationCall(withoutWrappers(node.argument), AWAITED_METHODS)

    const isInsideOnSuccess = (node: TSESTree.Node): boolean => {
      const parent = node.parent
      if (isAbsent(parent)) return false
      const isOnSuccess =
        parent.type === 'Property' &&
        parent.value === node &&
        !parent.computed &&
        parent.key.type === 'Identifier' &&
        parent.key.name === 'onSuccess'
      return isOnSuccess || isInsideOnSuccess(parent)
    }

    /** A start the plugin no-chained-writes reports: inside an onSuccess, or after another start. */
    const pluginReports = (start: TSESTree.Node): boolean =>
      isInsideOnSuccess(start) || followsWrite(start, isStart)

    /** The mutation whose onSuccess or onSettled the function around `call` is, when it writes. */
    const isInSettledCallbackOfWrite = (
      call: TSESTree.CallExpression,
    ): boolean => {
      const callback = enclosingFunction(call)
      const property = callback?.parent
      if (
        property?.type !== 'Property' ||
        property.value !== callback ||
        property.computed ||
        property.key.type !== 'Identifier' ||
        !SETTLED_CALLBACKS.has(property.key.name)
      ) {
        return false
      }
      const options = property.parent
      const owner = options.parent
      if (
        options.type !== 'ObjectExpression' ||
        owner?.type !== 'CallExpression'
      )
        return false
      const [first, second] = owner.arguments
      if (first === options && calleeName(owner.callee) === 'useMutation') {
        return mutations.isWritingUseMutation(
          services.esTreeNodeToTSNodeMap.get(owner),
        )
      }
      return second === options && isWritingMutationCall(owner)
    }

    return {
      CallExpression(node) {
        const isMutation = isWritingMutationCall(node)
        const isChained =
          (isMutation || (isStart(node) && !pluginReports(node))) &&
          followsWrite(node, isAwaitedWritingMutation)
        if (isChained || (isMutation && isInSettledCallbackOfWrite(node))) {
          context.report({ node, messageId: 'chained' })
        }
      },
    }
  },
})
