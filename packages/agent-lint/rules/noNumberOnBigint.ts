import {
  AST_NODE_TYPES,
  ASTUtils,
  ESLintUtils,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match, P } from 'ts-pattern'
import ts from 'typescript'
import { createRule } from './create.ts'

const mayBeBigint = (type: ts.Type): boolean =>
  type.isUnion()
    ? type.types.some(mayBeBigint)
    : (type.getFlags() & ts.TypeFlags.BigIntLike) !== 0

/**
 * Values that are times, durations, block numbers, nonces, chain ids or gas
 * overheads, never token amounts. A gas overhead is a `uint48`, which
 * viem's ABI types and the Rhinestone session type as `number`. A role
 * bitmap (`fuses`), a status code or an age is not among them: those stay
 * bigint.
 */
const TIME_OR_COUNT =
  /(?:timestamp|expiry|expires|seconds|duration|period|deadline|validUntil|elapsed|block|blockNumber|nonce|chainId|overhead)$/iu

/**
 * camelCase names that end in a time word (expiryDate, graceEndsAt,
 * formatUtc), and a signature's `v`, a `uint8` that viem's ABI types as
 * `number`. Case matters here: `update` is not a date.
 */
const TIME_WORD = /(?:[a-z0-9](?:Date|At|Utc)|^(?:date|v))$/u

const isNotAnAmount = (name: string | undefined): boolean =>
  name !== undefined && (TIME_OR_COUNT.test(name) || TIME_WORD.test(name))

/** The last name in `a.b.c`, `a?.b`, `a ?? b`, `a.b()` or `a!`: the thing the value is called. */
const lastName = (node: TSESTree.Node): string | undefined =>
  match(node)
    .with({ type: AST_NODE_TYPES.Identifier }, (identifier) => identifier.name)
    .with({ type: AST_NODE_TYPES.MemberExpression }, (member) =>
      member.property.type === AST_NODE_TYPES.Identifier
        ? member.property.name
        : undefined,
    )
    .with({ type: AST_NODE_TYPES.CallExpression }, (call) =>
      lastName(call.callee),
    )
    .with({ type: AST_NODE_TYPES.LogicalExpression }, (logical) =>
      lastName(logical.left),
    )
    .with(
      {
        type: P.union(
          AST_NODE_TYPES.ChainExpression,
          AST_NODE_TYPES.TSNonNullExpression,
          AST_NODE_TYPES.TSAsExpression,
        ),
      },
      (wrapper) => lastName(wrapper.expression),
    )
    .otherwise(() => undefined)

/** The function a `return` leaves, by name: its own, or the variable it is assigned to. */
const returnedFrom = (node: TSESTree.Node): string | undefined => {
  const parent = node.parent
  if (parent === undefined) return undefined
  return match(parent)
    .with(
      { type: AST_NODE_TYPES.FunctionDeclaration },
      (declaration) => declaration.id?.name,
    )
    .with(
      {
        type: P.union(
          AST_NODE_TYPES.FunctionExpression,
          AST_NODE_TYPES.ArrowFunctionExpression,
        ),
      },
      (expression) =>
        expression.parent.type === AST_NODE_TYPES.VariableDeclarator
          ? lastName(expression.parent.id)
          : undefined,
    )
    .otherwise(() => returnedFrom(parent))
}

/**
 * What the number is kept as: the variable or property it is assigned to
 * (through `?:`), the function that returns it, or the function it is handed to.
 */
const receiverName = (node: TSESTree.Node): string | undefined => {
  const parent = node.parent
  if (parent === undefined) return undefined
  return match(parent)
    .with({ type: AST_NODE_TYPES.VariableDeclarator }, (declarator) =>
      declarator.init === node ? lastName(declarator.id) : undefined,
    )
    .with({ type: AST_NODE_TYPES.Property }, (property) =>
      property.value === node && !property.computed
        ? lastName(property.key)
        : undefined,
    )
    .with({ type: AST_NODE_TYPES.ConditionalExpression }, (conditional) =>
      conditional.test === node ? undefined : receiverName(conditional),
    )
    .with({ type: AST_NODE_TYPES.CallExpression }, (call) =>
      call.arguments.some((argument) => argument === node)
        ? lastName(call.callee)
        : undefined,
    )
    .with({ type: AST_NODE_TYPES.ReturnStatement }, (statement) =>
      returnedFrom(statement),
    )
    .otherwise(() => undefined)
}

const isThousand = (node: TSESTree.Node): boolean =>
  node.type === 'Literal' && node.value === 1000

/** `10 ** n` or `10n ** n`: the scale between raw units and the unit a person reads. */
const isPowerOfTen = (node: TSESTree.Node): boolean =>
  node.type === 'BinaryExpression' &&
  node.operator === '**' &&
  node.left.type === 'Literal' &&
  (node.left.raw === '10' || node.left.raw === '10n')

/** A timestamp handed to Date or scaled to milliseconds. */
const isTimestampUse = (call: TSESTree.CallExpression): boolean => {
  const parent = call.parent
  if (parent?.type === 'NewExpression') {
    return parent.callee.type === 'Identifier' && parent.callee.name === 'Date'
  }
  return (
    parent?.type === 'BinaryExpression' &&
    (parent.operator === '*' || parent.operator === '/') &&
    (isThousand(parent.left) || isThousand(parent.right))
  )
}

/** An amount scaled into the unit a person reads: `Number(raw) / 10 ** d` or `Number(raw / 10n ** d)`. */
const isScaledForDisplay = (
  call: TSESTree.CallExpression,
  argument: TSESTree.Node,
): boolean => {
  const parent = call.parent
  const isScaledAfter =
    parent?.type === 'BinaryExpression' &&
    parent.operator === '/' &&
    parent.left === call &&
    isPowerOfTen(parent.right)
  const isScaledBefore =
    argument.type === 'BinaryExpression' &&
    argument.operator === '/' &&
    isPowerOfTen(argument.right)
  return isScaledAfter || isScaledBefore
}

const COMPARISONS: ReadonlySet<string> = new Set([
  '<',
  '>',
  '<=',
  '>=',
  '===',
  '!==',
  '==',
  '!=',
])

const isZero = (node: TSESTree.Node): boolean =>
  node.type === AST_NODE_TYPES.Literal && node.value === 0

/** `Number(a - b) > 0` and the like: only the sign is read. */
const isComparedWithZero = (call: TSESTree.CallExpression): boolean => {
  const parent = call.parent
  return (
    parent?.type === AST_NODE_TYPES.BinaryExpression &&
    COMPARISONS.has(parent.operator) &&
    isZero(parent.left === call ? parent.right : parent.left)
  )
}

/** The function `call` is returned from: an arrow's body, or a `return` inside a function. */
const functionReturning = (
  call: TSESTree.CallExpression,
): TSESTree.Node | undefined => {
  const parent = call.parent
  if (parent?.type === AST_NODE_TYPES.ArrowFunctionExpression) return parent
  if (parent?.type !== AST_NODE_TYPES.ReturnStatement) return undefined
  const block = parent.parent
  const owner = block?.parent
  return block?.type === AST_NODE_TYPES.BlockStatement &&
    (owner?.type === AST_NODE_TYPES.ArrowFunctionExpression ||
      owner?.type === AST_NODE_TYPES.FunctionExpression)
    ? owner
    : undefined
}

const SORTS: ReadonlySet<string> = new Set(['sort', 'toSorted'])

/** `list.sort((a, b) => Number(a - b))`: the comparator's sign. */
const isSortComparatorReturn = (call: TSESTree.CallExpression): boolean => {
  const comparator = functionReturning(call)
  const sortCall = comparator?.parent
  return (
    sortCall?.type === AST_NODE_TYPES.CallExpression &&
    sortCall.arguments[0] === comparator &&
    sortCall.callee.type === AST_NODE_TYPES.MemberExpression &&
    sortCall.callee.property.type === AST_NODE_TYPES.Identifier &&
    SORTS.has(sortCall.callee.property.name)
  )
}

/** The sign of a bigint difference, where only the sign is used. */
const isSignOfDifference = (
  call: TSESTree.CallExpression,
  argument: TSESTree.Node,
): boolean =>
  argument.type === AST_NODE_TYPES.BinaryExpression &&
  argument.operator === '-' &&
  (isSortComparatorReturn(call) || isComparedWithZero(call))

/**
 * Conversions that are not chain arithmetic: a timestamp handed to Date or
 * scaled to milliseconds, the sign of a bigint difference (a sort
 * comparator's return, or compared with 0), an
 * amount scaled by `10 ** decimals` into the unit a person reads, or a value
 * named as a time, duration, block number, nonce, chain id, gas overhead or
 * signature `v`.
 */
const isSafeConversion = (
  call: TSESTree.CallExpression,
  argument: TSESTree.Node,
): boolean =>
  isTimestampUse(call) ||
  isScaledForDisplay(call, argument) ||
  isSignOfDifference(call, argument) ||
  isNotAnAmount(lastName(argument)) ||
  isNotAnAmount(receiverName(call))

/** A number written in the code: `5`, `0x10`, `1e18`, or one of these negated. */
const isNumberLiteral = (node: TSESTree.Node): boolean =>
  (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'number') ||
  (node.type === AST_NODE_TYPES.UnaryExpression &&
    node.operator === '-' &&
    isNumberLiteral(node.argument))

/**
 * web3.md "Use BigInt for every blockchain numeric value" (Must): `Number()` on
 * a bigint amount loses precision above 2^53 and moves chain arithmetic into
 * floats. Values named as times, durations, block numbers, nonces and chain
 * ids convert, since the rule cannot tell their display from arithmetic, and
 * so do a gas overhead and a signature `v`, which viem's ABI types want as a
 * `number`; a role bitmap, status code or age does not.
 * An amount scaled by `10 ** decimals` into the unit a person reads converts
 * too (STYLEGUIDE.md "BigInt Handling": a value derived only for display may
 * be a number). The
 * rule cannot see what happens to the number afterwards: it reads names and
 * the shape of the expression. web3.md "Use BigInt for every blockchain
 * numeric value": literals carry the `n` suffix, so `BigInt(5)` is `5n`.
 */
export const noNumberOnBigint = createRule({
  name: 'no-number-on-bigint',
  meta: {
    type: 'problem',
    docs: { description: 'Do not convert a bigint amount with Number()' },
    messages: {
      converted:
        'Keep chain quantities as bigint: Number() loses precision above 2^53. Do the arithmetic in bigint and format for display with formatUnits or formatEther.',
      literal:
        'Write a bigint literal with the n suffix (5n, 10n ** 18n), not BigInt() of a number.',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    /** The global BigInt, not a local of the same name. */
    const isGlobalBigInt = (call: TSESTree.CallExpression): boolean => {
      if (
        call.callee.type !== AST_NODE_TYPES.Identifier ||
        call.callee.name !== 'BigInt'
      ) {
        return false
      }
      const variable = ASTUtils.findVariable(
        context.sourceCode.getScope(call),
        'BigInt',
      )
      return variable === null || variable.defs.length === 0
    }

    return {
      CallExpression(call) {
        const [argument] = call.arguments
        if (
          argument !== undefined &&
          isNumberLiteral(argument) &&
          isGlobalBigInt(call)
        ) {
          context.report({ node: call, messageId: 'literal' })
          return
        }
        if (
          call.callee.type !== 'Identifier' ||
          call.callee.name !== 'Number' ||
          argument === undefined ||
          argument.type === 'SpreadElement' ||
          isSafeConversion(call, argument)
        ) {
          return
        }
        const type = checker.getTypeAtLocation(
          services.esTreeNodeToTSNodeMap.get(argument),
        )
        if (mayBeBigint(type)) {
          context.report({ node: call, messageId: 'converted' })
        }
      },
    }
  },
})
