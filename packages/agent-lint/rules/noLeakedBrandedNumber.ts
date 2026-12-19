import {
  AST_NODE_TYPES,
  ASTUtils,
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import ts from 'typescript'
import { createRule } from './create.ts'

const NUMERIC = ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike

/** A number or bigint literal other than zero, which can never render `0`. */
const isNonZeroLiteral = (type: ts.Type): boolean =>
  (type.isNumberLiteral() && type.value !== 0) ||
  (type.isLiteral() &&
    typeof type.value === 'object' &&
    type.value.base10Value !== '0')

/** A number or bigint part that may be zero. */
const mayBeZero = (part: ts.Type): boolean =>
  (part.getFlags() & NUMERIC) !== 0 && !isNonZeroLiteral(part)

/**
 * The kind of a branded number among the union's members: an intersection
 * such as `bigint & { readonly [brand]: 'ResourceId' }` holds a number or a
 * bigint that may be zero. A union that also holds a plain number or bigint
 * (a `ReactNode`, whose intersections are by-products of combining two
 * unions) is no-leaked-conditional-rendering's, which reports it already.
 */
const brandedKind = (type: ts.Type): 'number' | 'bigint' | undefined => {
  const members = type.isUnion() ? type.types : [type]
  if (members.some((member) => !member.isIntersection() && mayBeZero(member)))
    return undefined
  const numeric = members
    .filter((member) => member.isIntersection())
    .flatMap((intersection) => intersection.types)
    .filter(mayBeZero)
  if (numeric.some((part) => (part.getFlags() & ts.TypeFlags.BigIntLike) !== 0))
    return 'bigint'
  return numeric.length > 0 ? 'number' : undefined
}

/** The operands of `a && b && c` written on the left of the last `&&`. */
const operandsOf = (
  node: TSESTree.Expression,
): ReadonlyArray<TSESTree.Expression> =>
  node.type === AST_NODE_TYPES.LogicalExpression && node.operator === '&&'
    ? [...operandsOf(node.left), ...operandsOf(node.right)]
    : [node]

const isNegation = (node: TSESTree.Expression): boolean =>
  node.type === AST_NODE_TYPES.UnaryExpression && node.operator === '!'

type Finding = {
  readonly node: TSESTree.Expression
  readonly kind: 'number' | 'bigint'
}

/**
 * react.md "Pattern-match conditional rendering; no leaky `&&`": the left
 * side of a `&&` in JSX is never a number or bigint that may be zero, which
 * renders a `0`. `@eslint-react/no-leaked-conditional-rendering` reads a
 * branded number or bigint (`bigint & { brand }`) as an object, which is
 * never falsy, so it passes; this rule reports it as the number it is. It
 * walks the same places: a `&&` in a JSX expression, both branches of a
 * ternary, and a local variable that holds such an expression.
 */
export const noLeakedBrandedNumber = createRule({
  name: 'no-leaked-branded-number',
  meta: {
    type: 'problem',
    docs: {
      description:
        'The left side of a && in JSX is not a branded number or bigint that may be zero',
    },
    messages: {
      leaked:
        '`{{text}}` is a branded {{kind}}, so a zero renders `0`. Make the left side of && a boolean, such as `{{text}} != null && ...`.',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    const kindOf = (
      node: TSESTree.Expression,
    ): 'number' | 'bigint' | undefined => {
      const type = checker.getTypeAtLocation(
        services.esTreeNodeToTSNodeMap.get(node),
      )
      return brandedKind(checker.getBaseConstraintOfType(type) ?? type)
    }

    const findingsIn = (
      node: TSESTree.Node,
      seen: ReadonlySet<string>,
    ): ReadonlyArray<Finding> => {
      if (
        node.type === AST_NODE_TYPES.LogicalExpression &&
        node.operator === '&&'
      ) {
        const leftSide = operandsOf(node.left).flatMap(
          (operand): ReadonlyArray<Finding> => {
            if (isNegation(operand)) return []
            const kind = kindOf(operand)
            return kind === undefined ? [] : [{ node: operand, kind }]
          },
        )
        return [...leftSide, ...findingsIn(node.right, seen)]
      }
      if (node.type === AST_NODE_TYPES.ConditionalExpression) {
        return [
          ...findingsIn(node.consequent, seen),
          ...findingsIn(node.alternate, seen),
        ]
      }
      if (node.type === AST_NODE_TYPES.Identifier && !seen.has(node.name)) {
        const definition = ASTUtils.findVariable(
          context.sourceCode.getScope(node),
          node.name,
        )?.defs[0]?.node
        return definition?.type === AST_NODE_TYPES.VariableDeclarator &&
          definition.init !== null
          ? findingsIn(definition.init, new Set([...seen, node.name]))
          : []
      }
      return []
    }

    const report = (
      sourceCode: Readonly<TSESLint.SourceCode>,
      finding: Finding,
    ): void =>
      context.report({
        node: finding.node,
        messageId: 'leaked',
        data: { text: sourceCode.getText(finding.node), kind: finding.kind },
      })

    return {
      JSXExpressionContainer(container) {
        if (container.expression.type === AST_NODE_TYPES.JSXEmptyExpression)
          return
        for (const finding of findingsIn(container.expression, new Set())) {
          report(context.sourceCode, finding)
        }
      },
    }
  },
})
