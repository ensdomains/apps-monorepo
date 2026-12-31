import type { TSESLint, TSESTree } from '@typescript-eslint/utils'
import { createRule } from './create.ts'

/** A tag React renders as a DOM element: one lowercase word, no dot, dash or namespace. */
const DOM_TAG = /^[a-z][a-z0-9]*$/

/** The variable a name resolves to from where it is read, looking outwards. */
const resolve = (
  scope: TSESLint.Scope.Scope,
  name: string,
): TSESLint.Scope.Variable | undefined => {
  const variable = scope.set.get(name)
  if (variable !== undefined) return variable
  return scope.upper === null ? undefined : resolve(scope.upper, name)
}

/** The variable is bound by an import from `react`. */
const isReactImport = (
  variable: TSESLint.Scope.Variable | undefined,
): boolean =>
  variable?.defs.some(
    (definition) =>
      definition.type === 'ImportBinding' &&
      definition.parent.type === 'ImportDeclaration' &&
      definition.parent.source.value === 'react',
  ) ?? false

/** The imported name of the binding `variable`, when it is a named import. */
const importedName = (variable: TSESLint.Scope.Variable): string | undefined =>
  variable.defs
    .map((definition) => definition.node)
    .flatMap((node) =>
      node.type === 'ImportSpecifier' && node.imported.type === 'Identifier'
        ? [node.imported.name]
        : [],
    )[0]

/** `useCallback(...)` imported from react, or `React.useCallback(...)`. */
const isUseCallback = (
  scope: TSESLint.Scope.Scope,
  callee: TSESTree.Expression,
): boolean => {
  if (callee.type === 'Identifier') {
    const variable = resolve(scope, callee.name)
    return (
      variable !== undefined &&
      isReactImport(variable) &&
      importedName(variable) === 'useCallback'
    )
  }
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'useCallback'
  ) {
    const variable = resolve(scope, callee.object.name)
    return (
      variable !== undefined &&
      isReactImport(variable) &&
      importedName(variable) === undefined
    )
  }
  return false
}

/**
 * The read is the whole value of an attribute other than `ref`, as in
 * `onClick={go}`, on an element whose tag is a plain lowercase name.
 */
const isHtmlHandler = (reference: TSESLint.Scope.Reference): boolean => {
  const container = reference.identifier.parent
  if (container?.type !== 'JSXExpressionContainer') return false
  const attribute = container.parent
  if (
    attribute?.type !== 'JSXAttribute' ||
    attribute.value !== container ||
    attribute.name.type !== 'JSXIdentifier' ||
    attribute.name.name === 'ref'
  ) {
    return false
  }
  const element = attribute.parent
  return (
    element.type === 'JSXOpeningElement' &&
    element.name.type === 'JSXIdentifier' &&
    DOM_TAG.test(element.name.name)
  )
}

/**
 * react.md "Measure before optimising": a callback is wrapped in
 * `useCallback` only when it goes to a memoised child or feeds another hook's
 * dependencies. A `const` bound to `useCallback(...)` whose every read is the
 * whole value of an attribute on a plain DOM element, such as
 * `<button onClick={go}>`, gains nothing: a DOM element is neither. Any other
 * read passes it: a dependency list, a call, a component's prop, an object,
 * a return, a ref, a spread. So does a `ref={go}` attribute, since a ref
 * callback runs again whenever its function changes.
 */
export const noCallbackForHtml = createRule({
  name: 'no-callback-for-html',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'No useCallback for a function that plain DOM elements only get as an event handler',
    },
    messages: {
      htmlOnly:
        'Pass a plain function: a useCallback helps only a memoised child or another hook’s dependencies, and DOM elements are neither.',
    },
    schema: [],
  },
  create(context) {
    return {
      VariableDeclarator(declarator) {
        const declaration = declarator.parent
        const call = declarator.init
        if (
          declaration.type !== 'VariableDeclaration' ||
          declaration.kind !== 'const' ||
          declarator.id.type !== 'Identifier' ||
          call?.type !== 'CallExpression' ||
          !isUseCallback(context.sourceCode.getScope(call), call.callee)
        ) {
          return
        }
        const [variable] = context.sourceCode.getDeclaredVariables(declarator)
        if (variable === undefined) return
        const reads = variable.references.filter((reference) => !reference.init)
        if (reads.length > 0 && reads.every(isHtmlHandler)) {
          context.report({ node: declarator.id, messageId: 'htmlOnly' })
        }
      },
    }
  },
})
