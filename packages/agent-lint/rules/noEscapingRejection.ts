import { dirname, join } from 'node:path'
import {
  ESLintUtils,
  type ParserServicesWithTypeInformation,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import ts from 'typescript'
import {
  calleeName,
  enclosingFunction,
  type FunctionNode,
  isAbsent,
  isFunction,
  namingNode,
} from './ast.ts'
import { createRule } from './create.ts'
import { isLibraryCallbackPosition } from './libraryCallbacks.ts'
import { isResultType } from './neverthrowTypes.ts'

/** What every check reads: the file's scopes and the type checker. */
type Tools = {
  readonly sourceCode: Readonly<TSESLint.SourceCode>
  readonly services: ParserServicesWithTypeInformation
  readonly checker: ts.TypeChecker
}

/** The helpers that turn a throw or a rejection into a Result. */
const CONVERSION_HELPERS: ReadonlySet<string> = new Set([
  'fromPromise',
  'fromAsyncThrowable',
  'fromThrowable',
  'fromThrowableV2',
  'fromSync',
  'intoDbResult',
])

const DRIZZLE = 'drizzle-orm'
const DRIZZLE_LABEL = 'a Drizzle query'
const WAGMI_LABEL = 'a wagmi action'
const RESPONSE_JSON_LABEL = 'Response.json'
const CLIPBOARD_LABEL = 'the clipboard'

/**
 * Sources reported only where the file throws their rejection away: wagmi
 * actions, body reads and clipboard calls mostly sit in code whose contract is
 * to reject to a caller, where lifting the one call would mean rebuilding it.
 */
const REPORTED_WHERE_DROPPED: ReadonlySet<string> = new Set([
  WAGMI_LABEL,
  RESPONSE_JSON_LABEL,
  CLIPBOARD_LABEL,
])

/** Libraries whose promise-returning calls reject on failure. */
const REJECTING_LIBRARIES: ReadonlyArray<{
  readonly name: string
  readonly label: string
}> = [
  { name: 'viem', label: 'a viem action' },
  { name: '@ensdomains/ensjs', label: 'an ENSjs action' },
  { name: DRIZZLE, label: DRIZZLE_LABEL },
  { name: '@wagmi/core', label: WAGMI_LABEL },
]

/** Platform types whose promise-returning methods reject, and which methods. */
const REJECTING_METHODS: ReadonlyArray<{
  readonly type: string
  readonly methods: ReadonlySet<string> | 'every'
  readonly label: string
}> = [
  { type: 'Response', methods: new Set(['json']), label: RESPONSE_JSON_LABEL },
  { type: 'Clipboard', methods: 'every', label: CLIPBOARD_LABEL },
]

const isPropertyNamed = (
  node: TSESTree.Node,
  names: ReadonlySet<string>,
): node is TSESTree.MemberExpression =>
  node.type === 'MemberExpression' &&
  !node.computed &&
  node.property.type === 'Identifier' &&
  names.has(node.property.name)

const isArgumentOf = (
  node: TSESTree.Node,
  parent: TSESTree.Node | undefined,
): parent is TSESTree.CallExpression =>
  parent?.type === 'CallExpression' &&
  parent.arguments.some((argument) => argument === node)

const isConversionArgument = (node: TSESTree.Node): boolean => {
  const parent = node.parent
  if (!isArgumentOf(node, parent)) return false
  const name = calleeName(parent.callee)
  return name !== undefined && CONVERSION_HELPERS.has(name)
}

const CHAINED = new Set(['then', 'finally'])
const CAUGHT = new Set(['catch'])
const SETTLED = new Set(['allSettled'])

/** A further place, besides the ones that catch, where a rejection may go. */
type Sink = (node: TSESTree.Node) => boolean

const NO_SINK: Sink = () => false

/** How far a rejection is followed through calls and returns before giving up. */
const MAXIMUM_DEPTH = 8

/** `promise.catch(handler)` handles a rejection. */
const isCaughtByChain = (node: TSESTree.Node): boolean => {
  const parent = node.parent
  return (
    !isAbsent(parent) &&
    isPropertyNamed(parent, CAUGHT) &&
    parent.object === node &&
    parent.parent?.type === 'CallExpression' &&
    parent.parent.callee === parent
  )
}

/** `Promise.allSettled(promises)` turns every rejection into a value. */
const isSettledArgument = (node: TSESTree.Node): boolean => {
  const parent = node.parent
  return (
    isArgumentOf(node, parent) &&
    isPropertyNamed(parent.callee, SETTLED) &&
    parent.callee.object.type === 'Identifier' &&
    parent.callee.object.name === 'Promise'
  )
}

/** `node` sits in the block of a `try` that has a `catch`, inside its own function. */
const isInsideTryBlock = (
  node: TSESTree.Node,
  parent: TSESTree.Node | null | undefined,
): boolean => {
  if (isAbsent(parent) || isFunction(parent)) return false
  if (
    parent.type === 'TryStatement' &&
    parent.block === node &&
    parent.handler !== null
  ) {
    return true
  }
  return isInsideTryBlock(parent, parent.parent)
}

/** `await promise` in the block of a `try` with a `catch`. */
const isAwaitedInTry = (node: TSESTree.Node): boolean => {
  const parent = node.parent
  return (
    parent?.type === 'AwaitExpression' &&
    isInsideTryBlock(parent, parent.parent)
  )
}

/**
 * Where a rejection of `node` goes next: the call of a function, the `.then`
 * or `.finally` chained on a promise, the array a promise is listed in, a call
 * that takes the function or promise as an argument (`ids.map(load)`,
 * `Promise.all(promises)`, a deadline wrapper), and the function that awaits
 * or returns it.
 */
const carrierOf = (node: TSESTree.Node): TSESTree.Node | undefined => {
  const parent = node.parent
  if (isAbsent(parent)) return undefined
  if (parent.type === 'CallExpression' || parent.type === 'ArrayExpression') {
    return parent
  }
  if (parent.type === 'AwaitExpression' || parent.type === 'ReturnStatement') {
    return enclosingFunction(parent)
  }
  if (parent.type === 'ArrowFunctionExpression' && parent.body === node) {
    return parent
  }
  return isPropertyNamed(parent, CHAINED) &&
    parent.object === node &&
    parent.parent?.type === 'CallExpression' &&
    parent.parent.callee === parent
    ? parent.parent
    : undefined
}

/**
 * A rejection of `node` (a function, a name for one, or a promise) is caught
 * where it ends up: in a conversion helper, a `.catch`, `Promise.allSettled`,
 * a library that expects a throw, or an `await` in a `try` with a `catch`. It
 * is followed through the calls and functions that carry it, within the file:
 * `fromPromise(Promise.all(ids.map(load)), toError)`.
 */
const isCaughtPosition = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  node: TSESTree.Node,
  sink: Sink,
  depth: number,
): boolean => {
  if (depth > MAXIMUM_DEPTH) return false
  if (
    isConversionArgument(node) ||
    isCaughtByChain(node) ||
    isSettledArgument(node) ||
    isAwaitedInTry(node) ||
    isLibraryCallbackPosition(sourceCode, node) ||
    sink(node)
  ) {
    return true
  }
  const carrier = carrierOf(node)
  if (carrier === undefined) return false
  return isFunction(carrier)
    ? isCaughtFunction(sourceCode, carrier, sink, depth + 1)
    : isCaughtPosition(sourceCode, carrier, sink, depth + 1)
}

/** `(async () => …)()`: the function is called where it is written. */
const isImmediatelyCalled = (functionNode: FunctionNode): boolean =>
  functionNode.parent?.type === 'CallExpression' &&
  functionNode.parent.callee === functionNode

/** The value of `node` is thrown away: a statement of its own, or `void`. */
const isDiscarded = (node: TSESTree.Node): boolean => {
  const parent = node.parent
  return (
    (parent?.type === 'ExpressionStatement' && parent.expression === node) ||
    (parent?.type === 'UnaryExpression' &&
      parent.operator === 'void' &&
      parent.argument === node)
  )
}

const FOR_EACH = new Set(['forEach'])

/** `items.forEach(callback)` throws away what the callback returns. */
const isForEachArgument = (node: TSESTree.Node): boolean => {
  const parent = node.parent
  return isArgumentOf(node, parent) && isPropertyNamed(parent.callee, FOR_EACH)
}

/**
 * From a call of the function inside itself, the expression its promise
 * becomes: out of a branch of `?:` and out of `&&`, `||`, `??`.
 */
const branchRoot = (node: TSESTree.Node): TSESTree.Node => {
  const parent = node.parent
  if (isAbsent(parent)) return node
  if (parent.type === 'CallExpression' && parent.callee === node) {
    return branchRoot(parent)
  }
  if (
    (parent.type === 'ConditionalExpression' && parent.test !== node) ||
    parent.type === 'LogicalExpression'
  ) {
    return branchRoot(parent)
  }
  return node
}

/** Every use of the name `named` declares, its own declaration aside. */
const usesOfName = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  named: TSESTree.FunctionDeclaration | TSESTree.VariableDeclarator | undefined,
): ReadonlyArray<TSESLint.Scope.Reference> => {
  if (named === undefined) return []
  // A function declaration also declares its parameters: keep its own name.
  return sourceCode
    .getDeclaredVariables(named)
    .filter((variable) =>
      variable.defs.some((definition) => definition.name === named.id),
    )
    .flatMap((variable) => variable.references)
    .filter(
      (reference) => reference.init !== true && reference.isValueReference,
    )
}

/** Every use of the function's name in the file, its own declaration aside. */
const usesOf = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  functionNode: FunctionNode,
): ReadonlyArray<TSESLint.Scope.Reference> =>
  usesOfName(sourceCode, namingNode(functionNode))

/** `node` lies inside `container`'s own text. */
const isWithin = (node: TSESTree.Node, container: TSESTree.Node): boolean =>
  container.range[0] <= node.range[0] && node.range[1] <= container.range[1]

/**
 * `functionNode` written in place sits where a rejection is caught, or every
 * use of its name does: one caller that lets the rejection through is enough
 * to report it. Its own declaration and a use in a type are not uses. A call
 * of itself counts when its promise flows back into its own promise (awaited,
 * returned, or handed to something that is). A function called where it is
 * written, with no name and its value kept, runs as part of the function
 * around it, as an await in it does. A generator leaves the sink behind:
 * drizzle.md's exemption ends where a path enters a generator.
 */
function isCaughtFunction(
  sourceCode: Readonly<TSESLint.SourceCode>,
  functionNode: FunctionNode,
  sink: Sink,
  depth: number,
): boolean {
  const ownSink = functionNode.generator ? NO_SINK : sink
  if (isCaughtPosition(sourceCode, functionNode, ownSink, depth)) return true
  if (namingNode(functionNode) === undefined) {
    const around = enclosingFunction(functionNode)
    return (
      isImmediatelyCalled(functionNode) &&
      !isDiscarded(functionNode.parent) &&
      around !== undefined &&
      isCaughtFunction(sourceCode, around, ownSink, depth + 1)
    )
  }
  const uses = usesOf(sourceCode, functionNode)
  const outside = uses.filter(
    (reference) => !isWithin(reference.identifier, functionNode),
  )
  const ownPromise: Sink = (node) => node === functionNode || ownSink(node)
  return (
    outside.length > 0 &&
    outside.every((reference) =>
      isCaughtPosition(sourceCode, reference.identifier, ownSink, depth),
    ) &&
    uses
      .filter((reference) => isWithin(reference.identifier, functionNode))
      .every((reference) =>
        isCaughtPosition(
          sourceCode,
          branchRoot(reference.identifier),
          ownPromise,
          depth,
        ),
      )
  )
}

/**
 * The promise of `functionNode` is thrown away for certain: it is a
 * `forEach` callback, it is called where it is written and the value of the
 * call is thrown away, or a use of its name is.
 */
const isDropped = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  functionNode: FunctionNode,
): boolean => {
  if (isForEachArgument(functionNode)) return true
  if (isImmediatelyCalled(functionNode)) return isDiscarded(functionNode.parent)
  return usesOf(sourceCode, functionNode).some((reference) => {
    const use = reference.identifier
    const parent = use.parent
    return (
      isForEachArgument(use) ||
      (parent?.type === 'CallExpression' &&
        parent.callee === use &&
        isDiscarded(parent))
    )
  })
}

/**
 * `<button onClick={handler}>`: React throws away what a DOM element's event
 * handler returns. A component of ours may await its `on…` prop, so it is not read.
 */
const isEventHandlerProp = (node: TSESTree.Node): boolean => {
  const attribute = node.parent?.parent
  const element = attribute?.parent
  return (
    node.parent?.type === 'JSXExpressionContainer' &&
    attribute?.type === 'JSXAttribute' &&
    attribute.name.type === 'JSXIdentifier' &&
    /^on[A-Z]/u.test(attribute.name.name) &&
    element?.type === 'JSXOpeningElement' &&
    element.name.type === 'JSXIdentifier' &&
    /^[a-z]/u.test(element.name.name)
  )
}

const COMBINATORS = new Set(['all', 'any', 'race'])

/** A call whose value carries `node`: `useCallback(handler, deps)`, `Promise.all(promises)`. */
const isPassingOn = (
  call: TSESTree.CallExpression,
  node: TSESTree.Node,
): boolean =>
  (calleeName(call.callee) === 'useCallback' && call.arguments[0] === node) ||
  (isPropertyNamed(call.callee, COMBINATORS) &&
    call.callee.object.type === 'Identifier' &&
    call.callee.object.name === 'Promise')

/** The variable `node` initialises, if any. */
const declaratorOf = (
  node: TSESTree.Node,
): TSESTree.VariableDeclarator | undefined =>
  node.parent?.type === 'VariableDeclarator' && node.parent.init === node
    ? node.parent
    : undefined

/**
 * A rejection of `node` (a promise, a function, or a name for one) reaches a
 * place in the file that throws it away: a call left as a statement or under
 * `void`, a forEach callback or a JSX event handler. It is followed outward
 * through awaits, returns, `.then`, the calls of a function and the uses of
 * the name it is bound to, and stops where it is caught.
 */
const isDroppedRejection = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  node: TSESTree.Node,
  depth: number,
): boolean => {
  if (depth > MAXIMUM_DEPTH) return false
  if (
    isDiscarded(node) ||
    isForEachArgument(node) ||
    isEventHandlerProp(node)
  ) {
    return true
  }
  if (
    isConversionArgument(node) ||
    isCaughtByChain(node) ||
    isSettledArgument(node) ||
    isAwaitedInTry(node) ||
    isLibraryCallbackPosition(sourceCode, node)
  ) {
    return false
  }
  const named = isFunction(node) ? namingNode(node) : declaratorOf(node)
  if (
    usesOfName(sourceCode, named).some((reference) =>
      isDroppedRejection(sourceCode, reference.identifier, depth + 1),
    )
  ) {
    return true
  }
  const parent = node.parent
  if (
    parent?.type === 'CallExpression' &&
    parent.callee !== node &&
    !isPassingOn(parent, node)
  ) {
    return false
  }
  const carrier = carrierOf(node)
  return (
    carrier !== undefined && isDroppedRejection(sourceCode, carrier, depth + 1)
  )
}

/** The `declare module '…'` block that holds `node`, if any. */
const ambientModuleOf = (node: ts.Node | undefined): string | undefined => {
  if (node === undefined) return undefined
  if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
    return node.name.text
  }
  return ambientModuleOf(node.parent)
}

/** `declaration` belongs to the package `name`: its installed files or an ambient module of it. */
const isFromLibrary = (
  declaration: ts.Declaration | undefined,
  name: string,
): boolean => {
  if (declaration === undefined) return false
  if (declaration.getSourceFile().fileName.includes(`/node_modules/${name}/`)) {
    return true
  }
  const ambient = ambientModuleOf(declaration)
  return (
    ambient !== undefined &&
    (ambient === name || ambient.startsWith(`${name}/`))
  )
}

const declaredName = (
  declaration: ts.Declaration | undefined,
): string | undefined =>
  declaration === undefined
    ? undefined
    : ts.getNameOfDeclaration(declaration)?.getText()

/** The global fetch, or a binding's: declared by a library, named fetch. */
const isFetch = (declaration: ts.Declaration | undefined): boolean => {
  const file = declaration?.getSourceFile()
  return (
    file?.isDeclarationFile === true &&
    file.fileName.includes('/node_modules/') &&
    declaredName(declaration) === 'fetch'
  )
}

/** A function typed as fetch keeps fetch's contract, which is to reject. */
const isFetchStandIn = (tools: Tools, functionNode: FunctionNode): boolean => {
  const typeScriptNode = tools.services.esTreeNodeToTSNodeMap.get(functionNode)
  if (
    !ts.isArrowFunction(typeScriptNode) &&
    !ts.isFunctionExpression(typeScriptNode)
  ) {
    return false
  }
  const contextual = tools.checker.getContextualType(typeScriptNode)
  return (contextual?.getCallSignatures() ?? []).some((signature) =>
    isFetch(signature.declaration),
  )
}

/**
 * A function around `node` hands its rejection to code that catches or
 * expects it. The walk goes outward through the functions around it, but not
 * past the innermost one when that one's promise is thrown away: there the
 * rejection is lost, whatever the code around it does.
 */
const isInsideCaughtFunction = (
  tools: Tools,
  node: TSESTree.Node | null | undefined,
  sink: Sink,
  isInnermost: boolean,
): boolean => {
  if (isAbsent(node)) return false
  if (!isFunction(node)) {
    return isInsideCaughtFunction(tools, node.parent, sink, isInnermost)
  }
  if (
    isCaughtFunction(tools.sourceCode, node, sink, 0) ||
    isFetchStandIn(tools, node)
  ) {
    return true
  }
  if (isInnermost && isDropped(tools.sourceCode, node)) return false
  return isInsideCaughtFunction(
    tools,
    node.parent,
    node.generator ? NO_SINK : sink,
    false,
  )
}

/** `fetch(url).then(read)` rejects when fetch does. */
const unwrapAwaited = (node: TSESTree.Expression): TSESTree.Expression => {
  if (
    node.type === 'TSAsExpression' ||
    node.type === 'TSNonNullExpression' ||
    node.type === 'ChainExpression'
  ) {
    return unwrapAwaited(node.expression)
  }
  if (
    node.type === 'CallExpression' &&
    isPropertyNamed(node.callee, CHAINED) &&
    node.arguments.length <= 1
  ) {
    return unwrapAwaited(node.callee.object)
  }
  return node
}

/** The platform's own type `name`, as its declaration files declare it. */
const isPlatformType = (type: ts.Type, name: string): boolean => {
  const symbol = type.getNonNullableType().getSymbol()
  const declarations = symbol?.getDeclarations() ?? []
  return (
    symbol?.getName() === name &&
    declarations.length > 0 &&
    declarations.every(
      (declaration) => declaration.getSourceFile().isDeclarationFile,
    )
  )
}

/**
 * `(await fetch(url)).json()`: the await of the response already carries the
 * finding, so the body read on it is not reported a second time.
 */
const readsAwaitedSource = (
  tools: Tools,
  receiver: TSESTree.Expression,
): boolean => {
  const inner = unwrapAwaited(receiver)
  return (
    inner.type === 'AwaitExpression' &&
    rejectingSource(tools, unwrapAwaited(inner.argument)) !== undefined
  )
}

/** `response.json()` or `navigator.clipboard.writeText(text)`, labelled, or undefined. */
const rejectingMethod = (
  tools: Tools,
  callee: TSESTree.Expression,
): string | undefined => {
  if (
    callee.type !== 'MemberExpression' ||
    callee.computed ||
    callee.property.type !== 'Identifier'
  ) {
    return undefined
  }
  const method = callee.property.name
  const receiverType = tools.services.getTypeAtLocation(callee.object)
  const platform = REJECTING_METHODS.find(
    ({ type, methods }) =>
      (methods === 'every' || methods.has(method)) &&
      isPlatformType(receiverType, type),
  )
  return platform === undefined || readsAwaitedSource(tools, callee.object)
    ? undefined
    : platform.label
}

/** What can reject in `node`, labelled for the message, or undefined. */
function rejectingSource(
  tools: Tools,
  node: TSESTree.Expression,
): string | undefined {
  const type = tools.services.getTypeAtLocation(node)
  if (type.getProperty('then') === undefined) return undefined
  if (node.type === 'CallExpression') {
    const declaration = tools.checker.getResolvedSignature(
      tools.services.esTreeNodeToTSNodeMap.get(node),
    )?.declaration
    if (isFetch(declaration)) return 'fetch'
    const library = REJECTING_LIBRARIES.find(({ name }) =>
      isFromLibrary(declaration, name),
    )
    if (library !== undefined) return library.label
    const method = rejectingMethod(tools, node.callee)
    if (method !== undefined) return method
  }
  const isDrizzleBuilder = (type.getSymbol()?.getDeclarations() ?? []).some(
    (declaration) => isFromLibrary(declaration, DRIZZLE),
  )
  return isDrizzleBuilder ? DRIZZLE_LABEL : undefined
}

/** The folder of the nearest package.json above `file`. */
const packageOf = (file: string): string | undefined => {
  const directory = dirname(file)
  if (directory === file) return undefined
  return ts.sys.fileExists(join(directory, 'package.json'))
    ? directory
    : packageOf(directory)
}

/** A type that names a type parameter: `T`, `Awaited<T>`, `T | undefined`. */
const isOpenType = (type: ts.Type): boolean =>
  type.isUnion()
    ? type.types.some(isOpenType)
    : (type.getFlags() & ts.TypeFlags.Instantiable) !== 0

/** What a member's declared type promises: `Promise<void>`, not `Promise<T>` or `Promise<Result>`. */
const isConcretePromise = (checker: ts.TypeChecker, type: ts.Type): boolean => {
  const awaited = checker.getAwaitedType(type)
  return (
    type.getSymbol()?.getName() === 'Promise' &&
    awaited !== undefined &&
    !isOpenType(awaited) &&
    !isResultType(awaited)
  )
}

/** The return types a property or method signature declares. */
const declaredReturns = (
  checker: ts.TypeChecker,
  declaration: ts.Declaration,
): ReadonlyArray<ts.Type> => {
  if (ts.isMethodSignature(declaration)) {
    return [
      checker.getSignatureFromDeclaration(declaration)?.getReturnType(),
    ].filter((type) => type !== undefined)
  }
  return ts.isPropertySignature(declaration) && declaration.type !== undefined
    ? checker
        .getTypeFromTypeNode(declaration.type)
        .getNonNullableType()
        .getCallSignatures()
        .map((signature) => signature.getReturnType())
    : []
}

/**
 * `{ ensureAllowance: async (amount) => … }` where the object's type is an
 * interface another package of ours declares, and the member returns a plain
 * Promise: the contract to reject is that package's, and its caller handles it.
 */
const isForeignPromiseMember = (tools: Tools, node: TSESTree.Node): boolean => {
  const property = node.parent
  if (
    property?.type !== 'Property' ||
    property.value !== node ||
    property.computed ||
    property.key.type !== 'Identifier' ||
    property.parent.type !== 'ObjectExpression'
  ) {
    return false
  }
  const object = tools.services.esTreeNodeToTSNodeMap.get(property.parent)
  const declarations =
    tools.checker
      .getContextualType(object)
      ?.getNonNullableType()
      .getProperty(property.key.name)
      ?.getDeclarations() ?? []
  const ownPackage = packageOf(object.getSourceFile().fileName)
  return (
    declarations.length > 0 &&
    declarations.every((declaration) => {
      const file = declaration.getSourceFile()
      const returns = declaredReturns(tools.checker, declaration)
      return (
        !file.isDeclarationFile &&
        !file.fileName.includes('/node_modules/') &&
        packageOf(file.fileName) !== ownPackage &&
        returns.length > 0 &&
        returns.every((type) => isConcretePromise(tools.checker, type))
      )
    })
  )
}

const isInsideGenerator = (node: TSESTree.Node | null | undefined): boolean => {
  if (isAbsent(node)) return false
  if (isFunction(node) && node.generator) return true
  return isInsideGenerator(node.parent)
}

/** A function, or a name for one, passed to a Hono route or middleware method. */
const isHonoHandler = (tools: Tools, node: TSESTree.Node): boolean => {
  const parent = node.parent
  if (!isArgumentOf(node, parent)) return false
  const declaration = tools.checker.getResolvedSignature(
    tools.services.esTreeNodeToTSNodeMap.get(parent),
  )?.declaration
  return isFromLibrary(declaration, 'hono')
}

/**
 * drizzle.md: a plain Hono route handler, not yet inside a generator, may
 * await `c.var.db` directly and handle failures at the route level; so may
 * the code it runs from the same file. A service handed the context is not
 * the route level, whatever it reads the database through.
 */
const isRouteLevelQuery = (
  tools: Tools,
  node: TSESTree.AwaitExpression,
): boolean =>
  !isInsideGenerator(node) &&
  isInsideCaughtFunction(
    tools,
    node.parent,
    (candidate) => isHonoHandler(tools, candidate),
    true,
  )

/** A promise and nothing else: `Promise<T>`, or a type parameter bound to one. */
const isPromiseOnly = (checker: ts.TypeChecker, type: ts.Type): boolean => {
  if (type.isUnion()) {
    return type.types.every((member) => isPromiseOnly(checker, member))
  }
  if ((type.getFlags() & ts.TypeFlags.TypeParameter) !== 0) {
    const constraint = checker.getBaseConstraintOfType(type)
    return constraint !== undefined && isPromiseOnly(checker, constraint)
  }
  return type.getSymbol()?.getName() === 'Promise'
}

/**
 * True when the callee of the call that takes the function as an argument
 * declares that parameter as a function returning a promise and nothing else,
 * as a deadline wrapper's `(signal) => Promise<T>` does: a ResultAsync does
 * not fit it, so the callee chooses Promise<Result>. A callee it cannot read
 * counts as choosing; a parameter that takes any other return type (`.map`'s
 * `U`, `T | Promise<T>`, `void`) leaves the type to the author.
 */
const isPromiseChosenByCallee = (
  tools: Tools,
  call: TSESTree.CallExpression,
  argument: FunctionNode,
): boolean => {
  const declaration = tools.checker
    .getResolvedSignature(tools.services.esTreeNodeToTSNodeMap.get(call))
    ?.getDeclaration()
  const parameter = declaration?.parameters.find(
    (_parameter, position) => call.arguments[position] === argument,
  )
  if (parameter === undefined || parameter.dotDotDotToken !== undefined) {
    return true
  }
  const signatures = tools.checker
    .getTypeAtLocation(parameter.name)
    .getNonNullableType()
    .getCallSignatures()
  return (
    signatures.length > 0 &&
    signatures.every((signature) =>
      isPromiseOnly(tools.checker, signature.getReturnType()),
    )
  )
}

const isPromiseOfResult = (checker: ts.TypeChecker, type: ts.Type): boolean => {
  if (type.getSymbol()?.getName() !== 'Promise') return false
  const awaited = checker.getAwaitedType(type)
  return awaited !== undefined && isResultType(awaited)
}

/**
 * neverthrow.md "Result for sync, ResultAsync for async" and "The generator
 * runner does not catch" (Must), core.md "Errors as values" (Must): a
 * fallible function returns its failure as a value. An awaited call that can
 * reject (fetch, a viem or ENSjs action, a Drizzle query) leaves the function
 * as a rejection unless it is lifted where it is made, and a function typed
 * Promise<Result> promises a Result while it can still reject. A wagmi core
 * action, `Response.json()` or a clipboard method is reported only where the
 * file throws its rejection away. Not reported:
 * an await in the block of a try with a catch; inside a function a library
 * expects to throw (as no-throw counts them), a function typed as fetch, a
 * member of another package's interface that returns a plain Promise, or a
 * function whose promise a conversion helper or a try takes, followed through
 * its calls, `.then`, `.map` and `Promise.all`; and drizzle.md's exemption, a
 * Drizzle query in a Hono handler, or in code it runs from the same file,
 * outside a generator. A function typed Promise<Result> is not reported where
 * it is an argument whose parameter the callee declares as returning a promise
 * and nothing else (a deadline wrapper), since a ResultAsync does not fit there.
 */
export const noEscapingRejection = createRule({
  name: 'no-escaping-rejection',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Lift every call that can reject into a Result where it is made; type a fallible async function ResultAsync, not Promise<Result>',
    },
    messages: {
      unlifted:
        'This await lets a rejection of {{source}} leave the function as a throw, out of band. Lift the call where it is made: `yield* fromPromise(call, toError)` in a ResultFn body, `fromPromise(call, toError)` or `fromAsyncThrowable(asyncFunction, toError)` elsewhere, `intoDbResult(query)` for a database call; or catch it with `.catch` or a try with a catch. Only a function a library expects to throw (queryFn, mutationFn, a router loader, an XState actor, a server function) awaits it bare.',
      promiseResult:
        'A fallible async function returns ResultAsync, not Promise<Result>: the promise can still reject, which the type hides. Build it with ResultFn, fromPromise or a ResultAsync chain.',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const tools: Tools = {
      sourceCode: context.sourceCode,
      services,
      checker: services.program.getTypeChecker(),
    }
    const checkFunction = (functionNode: FunctionNode): void => {
      const signature = tools.checker.getSignatureFromDeclaration(
        services.esTreeNodeToTSNodeMap.get(functionNode),
      )
      const parent = functionNode.parent
      if (
        (isArgumentOf(functionNode, parent) &&
          isPromiseChosenByCallee(tools, parent, functionNode)) ||
        signature === undefined ||
        !isPromiseOfResult(tools.checker, signature.getReturnType()) ||
        isInsideCaughtFunction(tools, functionNode, NO_SINK, true)
      ) {
        return
      }
      context.report({
        node: functionNode.returnType ?? functionNode.id ?? functionNode,
        messageId: 'promiseResult',
      })
    }
    return {
      AwaitExpression(node) {
        const awaited = unwrapAwaited(node.argument)
        const source = rejectingSource(tools, awaited)
        if (
          source === undefined ||
          isInsideTryBlock(node, node.parent) ||
          isInsideCaughtFunction(
            tools,
            node.parent,
            (candidate) => isForeignPromiseMember(tools, candidate),
            true,
          ) ||
          (source === DRIZZLE_LABEL && isRouteLevelQuery(tools, node)) ||
          (REPORTED_WHERE_DROPPED.has(source) &&
            !isDroppedRejection(tools.sourceCode, node.argument, 0))
        ) {
          return
        }
        context.report({ node, messageId: 'unlifted', data: { source } })
      },
      ArrowFunctionExpression: checkFunction,
      FunctionExpression: checkFunction,
      FunctionDeclaration: checkFunction,
    }
  },
})
