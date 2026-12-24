import {
  AST_NODE_TYPES,
  ESLintUtils,
  type ParserServicesWithTypeInformation,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match } from 'ts-pattern'
import ts from 'typescript'
import {
  ARRAY_MUTATING_METHODS,
  calleeName,
  descendants,
  isAbsent,
} from './ast.ts'
import { isQueryCoreDeclaration } from './clientQueryOptions.ts'
import { createRule } from './create.ts'
import { namedOwner } from './independentQueryErrors.ts'

const EFFECT_HOOKS: ReadonlySet<string> = new Set([
  'useEffect',
  'useLayoutEffect',
])

const MUTATION_STATES: ReadonlySet<string> = new Set([
  'isSuccess',
  'isError',
  'data',
  'error',
])

/** query-core's mutation results, which every `use…Mutation` hook returns. */
const MUTATION_RESULT = /^MutationObserver[A-Za-z]*Result$/u

type Context = {
  readonly services: ParserServicesWithTypeInformation
  readonly checker: ts.TypeChecker
  readonly sourceCode: Readonly<TSESLint.SourceCode>
}

/** A read of a mutation's state, and the mutation it was read from. */
type StateRead = {
  readonly mutation: TSESTree.Node
  /** True for the reads the plugin knows: `name.state`, and a destructured `isSuccess` or `isError` under its own name. */
  readonly isPluginShape: boolean
}

/** The destructured names plugin/no-effect-on-mutation-state follows. */
const PLUGIN_NAMES: ReadonlySet<string> = new Set(['isSuccess', 'isError'])

/** True when every declaration of the value's `state` is one of query-core's mutation results. */
const isMutationResult = (
  node: TSESTree.Node,
  state: string,
  context: Context,
): boolean => {
  const type = context.checker.getNonNullableType(
    context.checker.getTypeAtLocation(
      context.services.esTreeNodeToTSNodeMap.get(node),
    ),
  )
  const declarations =
    context.checker.getPropertyOfType(type, state)?.getDeclarations() ?? []
  return (
    declarations.length > 0 &&
    declarations.every(
      (declaration) =>
        isQueryCoreDeclaration(declaration) &&
        MUTATION_RESULT.test(namedOwner(declaration) ?? ''),
    )
  )
}

const variableOf = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESLint.Scope.Variable | null | undefined =>
  sourceCode
    .getScope(identifier)
    .references.find((reference) => reference.identifier === identifier)
    ?.resolved

/** `mutation.isSuccess` or `mutation?.data` on a mutation result. */
const memberRead = (
  node: TSESTree.MemberExpression,
  context: Context,
): StateRead | undefined =>
  !node.computed &&
  node.property.type === AST_NODE_TYPES.Identifier &&
  MUTATION_STATES.has(node.property.name) &&
  isMutationResult(node.object, node.property.name, context)
    ? {
        mutation: node.object,
        isPluginShape: node.object.type === AST_NODE_TYPES.Identifier,
      }
    : undefined

/** The property a destructured name was bound from: `error` in `const { error: saveError } = …`. */
const boundProperty = (
  pattern: TSESTree.ObjectPattern,
  name: TSESTree.Node,
): TSESTree.Property | undefined =>
  pattern.properties.flatMap((property) => {
    if (
      property.type !== AST_NODE_TYPES.Property ||
      property.computed ||
      property.key.type !== AST_NODE_TYPES.Identifier
    ) {
      return []
    }
    const value = match(property.value)
      .with(
        { type: AST_NODE_TYPES.AssignmentPattern },
        (withDefault) => withDefault.left,
      )
      .otherwise((bound) => bound)
    return value === name ? [property] : []
  })[0]

/** A name destructured from a value: `{ error: saveError } = save` gives `error`, its property and `save`. */
type Destructured = {
  readonly field: string
  readonly property: TSESTree.Property | undefined
  readonly value: TSESTree.Expression
}

const destructured = (
  identifier: TSESTree.Identifier,
  context: Context,
): Destructured | undefined => {
  const definitions = variableOf(identifier, context.sourceCode)?.defs ?? []
  const definition = definitions[0]
  if (
    definitions.length !== 1 ||
    definition?.node.type !== AST_NODE_TYPES.VariableDeclarator ||
    definition.node.id.type !== AST_NODE_TYPES.ObjectPattern ||
    isAbsent(definition.node.init)
  ) {
    return undefined
  }
  const property = boundProperty(definition.node.id, definition.name)
  const field = match(property?.key)
    .with({ type: AST_NODE_TYPES.Identifier }, (key) => key.name)
    .otherwise(() => '')
  return { field, property, value: definition.node.init }
}

/** A name destructured from a mutation result's state: `isSuccess` of `const { isSuccess } = useSaveMutation()`. */
const destructuredRead = (
  identifier: TSESTree.Identifier,
  context: Context,
): StateRead | undefined => {
  const binding = destructured(identifier, context)
  return binding !== undefined &&
    MUTATION_STATES.has(binding.field) &&
    isMutationResult(binding.value, binding.field, context)
    ? {
        mutation: binding.value,
        isPluginShape:
          binding.property?.shorthand === true &&
          PLUGIN_NAMES.has(binding.field),
      }
    : undefined
}

/** React's ref objects, by the interface that declares `current`. */
const REF_OBJECTS: ReadonlySet<string> = new Set([
  'RefObject',
  'MutableRefObject',
])

/** Calls that only schedule or cancel other work; that work is judged on its own. */
const SCHEDULERS: ReadonlySet<string> = new Set([
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'setTimeout',
  'clearTimeout',
  'queueMicrotask',
])

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['window', 'globalThis'])

/** The language's own conversions, which only read their argument. */
const CONVERSIONS: ReadonlySet<string> = new Set([
  'String',
  'Number',
  'Boolean',
])

const typeOf = (node: TSESTree.Node, context: Context): ts.Type =>
  context.checker.getNonNullableType(
    context.checker.getTypeAtLocation(
      context.services.esTreeNodeToTSNodeMap.get(node),
    ),
  )

const isRef = (node: TSESTree.Node, context: Context): boolean => {
  const declarations =
    typeOf(node, context).getProperty('current')?.getDeclarations() ?? []
  return (
    declarations.length > 0 &&
    declarations.every((declaration) =>
      REF_OBJECTS.has(namedOwner(declaration) ?? ''),
    )
  )
}

/** The methods that move focus to an element or scroll it into view. */
const PAGE_METHODS: ReadonlySet<string> = new Set(['focus', 'scrollIntoView'])

/** `Element`, or an interface built on it such as `HTMLParagraphElement`. */
const isElementType = (type: ts.Type, checker: ts.TypeChecker): boolean => {
  if (type.isUnion()) {
    return type.types.every((member) => isElementType(member, checker))
  }
  return (
    type.getSymbol()?.getName() === 'Element' ||
    (type.isClassOrInterface() &&
      (checker.getBaseTypes(type) ?? []).some((base) =>
        isElementType(base, checker),
      ))
  )
}

/** A DOM element a ref holds: `alertRef.current`, or a `const` bound to it. */
const isRefElement = (
  node: TSESTree.Node,
  context: Context,
  seen: ReadonlySet<TSESTree.Node> = new Set(),
): boolean =>
  !seen.has(node) &&
  match(node)
    .with(
      { type: AST_NODE_TYPES.ChainExpression },
      { type: AST_NODE_TYPES.TSNonNullExpression },
      (wrapper) => isRefElement(wrapper.expression, context, seen),
    )
    .with(
      {
        type: AST_NODE_TYPES.MemberExpression,
        computed: false,
        property: { type: AST_NODE_TYPES.Identifier, name: 'current' },
      },
      (member) =>
        isRef(member.object, context) &&
        isElementType(typeOf(member, context), context.checker),
    )
    .with({ type: AST_NODE_TYPES.Identifier }, (identifier) => {
      const definitions = variableOf(identifier, context.sourceCode)?.defs ?? []
      const definition = definitions[0]
      return (
        definitions.length === 1 &&
        definition?.node.type === AST_NODE_TYPES.VariableDeclarator &&
        definition.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
        definition.parent.kind === 'const' &&
        definition.node.id === definition.name &&
        !isAbsent(definition.node.init) &&
        isRefElement(
          definition.node.init,
          context,
          new Set([...seen, identifier]),
        )
      )
    })
    .otherwise(() => false)

/** A method that only reads a string, number, boolean or array: `message.includes('x')`. */
const isReadingMethod = (
  member: TSESTree.MemberExpression,
  context: Context,
): boolean => {
  const type = typeOf(member.object, context)
  const isPrimitive =
    (type.getFlags() &
      (ts.TypeFlags.StringLike |
        ts.TypeFlags.NumberLike |
        ts.TypeFlags.BooleanLike |
        ts.TypeFlags.BigIntLike)) !==
    0
  return (
    isPrimitive ||
    (context.checker.isArrayType(type) &&
      !ARRAY_MUTATING_METHODS.has(calleeName(member) ?? ''))
  )
}

/** `requestAnimationFrame(…)` or `window.setTimeout(…)`. */
const isScheduler = (callee: TSESTree.Node): boolean =>
  SCHEDULERS.has(calleeName(callee) ?? '') &&
  match(callee)
    .with({ type: AST_NODE_TYPES.Identifier }, () => true)
    .with(
      {
        type: AST_NODE_TYPES.MemberExpression,
        object: { type: AST_NODE_TYPES.Identifier },
      },
      (member) => GLOBAL_OBJECTS.has(member.object.name),
    )
    .otherwise(() => false)

/** `String(value)`, the built-in one and not a name of the file's own. */
const isConversion = (callee: TSESTree.Node, context: Context): boolean =>
  callee.type === AST_NODE_TYPES.Identifier &&
  CONVERSIONS.has(callee.name) &&
  (variableOf(callee, context.sourceCode)?.defs.length ?? 0) === 0

/** `save.reset()` or a destructured `reset()` of a mutation: it clears the mutation's own state. */
const isMutationReset = (callee: TSESTree.Node, context: Context): boolean =>
  match(callee)
    .with(
      { type: AST_NODE_TYPES.MemberExpression },
      (member) =>
        calleeName(member) === 'reset' &&
        isMutationResult(member.object, 'reset', context),
    )
    .with({ type: AST_NODE_TYPES.Identifier }, (identifier) => {
      const binding = destructured(identifier, context)
      return (
        binding?.field === 'reset' &&
        isMutationResult(binding.value, 'reset', context)
      )
    })
    .otherwise(() => false)

const isPageWorkCall = (
  call: TSESTree.CallExpression,
  context: Context,
): boolean =>
  match(call.callee)
    .with(
      { type: AST_NODE_TYPES.MemberExpression },
      (member) =>
        (PAGE_METHODS.has(calleeName(member) ?? '') &&
          isRefElement(member.object, context)) ||
        isReadingMethod(member, context) ||
        isScheduler(member) ||
        isMutationReset(member, context),
    )
    .otherwise(
      (callee) =>
        isScheduler(callee) ||
        isConversion(callee, context) ||
        isMutationReset(callee, context),
    )

/**
 * True when all the effect does is move focus to, or scroll into view, a DOM
 * element a ref holds, or clear the mutation's own state: work that needs the
 * committed page, which onSuccess and onError run before. Any other call on
 * the element (a click, a submit), setting state, navigating, a toast, an
 * invalidation, a mutate, a call of a prop or an assignment is something else.
 */
const doesOnlyPageWork = (callback: TSESTree.Node, context: Context): boolean =>
  descendants(callback, context.sourceCode.visitorKeys).every((node) =>
    match(node)
      .with({ type: AST_NODE_TYPES.CallExpression }, (call) =>
        isPageWorkCall(call, context),
      )
      .with(
        { type: AST_NODE_TYPES.AssignmentExpression },
        { type: AST_NODE_TYPES.UpdateExpression },
        { type: AST_NODE_TYPES.NewExpression },
        { type: AST_NODE_TYPES.TaggedTemplateExpression },
        { type: AST_NODE_TYPES.UnaryExpression, operator: 'delete' },
        () => false,
      )
      .otherwise(() => true),
  )

/** The call that made the mutation a read names: its variable's initialiser, or the expression itself. */
const madeBy = (
  mutation: TSESTree.Node,
  context: Context,
): TSESTree.Node | null | undefined =>
  match(mutation)
    .with({ type: AST_NODE_TYPES.Identifier }, (identifier) =>
      match(variableOf(identifier, context.sourceCode)?.defs[0]?.node)
        .with(
          { type: AST_NODE_TYPES.VariableDeclarator },
          (declarator) => declarator.init,
        )
        .otherwise(() => undefined),
    )
    .otherwise((expression) => expression)

/**
 * plugin/no-effect-on-mutation-state reports an effect on a mutation that a
 * bare `useMutation(` call made in the same function, read by its name or as
 * a destructured `isSuccess` or `isError`; this rule leaves it to the plugin.
 */
const isPluginsMutation = (read: StateRead, context: Context): boolean =>
  read.isPluginShape &&
  match(madeBy(read.mutation, context))
    .with(
      {
        type: AST_NODE_TYPES.CallExpression,
        callee: { type: AST_NODE_TYPES.Identifier, name: 'useMutation' },
      },
      () => true,
    )
    .otherwise(() => false)

/** Every read of a mutation's state under `root`. */
const stateReads = (
  root: TSESTree.Node,
  context: Context,
): ReadonlyArray<StateRead> =>
  descendants(root, context.sourceCode.visitorKeys).flatMap((node) => {
    const read = match(node)
      .with({ type: AST_NODE_TYPES.MemberExpression }, (member) =>
        memberRead(member, context),
      )
      .with({ type: AST_NODE_TYPES.Identifier }, (identifier) =>
        destructuredRead(identifier, context),
      )
      .otherwise(() => undefined)
    return read === undefined ? [] : [read]
  })

/**
 * tanstack-query.md "Handle a mutation's result in the mutation, not a
 * useEffect": no effect reacts to a mutation's isSuccess, isError, data or
 * error. The mutation is known by its type, so this finds one a custom
 * `use…Mutation` hook made, or one passed in, which
 * plugin/no-effect-on-mutation-state cannot see; an effect on a mutation that
 * `useMutation(` made in the same function stays that plugin's. An effect that
 * only moves focus or scrolls through a ref to a DOM element passes: the node it
 * needs is not on the page yet when onSuccess or onError runs.
 */
export const noEffectOnMutationResult = createRule({
  name: 'no-effect-on-mutation-result',
  meta: {
    type: 'problem',
    docs: {
      description: "Do not react to a mutation's state in an effect",
    },
    messages: {
      effect:
        "Move this consequence into the mutation's onSuccess or onError, on its options or on the mutate call.",
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const typed: Context = {
      services,
      checker: services.program.getTypeChecker(),
      sourceCode: context.sourceCode,
    }
    return {
      CallExpression(node) {
        if (!EFFECT_HOOKS.has(calleeName(node.callee) ?? '')) return
        const reads = node.arguments.flatMap((argument) =>
          stateReads(argument, typed),
        )
        const [callback] = node.arguments
        if (
          reads.length > 0 &&
          !reads.some((read) => isPluginsMutation(read, typed)) &&
          (callback === undefined || !doesOnlyPageWork(callback, typed))
        ) {
          context.report({ node, messageId: 'effect' })
        }
      },
    }
  },
})
