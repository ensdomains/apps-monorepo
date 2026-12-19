import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from '@typescript-eslint/utils'
import ts from 'typescript'
import { calleeName, type FunctionNode, returningFunction } from './ast.ts'
import { createRule } from './create.ts'
import { isDeclaredInNeverthrow, isResultType } from './neverthrowTypes.ts'

const RESULT_TYPE_NAMES: ReadonlySet<string> = new Set([
  'Result',
  'ResultAsync',
  'Ok',
  'Err',
])

/**
 * The neverthrow calls that put a value into a Result's error channel, with
 * the position of the argument that decides it: the error itself, or the
 * mapper that turns a thrown value into one. `ok` and `okAsync` set it only
 * through explicit type arguments; without them it comes from the context,
 * which is checked where it is written.
 */
const CHANNEL_ARGUMENT: ReadonlyMap<string, number | undefined> = new Map([
  ['err', 0],
  ['errAsync', 0],
  ['mapErr', 0],
  ['fromPromise', 1],
  ['fromThrowable', 1],
  ['fromAsyncThrowable', 1],
  ['fromSync', 1],
  ['fromThrowableV2', 1],
  ['ok', undefined],
  ['okAsync', undefined],
])

/** Methods that end a Result where it is written: the error reaches no caller. */
const CONSUMING_METHODS: ReadonlySet<string> = new Set([
  'unwrapOr',
  'isOk',
  'isErr',
  'match',
  'orElse',
  'mapErr',
])

/**
 * Methods whose callback returns a Result whose error joins the outer chain's
 * error, so the callback's Result is used up when the outer chain is.
 */
const JOINING_METHODS: ReadonlySet<string> = new Set([
  'andThen',
  'asyncAndThen',
  'andThrough',
  'orElse',
])

/** Wrappers that hand an expression's value on unchanged, or one of two values. */
const handsValueOn = (node: TSESTree.Node, parent: TSESTree.Node): boolean =>
  (parent.type === AST_NODE_TYPES.ConditionalExpression &&
    parent.test !== node) ||
  parent.type === AST_NODE_TYPES.LogicalExpression ||
  parent.type === AST_NODE_TYPES.TSAsExpression ||
  parent.type === AST_NODE_TYPES.TSNonNullExpression ||
  parent.type === AST_NODE_TYPES.TSSatisfiesExpression ||
  parent.type === AST_NODE_TYPES.ChainExpression ||
  parent.type === AST_NODE_TYPES.AwaitExpression

/** The outermost expression that hands the value of `node` on unchanged. */
const handedOnAs = (node: TSESTree.Node): TSESTree.Node => {
  const parent = node.parent
  return parent !== undefined && handsValueOn(node, parent)
    ? handedOnAs(parent)
    : node
}

/** Methods whose Result carries the receiver's error on unchanged. */
const PASSING_METHODS: ReadonlySet<string> = new Set([
  'map',
  'andThen',
  'asyncMap',
  'asyncAndThen',
  'andTee',
  'andThrough',
  'orTee',
])

/** The last name of `Result` or `neverthrow.Result`. */
const typeName = (
  name: TSESTree.EntityName,
): TSESTree.Identifier | undefined => {
  if (name.type === AST_NODE_TYPES.Identifier) return name
  return name.type === AST_NODE_TYPES.TSQualifiedName ? name.right : undefined
}

const isTypeReference = (type: ts.Type): type is ts.TypeReference =>
  'target' in type

/** The `this` type of a class, which stands for whichever subclass is used. */
const isThisType = (type: ts.Type): boolean =>
  'isThisType' in type && type.isThisType === true

/**
 * The error types a Result, ResultAsync, Ok or Err carries, or that a function
 * returning one carries, such as the function `fromThrowable` makes.
 */
const errorTypesOf = (
  checker: ts.TypeChecker,
  type: ts.Type,
): ReadonlyArray<ts.Type> => {
  if (type.isUnion()) {
    return type.types.flatMap((member) => errorTypesOf(checker, member))
  }
  if (isResultType(type)) {
    const errorType = isTypeReference(type)
      ? checker.getTypeArguments(type)[1]
      : undefined
    return errorType === undefined ? [] : [errorType]
  }
  return type
    .getCallSignatures()
    .flatMap((signature) => errorTypesOf(checker, signature.getReturnType()))
}

/**
 * Members that carry no error at all: `any`, `never`, and the empty values
 * (`null`, `undefined`, `void`, a boolean) that a lifted call maps a failure
 * to when only its absence matters, as in `fromSync(read, () => null)`.
 */
const SAYS_NOTHING =
  ts.TypeFlags.Any |
  ts.TypeFlags.Never |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Void |
  ts.TypeFlags.BooleanLike

/**
 * The constraint a type parameter is judged by, or undefined when it has none
 * (or only `unknown`): then any error at all may stand for it.
 */
const judgedConstraint = (
  checker: ts.TypeChecker,
  type: ts.Type,
): ts.Type | undefined => {
  const constraint = checker.getBaseConstraintOfType(type)
  return constraint === undefined ||
    constraint === type ||
    (constraint.getFlags() & ts.TypeFlags.Unknown) !== 0
    ? undefined
    : constraint
}

const isOpenTypeParameter = (checker: ts.TypeChecker, type: ts.Type): boolean =>
  (type.getFlags() & ts.TypeFlags.TypeParameter) !== 0 &&
  !isThisType(type) &&
  judgedConstraint(checker, type) === undefined

/**
 * An object that carries the caller's own error, such as
 * `{ error: E; cursor: string }` in a generic helper: the helper does not
 * choose that error, its caller does.
 */
const carriesOpenError = (checker: ts.TypeChecker, type: ts.Type): boolean =>
  (type.getFlags() & ts.TypeFlags.Object) !== 0 &&
  checker
    .getPropertiesOfType(type)
    .some((property) =>
      isOpenTypeParameter(checker, checker.getTypeOfSymbol(property)),
    )

/**
 * The members of an error type that carry no `_tag`. A type parameter stands
 * for its constraint; one without a constraint, an object carrying one, a
 * class's `this` type and a type still to be computed from type parameters
 * say nothing, so none of them is reported.
 */
const untaggedMembers = (
  checker: ts.TypeChecker,
  type: ts.Type,
): ReadonlyArray<ts.Type> => {
  const flags = type.getFlags()
  if ((flags & SAYS_NOTHING) !== 0) return []
  if ((flags & ts.TypeFlags.TypeParameter) !== 0) {
    if (isThisType(type)) return []
    const constraint = judgedConstraint(checker, type)
    return constraint === undefined ? [] : untaggedMembers(checker, constraint)
  }
  if ((flags & ts.TypeFlags.InstantiableNonPrimitive) !== 0) return []
  if (type.isUnion()) {
    return type.types.flatMap((member) => untaggedMembers(checker, member))
  }
  if (checker.getPropertyOfType(type, '_tag') !== undefined) return []
  return carriesOpenError(checker, type) ? [] : [type]
}

const describe = (
  checker: ts.TypeChecker,
  types: ReadonlyArray<ts.Type>,
): string =>
  [...new Set(types.map((type) => checker.typeToString(type)))].join(' | ')

/** `Result<T, Error>` and `ResultAsync<T, string>`, which `plugin/tagged-errors` reports. */
const isPluginForm = (name: string, errorNode: TSESTree.TypeNode): boolean =>
  (name === 'Result' || name === 'ResultAsync') &&
  (errorNode.type === AST_NODE_TYPES.TSStringKeyword ||
    (errorNode.type === AST_NODE_TYPES.TSTypeReference &&
      errorNode.typeName.type === AST_NODE_TYPES.Identifier &&
      errorNode.typeName.name === 'Error' &&
      errorNode.typeArguments === undefined))

/**
 * A Result type written to match any Result: the `extends` side of a
 * conditional type, or a type parameter's constraint.
 */
const matchesAnyResult = (node: TSESTree.Node): boolean => {
  const parent = node.parent
  if (parent === undefined) return false
  if (parent.type === AST_NODE_TYPES.TSConditionalType) {
    return parent.extendsType === node || matchesAnyResult(parent)
  }
  if (parent.type === AST_NODE_TYPES.TSTypeParameter) {
    return parent.constraint === node
  }
  return parent.type.startsWith('TS') && matchesAnyResult(parent)
}

/** An Error-shaped value that is not itself a Result, such as an error class instance. */
const isErrorShaped = (checker: ts.TypeChecker, type: ts.Type): boolean =>
  !isResultType(type) &&
  checker.getPropertyOfType(type, 'message') !== undefined &&
  checker.getPropertyOfType(type, 'name') !== undefined

/**
 * neverthrow.md "Specific error classes built from TaggedError": no bare
 * `Error` or string as the error channel, also when the type is inferred.
 * Reported where an error enters a channel: an `err` or `errAsync` argument,
 * the error mapper of `fromPromise`, `fromThrowable`, `fromSync` or `mapErr`
 * (or the call when the mapper is missing and the error is `unknown`), an
 * error class instance yielded in a `ResultFn` generator, and the error type
 * written in a `Result`, `ResultAsync`, `Ok` or `Err` type. Every member of
 * the error type must have a `_tag`.
 */
export const taggedErrorChannel = createRule({
  name: 'tagged-error-channel',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Every member of a Result error channel is a tagged error, also when inferred',
    },
    messages: {
      untagged:
        'This puts {{types}} into a Result error channel, with no _tag to match on. Use a TaggedError class for each failure.',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()

    const report = (
      node: TSESTree.Node,
      untagged: ReadonlyArray<ts.Type>,
    ): void => {
      if (untagged.length === 0) return
      context.report({
        node,
        messageId: 'untagged',
        data: { types: describe(checker, untagged) },
      })
    }

    /**
     * The outer Result chain call that a callback is passed to, when that
     * call joins the callback's Result error into its own.
     */
    const joiningCall = (
      callback: FunctionNode,
    ): TSESTree.CallExpression | undefined => {
      const call = callback.parent
      if (
        call?.type !== AST_NODE_TYPES.CallExpression ||
        !call.arguments.some((argument) => argument === callback) ||
        call.callee.type !== AST_NODE_TYPES.MemberExpression ||
        call.callee.property.type !== AST_NODE_TYPES.Identifier ||
        !JOINING_METHODS.has(call.callee.property.name)
      ) {
        return undefined
      }
      const type = checker.getTypeAtLocation(
        services.esTreeNodeToTSNodeMap.get(call),
      )
      return isResultType(type) ? call : undefined
    }

    /** True when a call is neverthrow's `err` or `errAsync`, which is checked itself. */
    const isCheckedErrCall = (call: TSESTree.CallExpression): boolean => {
      const name = calleeName(call.callee)
      return (
        (name === 'err' || name === 'errAsync') &&
        isDeclaredInNeverthrow(
          checker
            .getResolvedSignature(services.esTreeNodeToTSNodeMap.get(call))
            ?.getDeclaration(),
        )
      )
    }

    /**
     * True when a read of a Result's `.error` goes no further unwrapped: it is
     * the `cause` (or another field) of a new tagged error, or it enters
     * neverthrow's `err` or `errAsync`, which is checked where it is written.
     */
    const isErrorReadUsedUp = (read: TSESTree.Node): boolean => {
      const value = handedOnAs(read)
      const holder = value.parent
      if (
        holder?.type === AST_NODE_TYPES.CallExpression &&
        holder.arguments.length === 1 &&
        holder.arguments[0] === value
      ) {
        return isCheckedErrCall(holder)
      }
      if (
        holder?.type !== AST_NODE_TYPES.Property ||
        holder.value !== value ||
        holder.parent.type !== AST_NODE_TYPES.ObjectExpression
      ) {
        return false
      }
      const created = holder.parent.parent
      if (
        created?.type !== AST_NODE_TYPES.NewExpression ||
        !created.arguments.some((argument) => argument === holder.parent)
      ) {
        return false
      }
      const instance = checker.getTypeAtLocation(
        services.esTreeNodeToTSNodeMap.get(created),
      )
      return checker.getPropertyOfType(instance, '_tag') !== undefined
    }

    /**
     * True when a Result, or a function that returns one, is used up in the
     * function that makes it: through a method that ends it, possibly after
     * methods that pass its error on, or through a `const` whose every use
     * does so, reads `.value`, or reads `.error` only to wrap it in a new
     * tagged error or to pass it to `err`. A
     * Result returned from an `andThen` or `orElse` callback is used up when
     * the outer chain is. Its error then reaches no caller.
     */
    const isUsedUpHere = (node: TSESTree.Node): boolean => {
      const parent = node.parent
      if (parent === undefined) return false
      const callback = returningFunction(node)
      if (callback !== undefined) {
        const outer = joiningCall(callback)
        return outer !== undefined && isUsedUpHere(outer)
      }
      if (parent.type === AST_NODE_TYPES.AwaitExpression) {
        return isUsedUpHere(parent)
      }
      if (
        parent.type === AST_NODE_TYPES.CallExpression &&
        parent.callee === node
      ) {
        return isUsedUpHere(parent)
      }
      if (
        parent.type === AST_NODE_TYPES.MemberExpression &&
        parent.object === node &&
        parent.property.type === AST_NODE_TYPES.Identifier
      ) {
        const method = parent.property.name
        const isCalled =
          parent.parent.type === AST_NODE_TYPES.CallExpression &&
          parent.parent.callee === parent
        if (!isCalled) {
          return (
            method === 'value' ||
            (method === 'error' && isErrorReadUsedUp(parent))
          )
        }
        if (CONSUMING_METHODS.has(method)) return true
        return PASSING_METHODS.has(method) && isUsedUpHere(parent.parent)
      }
      if (
        parent.type === AST_NODE_TYPES.VariableDeclarator &&
        parent.init === node &&
        parent.id.type === AST_NODE_TYPES.Identifier &&
        parent.parent.kind === 'const'
      ) {
        const uses = context.sourceCode
          .getDeclaredVariables(parent)
          .flatMap((variable) => variable.references)
          .filter((reference) => !reference.isWrite())
        return (
          uses.length > 0 &&
          uses.every((reference) => isUsedUpHere(reference.identifier))
        )
      }
      return false
    }

    return {
      CallExpression(call) {
        const name = calleeName(call.callee)
        if (name === undefined || !CHANNEL_ARGUMENT.has(name)) return
        const position = CHANNEL_ARGUMENT.get(name)
        // Without type arguments, ok's error type is the one its context asks for.
        if (position === undefined && call.typeArguments === undefined) return
        const tsCall = services.esTreeNodeToTSNodeMap.get(call)
        const signature = checker.getResolvedSignature(tsCall)
        if (
          !isDeclaredInNeverthrow(signature?.getDeclaration()) ||
          isUsedUpHere(call)
        ) {
          return
        }
        const untagged = errorTypesOf(
          checker,
          checker.getTypeAtLocation(tsCall),
        ).flatMap((errorType) => untaggedMembers(checker, errorType))
        const argument =
          position === undefined ? undefined : call.arguments[position]
        report(argument ?? call, untagged)
      },
      YieldExpression(node) {
        if (!node.delegate || node.argument === null) return
        const type = checker.getTypeAtLocation(
          services.esTreeNodeToTSNodeMap.get(node.argument),
        )
        if (!isErrorShaped(checker, type)) return
        report(node.argument, untaggedMembers(checker, type))
      },
      TSTypeReference(node) {
        const identifier = typeName(node.typeName)
        const errorNode = node.typeArguments?.params[1]
        if (
          identifier === undefined ||
          errorNode === undefined ||
          !RESULT_TYPE_NAMES.has(identifier.name) ||
          isPluginForm(identifier.name, errorNode) ||
          matchesAnyResult(node)
        ) {
          return
        }
        const symbol = checker.getSymbolAtLocation(
          services.esTreeNodeToTSNodeMap.get(identifier),
        )
        const target =
          symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0
            ? checker.getAliasedSymbol(symbol)
            : symbol
        if (!(target?.getDeclarations() ?? []).some(isDeclaredInNeverthrow)) {
          return
        }
        const errorType = checker.getTypeAtLocation(
          services.esTreeNodeToTSNodeMap.get(errorNode),
        )
        report(errorNode, untaggedMembers(checker, errorType))
      },
    }
  },
})
