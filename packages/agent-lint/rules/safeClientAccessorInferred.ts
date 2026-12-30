import {
  AST_NODE_TYPES,
  ASTUtils,
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match } from 'ts-pattern'
import type ts from 'typescript'
import {
  calleeName,
  descendants,
  enclosingFunction,
  type FunctionNode,
  isAbsent,
  isFunction,
  withoutWrappers,
} from './ast.ts'
import { createRule } from './create.ts'
import { isResultType } from './neverthrowTypes.ts'

const GETTERS: ReadonlySet<string> = new Set([
  'getPublicClient',
  'getWalletClient',
  'getConnectorClient',
])

/** The entry points of wagmi and @wagmi/core that export the getters, and wagmi's root as the plugin reads it. */
const WAGMI_MODULES: ReadonlySet<string> = new Set([
  '@wagmi/core',
  '@wagmi/core/actions',
  'wagmi',
  'wagmi/actions',
])

const OK_CALLS: ReadonlySet<string> = new Set(['ok', 'okAsync'])

/** The neverthrow calls that lift a getter's client or rejection into a Result. */
const LIFTERS: ReadonlySet<string> = new Set([
  'fromPromise',
  'fromSafePromise',
  'fromThrowable',
  'fromAsyncThrowable',
  'fromSync',
])

/** A written return type that plugin/safe-client-accessor reads as a Result flow. */
const WRITTEN_RESULT = /^(?:Result|ResultAsync|Promise\s*<\s*Result)\s*</

const ancestors = (node: TSESTree.Node): ReadonlyArray<TSESTree.Node> =>
  isAbsent(node.parent) ? [] : [node.parent, ...ancestors(node.parent)]

/** True when every member of the type is a neverthrow Ok, Err or ResultAsync. */
const isWhollyResult = (type: ts.Type): boolean =>
  type.isUnion() ? type.types.every(isResultType) : isResultType(type)

const isCallOf = (
  node: TSESTree.Node,
  names: ReadonlySet<string>,
): node is TSESTree.CallExpression =>
  node.type === 'CallExpression' && names.has(calleeName(node.callee) ?? '')

const isImportedFromWagmi = (
  callee: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  (
    ASTUtils.findVariable(sourceCode.getScope(callee), callee.name)?.defs ?? []
  ).some(
    (definition) =>
      definition.parent?.type === 'ImportDeclaration' &&
      WAGMI_MODULES.has(definition.parent.source.value),
  )

/** The name the getter's result is bound to in its own function. */
const boundName = (
  call: TSESTree.CallExpression,
  flow: FunctionNode,
): string | undefined => {
  const declarator = ancestors(call).find(
    (node) => node.type === 'VariableDeclarator',
  )
  return declarator?.type === 'VariableDeclarator' &&
    declarator.id.type === 'Identifier' &&
    enclosingFunction(declarator) === flow
    ? declarator.id.name
    : undefined
}

/** True when `value` is the getter's result: the call itself, awaited or not, or the name it is bound to. */
const isGetterResult = (
  value: TSESTree.Node,
  call: TSESTree.CallExpression,
  name: string | undefined,
): boolean => {
  const inner = withoutWrappers(
    match(value)
      .with(
        { type: AST_NODE_TYPES.AwaitExpression },
        (awaited) => awaited.argument,
      )
      .otherwise(() => value),
  )
  return inner === call || (inner.type === 'Identifier' && inner.name === name)
}

/** True when an `ok` or `okAsync` argument holds the getter's result, alone or as a value of an object. */
const holdsGetterResult = (
  argument: TSESTree.Node | undefined,
  call: TSESTree.CallExpression,
  name: string | undefined,
): boolean =>
  argument !== undefined &&
  (isGetterResult(argument, call, name) ||
    (argument.type === 'ObjectExpression' &&
      argument.properties.some(
        (property) =>
          property.type === 'Property' &&
          isGetterResult(property.value, call, name),
      )))

/**
 * The safe accessor itself: a function that gives the getter's result back
 * inside `ok` or `okAsync`, whatever its error path looks like.
 */
const isAccessor = (
  call: TSESTree.CallExpression,
  flow: FunctionNode,
  keys: TSESLint.SourceCode.VisitorKeys,
): boolean => {
  const name = boundName(call, flow)
  return descendants(flow, keys).some(
    (node) =>
      isCallOf(node, OK_CALLS) &&
      holdsGetterResult(node.arguments[0], call, name),
  )
}

/**
 * web3.md "Instantiate clients once; access them through a safe accessor"
 * (Default): inside a Result flow a client comes from the safe accessor, not
 * from wagmi's getters called bare. plugin/safe-client-accessor sees a flow by
 * its written return type or its ResultFn; this rule takes the flow whose
 * Result return type is inferred, from the type checker, and leaves every
 * getter the plugin reports to it. Its passes are the plugin's: a getter
 * lifted with fromPromise or its kin, a function that gives the client back in
 * `ok` or `okAsync` (wider than the plugin, whatever the error path), and a
 * getter the file does not import from wagmi, where `@wagmi/core/actions`
 * counts too.
 */
export const safeClientAccessorInferred = createRule({
  name: 'safe-client-accessor-inferred',
  meta: {
    type: 'problem',
    docs: {
      description:
        'No bare wagmi client getter in a function whose inferred return is a Result',
    },
    messages: {
      publicGetter:
        'Take the client from the safe accessor, which yields a Result: `safeGetClient` from `@/lib/wagmi/helpers` in the Manager and the Portal, or a function of your own that returns the client in `ok` and its absence as an error.',
      promiseGetter:
        'Lift this getter into the Result with fromPromise, so that its rejection, such as no wallet connected, becomes an error value; or take the client from a function of your own that does so.',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    const { sourceCode } = context

    const isPluginGround = (call: TSESTree.CallExpression): boolean =>
      ancestors(call).some(
        (node) =>
          (node.type === 'CallExpression' &&
            calleeName(node.callee) === 'ResultFn') ||
          (isFunction(node) &&
            node.returnType !== undefined &&
            WRITTEN_RESULT.test(
              sourceCode.getText(node.returnType.typeAnnotation),
            )),
      )

    const returnsInferredResult = (flow: FunctionNode): boolean => {
      if (flow.returnType !== undefined) return false
      const signature = checker.getSignatureFromDeclaration(
        services.esTreeNodeToTSNodeMap.get(flow),
      )
      const returned =
        signature === undefined
          ? undefined
          : checker.getReturnTypeOfSignature(signature)
      const awaited =
        returned === undefined ? undefined : checker.getAwaitedType(returned)
      return awaited !== undefined && isWhollyResult(awaited)
    }

    return {
      CallExpression(call) {
        if (
          call.callee.type !== 'Identifier' ||
          !GETTERS.has(call.callee.name) ||
          !isImportedFromWagmi(call.callee, sourceCode)
        ) {
          return
        }
        const flow = enclosingFunction(call)
        if (
          flow === undefined ||
          ancestors(call).some((node) => isCallOf(node, LIFTERS)) ||
          isPluginGround(call) ||
          isAccessor(call, flow, sourceCode.visitorKeys) ||
          !returnsInferredResult(flow)
        ) {
          return
        }
        context.report({
          node: call,
          messageId:
            call.callee.name === 'getPublicClient'
              ? 'publicGetter'
              : 'promiseGetter',
        })
      },
    }
  },
})
