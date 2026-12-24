import {
  AST_NODE_TYPES,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match, P } from 'ts-pattern'
import { descendants, isFunction, wrapperCall } from './ast.ts'
import { createRule } from './create.ts'
import { componentIdentifier } from './maxComponentProps.ts'

/** A top-level function or const of the file: its name and what it holds. */
type Binding = {
  readonly name: TSESTree.Identifier
  readonly init: TSESTree.Node | undefined
}

const bindingsOf = (
  declaration: TSESTree.Node | null | undefined,
): ReadonlyArray<Binding> =>
  match(declaration)
    .with(
      { type: AST_NODE_TYPES.FunctionDeclaration, id: P.nonNullable },
      (declared) => [{ name: declared.id, init: undefined }],
    )
    .with(
      { type: AST_NODE_TYPES.VariableDeclaration, kind: 'const' },
      (variables) =>
        variables.declarations.flatMap((declarator) =>
          match(declarator.id)
            .with({ type: AST_NODE_TYPES.Identifier }, (name) => [
              { name, init: declarator.init ?? undefined },
            ])
            .otherwise(() => []),
        ),
    )
    .otherwise(() => [])

const topLevelBindings = (
  program: TSESTree.Program,
): ReadonlyMap<string, Binding> =>
  new Map(
    program.body
      .flatMap((statement) =>
        bindingsOf(
          match(statement)
            .with(
              {
                type: P.union(
                  AST_NODE_TYPES.ExportNamedDeclaration,
                  AST_NODE_TYPES.ExportDefaultDeclaration,
                ),
              },
              (exported) => exported.declaration,
            )
            .otherwise(() => statement),
        ),
      )
      .map((binding) => [binding.name.name, binding]),
  )

/** The expression inside any `memo(…)` or `forwardRef(…)` around it. */
const unwrapped = (
  node: TSESTree.Node | undefined,
): TSESTree.Node | undefined =>
  match(node)
    .with({ type: AST_NODE_TYPES.CallExpression }, (call) => {
      const inner = call.arguments[0]
      return inner !== undefined && wrapperCall(inner) === call
        ? unwrapped(inner)
        : call
    })
    .otherwise(() => node)

/** The top-level binding a name refers to, as an export of this file. */
const referenceTo = (
  node: TSESTree.Node | undefined,
  bindings: ReadonlyMap<string, Binding>,
): ReadonlyArray<Binding> =>
  match(node)
    .with({ type: AST_NODE_TYPES.Identifier }, (identifier) => {
      const binding = bindings.get(identifier.name)
      return binding === undefined ? [] : [binding]
    })
    .otherwise(() => [])

/** The bindings a statement exports: by declaration, `export { … }` (no re-export, no type) or `export default`. */
const exportedBindings = (
  statement: TSESTree.ProgramStatement,
  bindings: ReadonlyMap<string, Binding>,
): ReadonlyArray<Binding> =>
  match(statement)
    .with(
      {
        type: AST_NODE_TYPES.ExportNamedDeclaration,
        source: null,
        exportKind: 'value',
      },
      (exported) => [
        ...bindingsOf(exported.declaration),
        ...exported.specifiers.flatMap((specifier) =>
          specifier.exportKind === 'value'
            ? referenceTo(specifier.local, bindings)
            : [],
        ),
      ],
    )
    .with({ type: AST_NODE_TYPES.ExportDefaultDeclaration }, (exported) => [
      ...bindingsOf(exported.declaration),
      ...referenceTo(unwrapped(exported.declaration), bindings),
    ])
    .otherwise(() => [])

/** The component a binding is, or holds by name, also through `memo(…)`, `forwardRef(…)` and aliases. */
const componentBehind = (
  binding: Binding,
  bindings: ReadonlyMap<string, Binding>,
  components: ReadonlySet<TSESTree.Identifier>,
  seen: ReadonlySet<string> = new Set(),
): TSESTree.Identifier | undefined => {
  if (components.has(binding.name)) return binding.name
  const [target] = referenceTo(unwrapped(binding.init), bindings)
  return target === undefined || seen.has(target.name.name)
    ? undefined
    : componentBehind(
        target,
        bindings,
        components,
        new Set([...seen, binding.name.name]),
      )
}

/** An exported component: the name it is exported by, and the component's own name. */
type Exported = {
  readonly name: TSESTree.Identifier
  readonly component: TSESTree.Identifier
}

/** The components the file exports, each once, at its earliest exported name, in the file's order. */
export const exportedComponents = (
  program: TSESTree.Program,
  keys: TSESLint.SourceCode.VisitorKeys,
): ReadonlyArray<Exported> => {
  const bindings = topLevelBindings(program)
  const components: ReadonlySet<TSESTree.Identifier> = new Set(
    descendants(program, keys)
      .filter(isFunction)
      .flatMap((functionNode) => {
        const name = componentIdentifier(functionNode, keys)
        return name === undefined ? [] : [name]
      }),
  )
  const exported = program.body
    .flatMap((statement) => exportedBindings(statement, bindings))
    .flatMap((binding) => {
      const component = componentBehind(binding, bindings, components)
      return component === undefined ? [] : [{ name: binding.name, component }]
    })
    .toSorted((one, other) => one.name.range[0] - other.name.range[0])
  return exported.filter(
    (entry, index) =>
      exported.findIndex((other) => other.component === entry.component) ===
      index,
  )
}

/**
 * The settings key under which agent-lint passes, by absolute file path, the
 * names of the components each changed file's base version exported.
 */
export const BASE_EXPORTS_SETTING = 'agent/one-exported-component'

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null

/** The components the base version of `filename` exported, when agent-lint passed them. */
const baseExportsOf = (
  settings: Readonly<Record<string, unknown>>,
  filename: string,
): ReadonlySet<string> | undefined => {
  const byFile = settings[BASE_EXPORTS_SETTING]
  const names: unknown = isRecord(byFile) ? byFile[filename] : undefined
  return Array.isArray(names)
    ? new Set(names.filter((name): name is string => typeof name === 'string'))
    : undefined
}

/**
 * The exported components to report. Without a base, every one after the
 * first. With the base version's exports, the file keeps as many as the base
 * exported, at least one: those the base exported by name, or the first when
 * it exported none of them. Only the rise is reported, at the components the
 * base did not export, the last ones first, so an export that was moved, or
 * kept while another was removed or renamed, is not.
 */
const toReport = (
  exported: ReadonlyArray<Exported>,
  atBase: ReadonlySet<string> | undefined,
): ReadonlyArray<Exported> => {
  if (atBase === undefined) return exported.slice(1)
  const kept = exported.filter((entry) => atBase.has(entry.component.name))
  const others =
    kept.length === 0
      ? exported.slice(1)
      : exported.filter((entry) => !kept.includes(entry))
  const rise = exported.length - Math.max(atBase.size, 1)
  return rise > 0 ? others.slice(-rise) : []
}

/**
 * react.md "Split components by complexity, not by line count" names more
 * than one primary component in a file as a reason to look; the owner made it
 * a rule: a file exports one component, and any other is used inside it. A
 * component is what agent/max-component-props takes for one; it is exported
 * also through `memo(Name)`, `forwardRef(Name)` or an alias, and counts once
 * however often. A re-export from another file, an object that holds
 * components and a component set on another as a property are not counted.
 * Each exported component after the first is reported at its exported name;
 * where agent-lint passes the base version's exports, only those a change
 * added (see toReport).
 */
export const oneExportedComponent = createRule({
  name: 'one-exported-component',
  meta: {
    type: 'suggestion',
    docs: { description: 'A file exports at most one component' },
    messages: {
      another:
        "This file already exports a component; move `{{name}}` to a file of its own, or do not export it and use it inside the file's exported component.",
    },
    schema: [],
  },
  create(context) {
    return {
      Program(program) {
        const reported = toReport(
          exportedComponents(program, context.sourceCode.visitorKeys),
          baseExportsOf(context.settings, context.filename),
        )
        for (const { name } of reported) {
          context.report({
            node: name,
            messageId: 'another',
            data: { name: name.name },
          })
        }
      },
    }
  },
})
