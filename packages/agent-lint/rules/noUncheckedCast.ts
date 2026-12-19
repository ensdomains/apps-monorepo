import { ESLintUtils, type TSESTree } from '@typescript-eslint/utils'
import ts from 'typescript'
import { calleeName } from './ast.ts'
import { createRule } from './create.ts'

/** Helpers whose second argument maps an unknown failure to a typed error. */
const ERROR_MAPPERS: ReadonlySet<string> = new Set([
  'fromPromise',
  'fromThrowable',
  'fromSync',
  'fromAsyncThrowable',
  'fromSafePromise',
])

/** True inside the error-mapping argument of fromPromise and its kin. */
const inErrorMapper = (node: TSESTree.Node): boolean => {
  const parent = node.parent
  // The program node's parent is null.
  if (parent === undefined || parent === null) return false
  if (
    parent.type === 'CallExpression' &&
    ERROR_MAPPERS.has(calleeName(parent.callee) ?? '') &&
    parent.arguments.slice(1).some((argument) => argument === node)
  ) {
    return true
  }
  return inErrorMapper(parent)
}

/** XState's `types: { context: {} as T }` declares a type; it asserts nothing. */
const isTypePlaceholder = (
  node: TSESTree.TSAsExpression | TSESTree.TSTypeAssertion,
): boolean =>
  node.expression.type === 'ObjectExpression' &&
  node.expression.properties.length === 0 &&
  node.parent?.type === 'Property' &&
  node.parent.parent?.type === 'ObjectExpression' &&
  node.parent.parent.parent?.type === 'Property' &&
  node.parent.parent.parent.key.type === 'Identifier' &&
  node.parent.parent.parent.key.name === 'types'

/** React's style prop: an object of CSS custom properties has no cast-free type. */
const isCssVariableStyle = (
  node: TSESTree.TSAsExpression | TSESTree.TSTypeAssertion,
): boolean =>
  node.expression.type === 'ObjectExpression' &&
  node.expression.properties.some(
    (property) =>
      property.type === 'Property' &&
      property.key.type === 'Literal' &&
      typeof property.key.value === 'string' &&
      property.key.value.startsWith('--'),
  )

const isConstAssertion = (
  node: TSESTree.TSAsExpression | TSESTree.TSTypeAssertion,
): boolean =>
  node.typeAnnotation.type === 'TSTypeReference' &&
  node.typeAnnotation.typeName.type === 'Identifier' &&
  node.typeAnnotation.typeName.name === 'const'

const isAny = (type: ts.Type): boolean =>
  (type.getFlags() & ts.TypeFlags.Any) !== 0

/** The checker's stand-in for a type it could not resolve, such as a missing import. */
const isUnresolved = (type: ts.Type): boolean =>
  isAny(type) && 'intrinsicName' in type && type.intrinsicName === 'error'

/**
 * core.md "Type-safety first" (no unchecked casts around a type error, Must):
 * a cast that narrows a value to a type it is not known to have, a cast from
 * `any` to a specific type among them. Widening casts, casts to `any` or
 * `unknown`, `as const`, the error mapper of fromPromise and its kin,
 * XState's type placeholders, React style objects of CSS custom properties,
 * and casts of values whose type the checker could not resolve are left alone.
 */
export const noUncheckedCast = createRule({
  name: 'no-unchecked-cast',
  meta: {
    type: 'problem',
    docs: { description: 'No cast that narrows a type without a check' },
    messages: {
      narrowing:
        'This cast narrows `{{from}}` to `{{to}}` without a check. Validate the value with a type guard or a schema, then let the guard narrow it.',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    const check = (
      node: TSESTree.TSAsExpression | TSESTree.TSTypeAssertion,
    ): void => {
      if (
        isConstAssertion(node) ||
        isTypePlaceholder(node) ||
        isCssVariableStyle(node) ||
        inErrorMapper(node)
      )
        return
      const from = checker.getTypeAtLocation(
        services.esTreeNodeToTSNodeMap.get(node.expression),
      )
      const to = checker.getTypeAtLocation(
        services.esTreeNodeToTSNodeMap.get(node),
      )
      const untyped = ts.TypeFlags.Any | ts.TypeFlags.Unknown
      if (isUnresolved(from)) return
      if ((to.getFlags() & untyped) !== 0) return
      // `any` is assignable to every type, so a cast from it is checked apart.
      if (!isAny(from) && checker.isTypeAssignableTo(from, to)) return
      context.report({
        node,
        messageId: 'narrowing',
        data: {
          from: checker.typeToString(from),
          to: checker.typeToString(to),
        },
      })
    }
    return { TSAsExpression: check, TSTypeAssertion: check }
  },
})
