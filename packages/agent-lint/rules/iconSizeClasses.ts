import { ASTUtils, type TSESTree } from '@typescript-eslint/utils'
import type { Scope } from '@typescript-eslint/utils/ts-eslint'
import { createRule } from './create.ts'

const SIZE_PROPS: ReadonlySet<string> = new Set(['size', 'width', 'height'])

const isLucideSource = (source: string): boolean =>
  source === 'lucide-react' || source.startsWith('lucide-react/')

const isSimpleIconsSource = (source: string): boolean =>
  source === '@icons-pack/react-simple-icons' ||
  source.startsWith('@icons-pack/react-simple-icons/')

/** An app's own icon folder or module: `@/assets/icons`, `../assets/icons/ens.svg`. */
const isAssetIconsSource = (source: string): boolean =>
  /(?:^|\/)assets\/icons(?:\/|$)/u.test(source)

const isIconSource = (source: string): boolean =>
  isLucideSource(source) ||
  isSimpleIconsSource(source) ||
  isAssetIconsSource(source)

/** The module a name in scope is imported from, with the kind of import. */
const importOf = (
  scope: Scope.Scope,
  name: string,
): { readonly source: string; readonly namespace: boolean } | undefined => {
  const definition = ASTUtils.findVariable(scope, name)?.defs[0]
  if (
    definition?.type !== 'ImportBinding' ||
    definition.parent.type !== 'ImportDeclaration'
  ) {
    return undefined
  }
  return {
    source: definition.parent.source.value,
    namespace: definition.node.type === 'ImportNamespaceSpecifier',
  }
}

/** The object at the root of `<Icons.Check>` or `<Icons.Set.Check>`. */
const rootObject = (
  name: TSESTree.JSXMemberExpression,
): TSESTree.JSXIdentifier | undefined => {
  const object = name.object
  if (object.type === 'JSXIdentifier') return object
  return object.type === 'JSXMemberExpression' ? rootObject(object) : undefined
}

/** An `<img>` whose `src` is a name imported from an app's icon folder. */
const isAssetIconImage = (
  element: TSESTree.JSXOpeningElement,
  scope: Scope.Scope,
): boolean =>
  element.name.type === 'JSXIdentifier' &&
  element.name.name === 'img' &&
  element.attributes.some(
    (attribute) =>
      attribute.type === 'JSXAttribute' &&
      attribute.name.type === 'JSXIdentifier' &&
      attribute.name.name === 'src' &&
      attribute.value?.type === 'JSXExpressionContainer' &&
      attribute.value.expression.type === 'Identifier' &&
      isAssetIconsSource(
        importOf(scope, attribute.value.expression.name)?.source ?? '',
      ),
  )

/** An element drawn from an icon library or an app's icon folder. */
const isIconElement = (
  element: TSESTree.JSXOpeningElement,
  scope: Scope.Scope,
): boolean => {
  if (element.name.type === 'JSXIdentifier') {
    const imported = importOf(scope, element.name.name)
    return (
      (imported !== undefined && isIconSource(imported.source)) ||
      isAssetIconImage(element, scope)
    )
  }
  if (element.name.type !== 'JSXMemberExpression') return false
  const root = rootObject(element.name)
  const imported = root === undefined ? undefined : importOf(scope, root.name)
  return imported?.namespace === true && isIconSource(imported.source)
}

/**
 * styling.md "Icon sizing through size utilities" (Guideline). Only icons are
 * checked: elements imported from lucide-react or Simple Icons, by name or
 * through a namespace import, components from an app's assets/icons, and an
 * `<img>` whose `src` is imported from there. A local component that happens
 * to take a size prop is left alone.
 */
export const iconSizeClasses = createRule({
  name: 'icon-size-classes',
  meta: {
    type: 'suggestion',
    docs: { description: 'Size icons with size-* classes' },
    messages: {
      prop: 'Size icons with a size-* class (for example className="size-4"), not the `{{prop}}` prop.',
    },
    schema: [],
  },
  create(context) {
    return {
      JSXOpeningElement(element) {
        if (!isIconElement(element, context.sourceCode.getScope(element))) {
          return
        }
        for (const attribute of element.attributes) {
          if (
            attribute.type === 'JSXAttribute' &&
            attribute.name.type === 'JSXIdentifier' &&
            SIZE_PROPS.has(attribute.name.name)
          ) {
            context.report({
              node: attribute,
              messageId: 'prop',
              data: { prop: attribute.name.name },
            })
          }
        }
      },
    }
  },
})
