import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import tseslint from 'typescript-eslint'

type Rule = TSESLint.RuleModule<string, ReadonlyArray<unknown>>
type Context = Readonly<TSESLint.RuleContext<string, ReadonlyArray<unknown>>>
type Descriptor = TSESLint.ReportDescriptor<string>

const isRule = (value: unknown): value is Rule =>
  typeof value === 'object' &&
  value !== null &&
  'create' in value &&
  typeof value.create === 'function'

const AUTO_ACCESSORS: ReadonlySet<string> = new Set([
  AST_NODE_TYPES.AccessorProperty,
  AST_NODE_TYPES.TSAbstractAccessorProperty,
])

/** The type check the rule's `types: ['boolean']` makes for a class field. */
const holdsBoolean = (context: Context, key: TSESTree.Node): boolean => {
  const services = ESLintUtils.getParserServices(context)
  const checker = services.program.getTypeChecker()
  const type = services.getTypeAtLocation(key).getNonNullableType()
  return (
    checker.typeToString(
      checker.getWidenedType(checker.getBaseTypeOfLiteralType(type)),
    ) === 'boolean'
  )
}

/** A finding at the name of an auto-accessor whose value is not a boolean. */
const onOtherAutoAccessor = (
  context: Context,
  descriptor: Descriptor,
): boolean =>
  'node' in descriptor &&
  'parent' in descriptor.node &&
  AUTO_ACCESSORS.has(descriptor.node.parent.type) &&
  !holdsBoolean(context, descriptor.node)

/**
 * typescript-eslint's naming-convention applies a `types` filter to class
 * fields and classic accessors but not to auto-accessors, so the boolean entry
 * would hold `accessor count = 2` to the boolean prefix. This rule is the same
 * rule with that filter carried over: it drops a finding on an auto-accessor
 * whose value is not a boolean, and keeps every other.
 */
const withBooleanAutoAccessors = (rule: Rule): Rule => ({
  ...rule,
  create(context) {
    const report = (descriptor: Descriptor): void => {
      if (!onOtherAutoAccessor(context, descriptor)) context.report(descriptor)
    }
    const filtered: Context = Object.create(context, {
      report: { value: report },
    })
    return rule.create(filtered)
  },
})

const installedRules: Readonly<Record<string, unknown>> = Object(
  Reflect.get(tseslint.plugin, 'rules'),
)
const namingConvention = installedRules['naming-convention']

/**
 * typescript-eslint's plugin, with naming-convention's `types` filter reaching
 * auto-accessors; eslintConfig checks it with asPlugin.
 */
export const typescriptEslintPlugin: unknown = {
  ...tseslint.plugin,
  rules: {
    ...installedRules,
    'naming-convention': isRule(namingConvention)
      ? withBooleanAutoAccessors(namingConvention)
      : namingConvention,
  },
}
