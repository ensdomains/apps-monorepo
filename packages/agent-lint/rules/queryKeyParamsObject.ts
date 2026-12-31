import { dirname, resolve } from 'node:path'
import {
  AST_NODE_TYPES,
  ASTUtils,
  ESLintUtils,
  type TSESTree,
} from '@typescript-eslint/utils'
import ts from 'typescript'
import { createRule } from './create.ts'

const FACTORY_MODULE = '@ens-apps/utils/tanstack-query/queryKey'

/** The factory's own file, as a relative import inside packages/utils resolves it. */
const FACTORY_FILE =
  /\/packages\/utils\/src\/tanstack-query\/queryKey(?:\.ts|\.js)?$/u

/** The import `source`, seen from the file `filename`, is the key factory's module. */
const isFactorySource = (source: string, filename: string): boolean =>
  source === FACTORY_MODULE ||
  ((source.startsWith('./') || source.startsWith('../')) &&
    FACTORY_FILE.test(resolve(dirname(filename), source)))

/** A single value as a key's params: a string, number, bigint, boolean, symbol or null. */
const SINGLE_VALUE_FLAGS =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.Null

/** The type is, or holds in a union, a single value, an array or a tuple. */
const isPositionalParams = (checker: ts.TypeChecker, type: ts.Type): boolean =>
  type.isUnion()
    ? type.types.some((member) => isPositionalParams(checker, member))
    : (type.getFlags() & SINGLE_VALUE_FLAGS) !== 0 ||
      checker.isArrayType(type) ||
      checker.isTupleType(type)

/**
 * tanstack-query.md "Build query keys with the object-param key factory": the
 * params of a query key are one named object, not loose positional values.
 * `createQueryKey` from `@ens-apps/utils/tanstack-query/queryKey` does not
 * constrain its params type, so `createQueryKey<'records', string>` builds
 * `['records', 'alice']`, a key that plugin/no-literal-query-keys cannot see.
 * The rule reads the factory's second type argument with the type checker and
 * reports a string, number, bigint, boolean, symbol or null type (literal and
 * template literal forms included), an array or a tuple, alone or in a union.
 * Every other type passes: object types of any form, `void` and `undefined`,
 * `any`, `unknown`, `never` and a type parameter. A `createQueryKey` imported
 * from any other module, or declared locally, is not the factory.
 */
export const queryKeyParamsObject = createRule({
  name: 'query-key-params-object',
  meta: {
    type: 'problem',
    docs: { description: "A key factory's params are one object type" },
    messages: {
      positional:
        "Give this key factory one params object with named fields, such as `createQueryKey<'records', { readonly name: string }>`, not a single value or a tuple.",
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()

    /** The callee is the key factory, imported by name from its module. */
    const isKeyFactory = (callee: TSESTree.Expression): boolean => {
      if (callee.type !== AST_NODE_TYPES.Identifier) return false
      const definition = ASTUtils.findVariable(
        context.sourceCode.getScope(callee),
        callee.name,
      )?.defs[0]
      return (
        definition?.type === 'ImportBinding' &&
        definition.parent.type === AST_NODE_TYPES.ImportDeclaration &&
        definition.node.type === AST_NODE_TYPES.ImportSpecifier &&
        definition.node.imported.type === AST_NODE_TYPES.Identifier &&
        definition.node.imported.name === 'createQueryKey' &&
        isFactorySource(definition.parent.source.value, context.filename)
      )
    }

    return {
      CallExpression(call) {
        const params = call.typeArguments?.params[1]
        if (params === undefined || !isKeyFactory(call.callee)) return
        const type = checker.getTypeAtLocation(
          services.esTreeNodeToTSNodeMap.get(params),
        )
        if (isPositionalParams(checker, type)) {
          context.report({ node: params, messageId: 'positional' })
        }
      },
    }
  },
})
