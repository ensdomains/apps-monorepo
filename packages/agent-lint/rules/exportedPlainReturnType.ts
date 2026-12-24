import {
  AST_NODE_TYPES,
  ASTUtils,
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match, P } from 'ts-pattern'
import ts from 'typescript'
import { descendants, type FunctionNode, isFunction } from './ast.ts'
import { createRule } from './create.ts'

/** A wide plain value: a boolean (or one of its two values), a string, a number, a bigint or nothing. */
const WIDE =
  ts.TypeFlags.Boolean |
  ts.TypeFlags.BooleanLiteral |
  ts.TypeFlags.String |
  ts.TypeFlags.Number |
  ts.TypeFlags.BigInt |
  ts.TypeFlags.Void
const NOTHING = ts.TypeFlags.Void | ts.TypeFlags.Undefined | ts.TypeFlags.Null
const LITERAL =
  ts.TypeFlags.StringLiteral |
  ts.TypeFlags.NumberLiteral |
  ts.TypeFlags.BigIntLiteral

const partsOf = (type: ts.Type): ReadonlyArray<ts.Type> =>
  type.isUnion() ? type.types : [type]

const hasFlag = (type: ts.Type, flags: ts.TypeFlags): boolean =>
  (type.flags & flags) !== 0

/**
 * True for a wide plain value, nothing, or a union of these that may also
 * hold literals and nothing: `boolean`, `string | undefined`, `void`. An
 * enum member, a template literal type such as viem's `0x${string}`, a
 * branded intersection and anything holding an object is a type someone
 * named. So is a union of literals alone (`'en' | 'sv'`, two route paths),
 * whose right name may live in a library, so it is left to the reader.
 */
const isPlain = (type: ts.Type): boolean => {
  const parts = partsOf(type)
  const isEachPlain = parts.every(
    (part) =>
      hasFlag(part, WIDE | NOTHING | LITERAL) &&
      !hasFlag(part, ts.TypeFlags.EnumLiteral),
  )
  const isNothing = parts.every((part) => hasFlag(part, NOTHING))
  return isEachPlain && (isNothing || parts.some((part) => hasFlag(part, WIDE)))
}

/** A generic type given its arguments, such as `Array<T>` or `Promise<string>`. */
const isTypeReference = (type: ts.Type): type is ts.TypeReference =>
  'target' in type

/** True when the type mentions a type parameter anywhere: a generic left it to its caller. */
const mentionsTypeParameter = (
  type: ts.Type,
  checker: ts.TypeChecker,
  seen: ReadonlySet<ts.Type> = new Set(),
): boolean => {
  if (seen.has(type)) return false
  if (hasFlag(type, ts.TypeFlags.Instantiable)) return true
  const next = new Set([...seen, type])
  const inner = [
    ...(type.isUnionOrIntersection() ? type.types : []),
    ...(type.aliasTypeArguments ?? []),
    ...(isTypeReference(type) ? checker.getTypeArguments(type) : []),
  ]
  return inner.some((part) => mentionsTypeParameter(part, checker, next))
}

/** The values a function returns: an arrow's expression body, or each `return` of its own body. */
const returnedValues = (
  functionNode: FunctionNode,
  keys: TSESLint.SourceCode.VisitorKeys,
): ReadonlyArray<TSESTree.Node> =>
  match(functionNode.body)
    .with({ type: AST_NODE_TYPES.BlockStatement }, (block) =>
      descendants(
        block,
        keys,
        (child) => isFunction(child) || child.type === AST_NODE_TYPES.ClassBody,
      ).flatMap((node) =>
        match(node)
          .with(
            {
              type: AST_NODE_TYPES.ReturnStatement,
              argument: P.nonNullable,
            },
            (returned) => [returned.argument],
          )
          .otherwise(() => []),
      ),
    )
    .otherwise((expression) => [expression])

const isPascalCase = (name: string): boolean => /^[A-Z]/.test(name)

type ExportedFunction = {
  readonly name: TSESTree.Identifier | null
  readonly function: FunctionNode
}

/** The functions a declaration exports with no return type and no type on their `const`. */
const unannotatedFunctions = (
  declaration: TSESTree.Node | null | undefined,
): ReadonlyArray<ExportedFunction> =>
  match(declaration)
    .with(
      { type: AST_NODE_TYPES.FunctionDeclaration, returnType: P.nullish },
      (declared) => [{ name: declared.id, function: declared }],
    )
    .with(
      { type: AST_NODE_TYPES.VariableDeclaration, kind: 'const' },
      (variables) =>
        variables.declarations.flatMap((declarator) =>
          match(declarator)
            .with(
              {
                id: {
                  type: AST_NODE_TYPES.Identifier,
                  typeAnnotation: P.nullish,
                },
                init: {
                  type: P.union(
                    AST_NODE_TYPES.ArrowFunctionExpression,
                    AST_NODE_TYPES.FunctionExpression,
                  ),
                  returnType: P.nullish,
                },
              },
              (plain) => [{ name: plain.id, function: plain.init }],
            )
            .otherwise(() => []),
        ),
    )
    .otherwise(() => [])

/** Names the file declares overload signatures for: their signatures state the types. */
const overloadedNames = (program: TSESTree.Program): ReadonlySet<string> =>
  new Set(
    program.body.flatMap((statement) =>
      match(
        statement.type === AST_NODE_TYPES.ExportNamedDeclaration ||
          statement.type === AST_NODE_TYPES.ExportDefaultDeclaration
          ? statement.declaration
          : statement,
      )
        .with(
          {
            type: AST_NODE_TYPES.TSDeclareFunction,
            id: { type: AST_NODE_TYPES.Identifier },
          },
          (declared) => [declared.id.name],
        )
        .otherwise(() => []),
    ),
  )

/**
 * TypeScript README "Type-safety: strict and no holes": an exported function
 * states its parameter types and its return type, and where a library derives
 * the type it is left derived. No library derives a plain value, so an
 * exported function whose inferred return is a boolean, a string, a number, a
 * bigint, nothing, a type predicate, or a union of these (with literals or
 * nothing beside them) states it. Left to the reader: functions returning
 * anything else or a union of literals alone, components (PascalCase names),
 * overloaded functions, and functions that return what a generic call gives
 * (`use(Context)`, `useSearch(…)`, `.unwrapOr(…)`, also through a const or a
 * property of it), whose type the library derives. Missing parameter types
 * are compiler errors under strict mode already.
 */
export const exportedPlainReturnType = createRule({
  name: 'exported-plain-return-type',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'An exported function that returns a plain value states its return type',
    },
    messages: {
      missing:
        "State this exported function's return type, for example `: boolean`.",
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    const keys = context.sourceCode.visitorKeys

    const returnsPlain = (node: FunctionNode): boolean => {
      const signature = checker.getSignatureFromDeclaration(
        services.esTreeNodeToTSNodeMap.get(node),
      )
      if (signature === undefined) return false
      return (
        checker.getTypePredicateOfSignature(signature) !== undefined ||
        isPlain(checker.getReturnTypeOfSignature(signature))
      )
    }

    /** True when the call's own declared return type leaves a type parameter to the caller. */
    const isDerivingCall = (call: TSESTree.CallExpression): boolean => {
      const resolved = checker.getResolvedSignature(
        services.esTreeNodeToTSNodeMap.get(call),
      )
      const declaration = resolved?.getDeclaration()
      if (declaration === undefined) return false
      const declared = checker.getSignatureFromDeclaration(declaration)
      return (
        declared !== undefined &&
        mentionsTypeParameter(declared.getReturnType(), checker)
      )
    }

    /** The const declarator a name is bound to, if any. */
    const constInitOf = (
      identifier: TSESTree.Identifier,
    ): TSESTree.Expression | undefined => {
      const variable = ASTUtils.findVariable(
        context.sourceCode.getScope(identifier),
        identifier,
      )
      const definition = variable?.defs[0]
      if (
        definition?.node.type !== AST_NODE_TYPES.VariableDeclarator ||
        definition.node.parent.kind !== 'const'
      ) {
        return undefined
      }
      return definition.node.init ?? undefined
    }

    /**
     * True when a returned value is, or comes out of, what a generic call
     * gives: through `as`, `!`, `?.`, `await`, a property, either side of
     * `??`, `||`, `&&` or `?:`, and a const it is bound to.
     */
    const isDerived = (
      node: TSESTree.Node,
      seen: ReadonlySet<TSESTree.Node> = new Set(),
    ): boolean => {
      if (seen.has(node)) return false
      const next = new Set([...seen, node])
      return match(node)
        .with({ type: AST_NODE_TYPES.CallExpression }, (call) =>
          isDerivingCall(call),
        )
        .with({ type: AST_NODE_TYPES.MemberExpression }, (member) =>
          isDerived(member.object, next),
        )
        .with({ type: AST_NODE_TYPES.ConditionalExpression }, (conditional) =>
          [conditional.consequent, conditional.alternate].some((branch) =>
            isDerived(branch, next),
          ),
        )
        .with({ type: AST_NODE_TYPES.LogicalExpression }, (logical) =>
          [logical.left, logical.right].some((side) => isDerived(side, next)),
        )
        .with({ type: AST_NODE_TYPES.Identifier }, (identifier) => {
          const init = constInitOf(identifier)
          return init !== undefined && isDerived(init, next)
        })
        .with(
          {
            type: P.union(
              AST_NODE_TYPES.TSAsExpression,
              AST_NODE_TYPES.TSNonNullExpression,
              AST_NODE_TYPES.TSSatisfiesExpression,
              AST_NODE_TYPES.TSTypeAssertion,
              AST_NODE_TYPES.ChainExpression,
            ),
          },
          (wrapper) => isDerived(wrapper.expression, next),
        )
        .with({ type: AST_NODE_TYPES.AwaitExpression }, (awaited) =>
          isDerived(awaited.argument, next),
        )
        .otherwise(() => false)
    }

    return {
      Program(program) {
        const overloaded = overloadedNames(program)
        const exported = program.body.flatMap((statement) =>
          statement.type === AST_NODE_TYPES.ExportNamedDeclaration ||
          statement.type === AST_NODE_TYPES.ExportDefaultDeclaration
            ? unannotatedFunctions(statement.declaration)
            : [],
        )
        for (const { name, function: node } of exported) {
          const isLeftToReader =
            name !== null &&
            (isPascalCase(name.name) || overloaded.has(name.name))
          if (isLeftToReader || !returnsPlain(node)) continue
          if (returnedValues(node, keys).some((value) => isDerived(value))) {
            continue
          }
          context.report({ node: name ?? node, messageId: 'missing' })
        }
      },
    }
  },
})
