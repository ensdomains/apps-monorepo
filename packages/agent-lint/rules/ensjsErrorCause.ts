import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match } from 'ts-pattern'
import ts from 'typescript'
import { calleeName, enclosingFunction, withoutWrappers } from './ast.ts'
import { createRule } from './create.ts'
import { isDeclaredInNeverthrow } from './neverthrowTypes.ts'

const ENSJS_PACKAGE = '@ensdomains/ensjs'

/** `@ensdomains/ensjs` or one of its entry points, such as `@ensdomains/ensjs/public`. */
const isEnsjsSpecifier = (specifier: string): boolean =>
  specifier === ENSJS_PACKAGE || specifier.startsWith(`${ENSJS_PACKAGE}/`)

/**
 * The module a declaration sits in: the `declare module '…'` block around it,
 * or else its file.
 */
const enclosingModule = (
  node: ts.Node,
): ts.ModuleDeclaration | ts.SourceFile => {
  if (ts.isSourceFile(node)) return node
  if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
    return node
  }
  return enclosingModule(node.parent)
}

/** A declaration in an installed package, or in a `declare module` block for one. */
const isDeclaredInLibrary = (declaration: ts.Declaration): boolean => {
  const module = enclosingModule(declaration)
  return !ts.isSourceFile(module) || module.fileName.includes('/node_modules/')
}

/** A declaration in ENSjs's installed files, or in a `declare module` for one of its entry points. */
const isDeclaredInEnsjs = (declaration: ts.Declaration): boolean => {
  const module = enclosingModule(declaration)
  return ts.isSourceFile(module)
    ? module.fileName.includes(`/node_modules/${ENSJS_PACKAGE}/`)
    : isEnsjsSpecifier(module.name.text)
}

const withoutAlias = (checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol =>
  (symbol.flags & ts.SymbolFlags.Alias) === 0
    ? symbol
    : checker.getAliasedSymbol(symbol)

/** `getName` → `GetNameErrorType`, the name ENSjs and viem give a function's error type. */
const errorTypeName = (functionName: string): string =>
  `${functionName.charAt(0).toUpperCase()}${functionName.slice(1)}ErrorType`

type LibraryErrorType = {
  readonly functionName: string
  readonly name: string
  readonly type: ts.Type
  readonly isEnsjs: boolean
}

/**
 * The error type a library exports beside a function, from the module that
 * declares the function, or undefined when the callee is not a library
 * function or its module exports no such type.
 */
const libraryErrorType = (
  checker: ts.TypeChecker,
  callee: ts.Node,
): LibraryErrorType | undefined => {
  const symbol = checker.getSymbolAtLocation(callee)
  if (symbol === undefined) return undefined
  const target = withoutAlias(checker, symbol)
  const declaration = target.getDeclarations()?.find(isDeclaredInLibrary)
  if (declaration === undefined) return undefined
  const module = enclosingModule(declaration)
  const moduleSymbol = checker.getSymbolAtLocation(
    ts.isSourceFile(module) ? module : module.name,
  )
  if (moduleSymbol === undefined) return undefined
  const name = errorTypeName(target.getName())
  const exported = checker
    .getExportsOfModule(moduleSymbol)
    .find((candidate) => candidate.getName() === name)
  if (exported === undefined) return undefined
  const type = checker.getDeclaredTypeOfSymbol(withoutAlias(checker, exported))
  const opaque = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never
  if ((type.getFlags() & opaque) !== 0) return undefined
  return {
    functionName: target.getName(),
    name,
    type,
    isEnsjs: isDeclaredInEnsjs(declaration),
  }
}

/** The members of a type, a union taken apart. */
const membersOf = (type: ts.Type): ReadonlyArray<ts.Type> =>
  type.isUnion() ? type.types : [type]

/**
 * True when every member of the library's error type is a member of `cause`:
 * the same type, or one each is assignable to, since an intersection read
 * back through the error class's fields is rebuilt without its alias.
 */
const includesEveryMember = (
  checker: ts.TypeChecker,
  cause: ts.Type,
  errorType: ts.Type,
): boolean => {
  const causeMembers = membersOf(cause)
  return membersOf(errorType).every((member) =>
    causeMembers.some(
      (causeMember) =>
        causeMember === member ||
        (checker.isTypeAssignableTo(member, causeMember) &&
          checker.isTypeAssignableTo(causeMember, member)),
    ),
  )
}

/** The one expression a mapper returns: an arrow's body, or its only `return`. */
const returnedExpression = (
  mapper: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
): TSESTree.Node | null | undefined => {
  if (mapper.body.type !== AST_NODE_TYPES.BlockStatement) return mapper.body
  const statements = mapper.body.body
  const last = statements.at(-1)
  const returns = statements.filter(
    (statement) => statement.type === AST_NODE_TYPES.ReturnStatement,
  )
  return last?.type === AST_NODE_TYPES.ReturnStatement && returns.length === 1
    ? last.argument
    : undefined
}

type WrittenProperty = Extract<
  TSESTree.ObjectLiteralElement,
  { readonly type: AST_NODE_TYPES.Property }
>

const isCauseKey = (key: TSESTree.Node): boolean =>
  (key.type === AST_NODE_TYPES.Identifier && key.name === 'cause') ||
  (key.type === AST_NODE_TYPES.Literal && key.value === 'cause')

/** The `cause` property written in `new X({ …, cause })`, shorthand included. */
const causeProperty = (
  created: TSESTree.NewExpression,
): WrittenProperty | undefined => {
  const options = created.arguments[0]
  if (options?.type !== AST_NODE_TYPES.ObjectExpression) return undefined
  return options.properties
    .flatMap((property) =>
      property.type === AST_NODE_TYPES.Property &&
      !property.computed &&
      isCauseKey(property.key)
        ? [property]
        : [],
    )
    .at(0)
}

/**
 * A `fromPromise(call(…), (error) => new X({ cause: error }))`: neverthrow
 * lifting a direct call, its mapper wrapping the rejection itself, bare or
 * cast, as the cause of a new instance.
 */
type Wrapping = {
  readonly created: TSESTree.NewExpression
  readonly cause: WrittenProperty
  readonly callee: TSESTree.Node
}

/** Types that say nothing about a failure, so a cause holding one may stay `unknown`. */
const OPAQUE =
  ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter

const isOpaque = (type: ts.Type): boolean =>
  membersOf(type).some((member) => (member.getFlags() & OPAQUE) !== 0)

/** A class written `class X extends TaggedError('X')<…> {}`. */
const extendsTaggedError = (
  checker: ts.TypeChecker,
  declaration: ts.ClassLikeDeclaration,
): boolean => {
  const base = declaration.heritageClauses?.find(
    (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
  )?.types[0]?.expression
  if (base === undefined || !ts.isCallExpression(base)) return false
  const factory = checker.getSymbolAtLocation(base.expression)
  return (
    factory !== undefined &&
    withoutAlias(checker, factory).getName() === 'TaggedError'
  )
}

/** The name a call is made by: `getName` in `getName()` and in `ensjs.getName()`. */
const calledName = (callee: TSESTree.Expression): TSESTree.Node =>
  match(callee)
    .with(
      { type: AST_NODE_TYPES.MemberExpression },
      (member) => member.property,
    )
    .otherwise(() => callee)

/**
 * The entry point the callee was imported from, when that is ENSjs itself:
 * the import of its name, or of the namespace it is read from.
 */
const importedFrom = (
  checker: ts.TypeChecker,
  callee: ts.Node,
): string | undefined => {
  const imported =
    ts.isPropertyAccessExpression(callee.parent) &&
    callee.parent.name === callee
      ? callee.parent.expression
      : callee
  const declaration = checker
    .getSymbolAtLocation(imported)
    ?.getDeclarations()?.[0]
  const importDeclaration =
    declaration === undefined
      ? undefined
      : ts.findAncestor(declaration, ts.isImportDeclaration)
  const specifier = importDeclaration?.moduleSpecifier
  return specifier !== undefined &&
    ts.isStringLiteral(specifier) &&
    isEnsjsSpecifier(specifier.text)
    ? specifier.text
    : undefined
}

/**
 * web3.md "Import ENSjs parameter and error types; keep one error channel"
 * (Must): a TaggedError that wraps an ENSjs failure types its `cause` with
 * that function's ENSjs `ErrorType`, or a union that includes it. Reported
 * where neverthrow's `fromPromise` wraps a direct call of an ENSjs function
 * that exports a `…ErrorType`, and its mapper returns `new X({ cause })` with
 * the rejection itself as the cause, for a class X built from `TaggedError(…)`
 * whose declared `cause` leaves out a member of that type.
 *
 * Only where every failure X holds has a type, so that a narrower cause can be
 * written: X is declared in the file, not exported, and used only in `new X`,
 * each of which gives no cause, a cause whose type says something, or wraps
 * in the same way a library call that exports its own `…ErrorType`. A cause
 * other than `unknown` is reported only when every `new X` that gives a cause
 * wraps such a library call. An ENSjs call behind a helper or `Promise.all` is
 * not read.
 */
export const ensjsErrorCause = createRule({
  name: 'ensjs-error-cause',
  meta: {
    type: 'problem',
    docs: {
      description:
        "A TaggedError that wraps an ENSjs call types its cause with the function's ENSjs ErrorType",
    },
    messages: {
      untyped:
        "Type this TaggedError's cause with {{errorType}} from {{entryPoint}} (a union if the flow can fail in several ways), not {{found}}, and pass the caught error on as that type in the mapper ({{caught}} as {{errorType}}), the form the styleguide gives.",
    },
    schema: [],
  },
  create(context) {
    const sourceCode = context.sourceCode
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    const tsNode = (node: TSESTree.Node): ts.Node =>
      services.esTreeNodeToTSNodeMap.get(node)
    const sourceFile = services.esTreeNodeToTSNodeMap.get(sourceCode.ast)

    /** True when `value` reads the variable the first parameter of `mapper` declares. */
    const readsParameter = (
      mapper: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression,
      value: TSESTree.Node,
    ): boolean => {
      const parameter = mapper.params[0]
      return (
        parameter?.type === AST_NODE_TYPES.Identifier &&
        sourceCode
          .getDeclaredVariables(mapper)
          .filter((variable) => variable.name === parameter.name)
          .some((variable) =>
            variable.references.some(
              (reference) => reference.identifier === value,
            ),
          )
      )
    }

    /** The wrapping a neverthrow `fromPromise` call makes, if it has that shape. */
    const wrappingOf = (
      call: TSESTree.CallExpression,
    ): Wrapping | undefined => {
      if (calleeName(call.callee) !== 'fromPromise') return undefined
      const [wrapped, mapper] = call.arguments
      if (
        wrapped?.type !== AST_NODE_TYPES.CallExpression ||
        (mapper?.type !== AST_NODE_TYPES.ArrowFunctionExpression &&
          mapper?.type !== AST_NODE_TYPES.FunctionExpression)
      ) {
        return undefined
      }
      const created = returnedExpression(mapper)
      if (created?.type !== AST_NODE_TYPES.NewExpression) return undefined
      const cause = causeProperty(created)
      if (
        cause === undefined ||
        !readsParameter(mapper, withoutWrappers(cause.value))
      ) {
        return undefined
      }
      const signature = checker.getResolvedSignature(
        services.esTreeNodeToTSNodeMap.get(call),
      )
      if (!isDeclaredInNeverthrow(signature?.getDeclaration())) return undefined
      return { created, cause, callee: calledName(wrapped.callee) }
    }

    /** The `fromPromise` call whose mapper returns `created`, as a wrapping. */
    const wrappingAround = (
      created: TSESTree.NewExpression,
    ): Wrapping | undefined => {
      const mapper = enclosingFunction(created)
      const call = mapper?.parent
      const wrapping =
        call?.type === AST_NODE_TYPES.CallExpression &&
        call.arguments[1] === mapper
          ? wrappingOf(call)
          : undefined
      return wrapping?.created === created ? wrapping : undefined
    }

    /**
     * How one `new X(…)` fills the cause: `none`, `typed` (a value whose type
     * says something), `library` (a wrapped library call that exports its
     * error type), or `opaque` (anything this rule cannot type).
     */
    const causeKind = (
      created: TSESTree.NewExpression,
    ): 'none' | 'typed' | 'library' | 'opaque' => {
      const options = created.arguments[0]
      if (created.arguments.length === 0) return 'none'
      if (options?.type !== AST_NODE_TYPES.ObjectExpression) return 'opaque'
      const cause = causeProperty(created)
      if (cause === undefined) {
        return options.properties.some(
          (property) => property.type === AST_NODE_TYPES.SpreadElement,
        )
          ? 'opaque'
          : 'none'
      }
      const wrapping = wrappingAround(created)
      if (wrapping !== undefined) {
        return libraryErrorType(checker, tsNode(wrapping.callee)) === undefined
          ? 'opaque'
          : 'library'
      }
      const type = checker.getTypeAtLocation(
        tsNode(withoutWrappers(cause.value)),
      )
      return isOpaque(type) ? 'opaque' : 'typed'
    }

    /**
     * Every use of the class X that `created` builds, when X is built from
     * TaggedError, declared in this file, not exported, and used only in
     * `new X(…)`.
     */
    const localCreations = (
      created: TSESTree.NewExpression,
    ): ReadonlyArray<TSESTree.NewExpression> | undefined => {
      const symbol = checker.getSymbolAtLocation(tsNode(created.callee))
      const target =
        symbol === undefined ? undefined : withoutAlias(checker, symbol)
      const declaration = target?.valueDeclaration
      const fileSymbol = checker.getSymbolAtLocation(sourceFile)
      if (
        target === undefined ||
        declaration === undefined ||
        !ts.isClassDeclaration(declaration) ||
        declaration.getSourceFile() !== sourceFile ||
        !extendsTaggedError(checker, declaration) ||
        fileSymbol === undefined ||
        checker
          .getExportsOfModule(fileSymbol)
          .some((exported) => withoutAlias(checker, exported) === target)
      ) {
        return undefined
      }
      const classNode = services.tsNodeToESTreeNodeMap.get(declaration)
      const references = sourceCode
        .getDeclaredVariables(classNode)
        .flatMap((variable) => variable.references)
        .filter((reference) => reference.isValueReference)
      const creations = references.flatMap((reference) => {
        const use = reference.identifier.parent
        return use?.type === AST_NODE_TYPES.NewExpression &&
          use.callee === reference.identifier
          ? [use]
          : []
      })
      return creations.length === references.length ? creations : undefined
    }

    const reportUntypedCause = (wrapping: Wrapping): void => {
      const errorType = libraryErrorType(checker, tsNode(wrapping.callee))
      if (errorType === undefined || !errorType.isEnsjs) return
      const creations = localCreations(wrapping.created)
      if (creations === undefined) return
      const kinds = creations.map(causeKind)
      if (kinds.includes('opaque')) return
      const instance = checker.getTypeAtLocation(tsNode(wrapping.created))
      const property = checker.getPropertyOfType(instance, 'cause')
      if (property === undefined) return
      const causeType = checker.getTypeOfSymbol(property)
      const isWidened =
        isOpaque(causeType) ||
        (!kinds.includes('typed') &&
          !includesEveryMember(checker, causeType, errorType.type))
      if (!isWidened) return
      context.report({
        node: wrapping.cause,
        messageId: 'untyped',
        data: {
          errorType: errorType.name,
          entryPoint:
            importedFrom(checker, tsNode(wrapping.callee)) ??
            `the ENSjs entry point that exports ${errorType.functionName}`,
          found: checker.typeToString(causeType),
          caught: sourceCode.getText(withoutWrappers(wrapping.cause.value)),
        },
      })
    }

    return {
      CallExpression(call) {
        const wrapping = wrappingOf(call)
        if (wrapping !== undefined) reportUntypedCause(wrapping)
      },
    }
  },
})
