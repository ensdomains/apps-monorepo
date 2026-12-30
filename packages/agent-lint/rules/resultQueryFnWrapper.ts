import {
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import type ts from 'typescript'
import { calleeName, type FunctionNode, returningFunction } from './ast.ts'
import { createRule } from './create.ts'
import { isResultType } from './neverthrowTypes.ts'

/** The Result-aware query-options wrappers of @ens-apps/utils. */
const WRAPPERS: ReadonlySet<string> = new Set([
  'resultQueryOptions',
  'resultInfiniteQueryOptions',
])

const keyName = (property: TSESTree.Property): string | undefined => {
  if (property.computed) return undefined
  if (property.key.type === 'Identifier') return property.key.name
  return property.key.type === 'Literal' &&
    typeof property.key.value === 'string'
    ? property.key.value
    : undefined
}

/** The node a value is seen as from outside, past `as`, `satisfies` and `!`. */
const outermost = (node: TSESTree.Node): TSESTree.Node => {
  const parent = node.parent
  return parent !== undefined &&
    (parent.type === 'TSAsExpression' ||
      parent.type === 'TSSatisfiesExpression' ||
      parent.type === 'TSNonNullExpression')
    ? outermost(parent)
    : node
}

/** True when the value is the options argument of a wrapper call, or spread into one. */
const isWrapperArgument = (value: TSESTree.Node): boolean => {
  const argument = outermost(value)
  const parent = argument.parent
  if (
    parent?.type === 'SpreadElement' &&
    parent.parent.type === 'ObjectExpression'
  ) {
    return isWrapperArgument(parent.parent)
  }
  if (parent?.type !== 'CallExpression' || parent.arguments[0] !== argument) {
    return false
  }
  const name = calleeName(parent.callee)
  return name !== undefined && WRAPPERS.has(name)
}

/** True inside a type query: `ReturnType<typeof nameParts>` hands no options on. */
const isInsideType = (node: TSESTree.Node | null | undefined): boolean => {
  if (node === null || node === undefined) return false
  return node.type === 'TSTypeQuery' || isInsideType(node.parent)
}

/** Where a variable is read as a value: not its initialiser, not a type query. */
const valueReads = (
  variable: TSESLint.Scope.Variable,
): ReadonlyArray<TSESLint.Scope.Reference> =>
  variable.references.filter(
    (reference) => !reference.init && !isInsideType(reference.identifier),
  )

/** True when the value is held in a const whose every read is handed to a wrapper. */
const isHeldForWrapper = (
  value: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const declarator = outermost(value).parent
  if (
    declarator?.type !== 'VariableDeclarator' ||
    declarator.id.type !== 'Identifier' ||
    declarator.parent.kind !== 'const'
  ) {
    return false
  }
  const reads = sourceCode.getDeclaredVariables(declarator).flatMap(valueReads)
  return (
    reads.length > 0 &&
    reads.every((reference) => isWrapperArgument(reference.identifier))
  )
}

/** True when the value reaches a wrapper: as its options, or through a const only the wrapper reads. */
const reachesWrapper = (
  value: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => isWrapperArgument(value) || isHeldForWrapper(value, sourceCode)

const isExport = (node: TSESTree.Node | undefined): boolean =>
  node?.type === 'ExportNamedDeclaration' ||
  node?.type === 'ExportDefaultDeclaration'

/** The variable a function is bound to: a function declaration's name, or a const it initialises. Not exported. */
const functionBinding = (
  functionNode: FunctionNode,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESLint.Scope.Variable | undefined => {
  if (functionNode.type === 'FunctionDeclaration') {
    const name = functionNode.id?.name
    return isExport(functionNode.parent)
      ? undefined
      : sourceCode
          .getDeclaredVariables(functionNode)
          .find((variable) => variable.name === name)
  }
  const declarator = outermost(functionNode).parent
  if (
    declarator?.type !== 'VariableDeclarator' ||
    declarator.id.type !== 'Identifier' ||
    declarator.parent.kind !== 'const' ||
    isExport(declarator.parent.parent)
  ) {
    return undefined
  }
  return sourceCode.getDeclaredVariables(declarator)[0]
}

/**
 * True when the object literal is returned by an options factory of the file
 * whose every use is a call that reaches a wrapper:
 * `resultQueryOptions(nameQueryParts(name))`, or through a const only the
 * wrapper reads. A type query of the factory is not a use.
 */
const isReturnedToWrapper = (
  object: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const factory = returningFunction(outermost(object))
  const binding =
    factory === undefined ? undefined : functionBinding(factory, sourceCode)
  if (binding === undefined) return false
  const reads = valueReads(binding)
  return (
    reads.length > 0 &&
    reads.every((reference) => {
      const call = reference.identifier.parent
      return (
        call?.type === 'CallExpression' &&
        call.callee === reference.identifier &&
        reachesWrapper(call, sourceCode)
      )
    })
  )
}

/**
 * True when the object literal reaches a wrapper: passed to it directly, held
 * in a const that is only ever handed to one, or returned by a factory whose
 * every call reaches one.
 */
const isWrapped = (
  object: TSESTree.ObjectExpression,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean =>
  reachesWrapper(object, sourceCode) || isReturnedToWrapper(object, sourceCode)

/** True when some call signature of the type returns a Result, ResultAsync or a promise of one. */
const returnsResult = (checker: ts.TypeChecker, type: ts.Type): boolean => {
  if (type.isUnion()) {
    return type.types.some((member) => returnsResult(checker, member))
  }
  return type.getCallSignatures().some((signature) => {
    const returned = signature.getReturnType()
    return (
      isResultType(returned) ||
      isResultType(checker.getAwaitedType(returned) ?? returned)
    )
  })
}

/**
 * tanstack-query.md "Wrap fallible query functions so the Result is unwrapped
 * at the boundary" (Must): a query function that returns a Result,
 * ResultAsync or a promise of one goes through resultQueryOptions (or
 * resultInfiniteQueryOptions), which puts the success in `data` and the
 * failure in `error`. Anywhere else the Result itself becomes the query's
 * data and its failure reads as a success. Options reach the wrapper directly,
 * through a const only the wrapper reads, or from a factory of the file, not
 * exported, whose every call is handed to the wrapper.
 */
export const resultQueryFnWrapper = createRule({
  name: 'result-query-fn-wrapper',
  meta: {
    type: 'problem',
    docs: {
      description:
        'A queryFn that returns a Result goes through resultQueryOptions',
    },
    messages: {
      unwrapped:
        'This queryFn returns a Result, which would become the query data with its failure read as a success. Build the options with resultQueryOptions (or resultInfiniteQueryOptions) from @ens-apps/utils.',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    return {
      Property(property) {
        if (
          keyName(property) !== 'queryFn' ||
          property.parent.type !== 'ObjectExpression' ||
          isWrapped(property.parent, context.sourceCode)
        ) {
          return
        }
        const type = checker.getTypeAtLocation(
          services.esTreeNodeToTSNodeMap.get(property.value),
        )
        if (returnsResult(checker, type)) {
          context.report({ node: property, messageId: 'unwrapped' })
        }
      },
    }
  },
})
