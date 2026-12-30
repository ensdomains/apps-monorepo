import type { TSESTree } from '@typescript-eslint/utils'
import { match } from 'ts-pattern'
import { descendants, isAbsent, isFunction } from './ast.ts'
import { createRule } from './create.ts'

const TESTID_QUERY = /^(?:get|query|find)(?:All)?ByTestId$/u
const SELECTOR_QUERY = /^querySelector(?:All)?$/u
const MODULE_MOCKS: ReadonlySet<string> = new Set([
  'vi.mock',
  'vi.doMock',
  'jest.mock',
])

/**
 * Elements that have a role for Testing Library's `getByRole` whatever their
 * attributes: the implicit roles of aria-query 5.3, the table
 * `@testing-library/dom` 10 reads, less the `generic` role it skips.
 */
const ROLE_ELEMENTS: ReadonlySet<string> = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'button',
  'caption',
  'code',
  'datalist',
  'dd',
  'del',
  'details',
  'dfn',
  'dialog',
  'dt',
  'em',
  'fieldset',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'html',
  'ins',
  'li',
  'main',
  'mark',
  'math',
  'menu',
  'meter',
  'nav',
  'ol',
  'optgroup',
  'option',
  'output',
  'p',
  'progress',
  'select',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'textarea',
  'tfoot',
  'th',
  'thead',
  'time',
  'tr',
  'ul',
])
/** The `input` types aria-query gives a role; `hidden`, `password`, `file` and the date types have none. */
const INPUT_TYPES_WITH_ROLE: ReadonlySet<string> = new Set([
  'button',
  'checkbox',
  'email',
  'image',
  'number',
  'radio',
  'range',
  'reset',
  'search',
  'submit',
  'tel',
  'text',
  'url',
])
const NO_ROLES: ReadonlySet<string> = new Set([
  'generic',
  'none',
  'presentation',
])

/** Selectors for markup no role reaches: decorative images, icons, slots. */
const DECORATIVE_SELECTOR =
  /\b(?:img|svg)\b|\[(?:src|alt|aria-hidden|data-slot)\b/u

const methodName = (call: TSESTree.CallExpression): string | undefined => {
  const callee = call.callee
  if (callee.type === 'Identifier') return callee.name
  if (
    callee.type === 'MemberExpression' &&
    callee.property.type === 'Identifier'
  ) {
    return callee.property.name
  }
  return undefined
}

/** A string literal's value, or the static start of a template literal. */
const staticText = (
  node: TSESTree.Node | null | undefined,
): string | undefined => {
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return node.value
  }
  if (node?.type === 'TemplateLiteral') {
    return node.quasis[0]?.value.cooked ?? ''
  }
  if (node?.type === 'JSXExpressionContainer')
    return staticText(node.expression)
  return undefined
}

/** The whole value of a string literal, or of a template literal without a placeholder. */
const exactText = (
  node: TSESTree.Node | null | undefined,
): string | undefined => {
  if (node?.type === 'JSXExpressionContainer') return exactText(node.expression)
  if (node?.type === 'TemplateLiteral') {
    const cooked = node.quasis[0]?.value.cooked
    return node.expressions.length === 0 && typeof cooked === 'string'
      ? cooked
      : undefined
  }
  return staticText(node)
}

const isModuleMock = (call: TSESTree.CallExpression): boolean =>
  call.callee.type === 'MemberExpression' &&
  call.callee.object.type === 'Identifier' &&
  MODULE_MOCKS.has(`${call.callee.object.name}.${methodName(call) ?? ''}`)

/** Whether `node` lies inside the factory a module mock renders its stub with. */
const isInMockFactory = (node: TSESTree.Node): boolean => {
  const parent = node.parent
  if (isAbsent(parent)) return false
  const isFactory =
    isFunction(node) &&
    parent.type === 'CallExpression' &&
    parent.arguments[1] === node &&
    isModuleMock(parent)
  return isFactory || isInMockFactory(parent)
}

/**
 * Whether `getByRole` reaches the element `opening` writes. A component, a
 * role or attribute the rule cannot read, and an attribute a spread may
 * change all count as unreachable: a miss, never a false alarm.
 */
const isRoleReachable = (opening: TSESTree.JSXOpeningElement): boolean => {
  if (opening.name.type !== 'JSXIdentifier') return false
  const attributes: ReadonlyMap<string, TSESTree.JSXAttribute['value']> =
    new Map(
      opening.attributes.flatMap((attribute) =>
        attribute.type === 'JSXAttribute' &&
        attribute.name.type === 'JSXIdentifier'
          ? [[attribute.name.name, attribute.value] as const]
          : [],
      ),
    )
  const hasSpread = opening.attributes.some(
    (attribute) => attribute.type === 'JSXSpreadAttribute',
  )
  const attributeText = (name: string): string | undefined =>
    exactText(attributes.get(name))
  const isLabelled = (names: ReadonlyArray<string>): boolean =>
    names.some((name) => attributes.has(name))
  if (attributes.has('role')) {
    const role = attributeText('role')
    return role !== undefined && !NO_ROLES.has(role)
  }
  return match(opening.name.name)
    .with(
      'a',
      'area',
      () => attributes.has('href') && attributeText('href') !== '',
    )
    .with('img', () => {
      const alt = attributeText('alt')
      return attributes.has('alt')
        ? alt !== undefined && alt !== ''
        : !hasSpread
    })
    .with('input', () => {
      const type = attributeText('type')
      return attributes.has('type')
        ? type !== undefined && INPUT_TYPES_WITH_ROLE.has(type)
        : !hasSpread
    })
    .with('form', () => isLabelled(['name', 'aria-label', 'aria-labelledby']))
    .with('section', () => isLabelled(['aria-label', 'aria-labelledby']))
    .otherwise((element) => ROLE_ELEMENTS.has(element))
}

type StubTestId = { readonly id: string; readonly isRoleReachable: boolean }

/** The test ids the file's own module mocks set on the markup of their stubs. */
const stubTestIds = (
  nodes: ReadonlyArray<TSESTree.Node>,
): ReadonlyArray<StubTestId> =>
  nodes.flatMap((node): ReadonlyArray<StubTestId> => {
    if (
      node.type !== 'JSXAttribute' ||
      node.name.type !== 'JSXIdentifier' ||
      node.name.name !== 'data-testid' ||
      node.parent.type !== 'JSXOpeningElement' ||
      !isInMockFactory(node)
    ) {
      return []
    }
    const id = exactText(node.value)
    return id === undefined
      ? []
      : [{ id, isRoleReachable: isRoleReachable(node.parent) }]
  })

/** A test-id query's message: none for an own stub's id that no role reaches. */
const testIdMessage = (
  id: string | undefined,
  stubs: ReadonlyArray<StubTestId>,
): 'testid' | 'stubRole' | undefined => {
  const ownStubs = stubs.filter((stub) => stub.id === id)
  if (ownStubs.length === 0) return 'testid'
  return ownStubs.some((stub) => stub.isRoleReachable) ? 'stubRole' : undefined
}

type Finding = {
  readonly node: TSESTree.CallExpression
  readonly messageId: 'testid' | 'stubRole' | 'selector'
  readonly data: { readonly id: string }
}

/** The test-id and selector queries among `nodes` that the rule reports. */
const findingsIn = (
  nodes: ReadonlyArray<TSESTree.Node>,
): ReadonlyArray<Finding> => {
  const stubs = stubTestIds(nodes)
  return nodes.flatMap((node): ReadonlyArray<Finding> => {
    if (node.type !== 'CallExpression') return []
    const method = methodName(node) ?? ''
    const id = staticText(node.arguments[0])
    if (id === undefined) return []
    if (TESTID_QUERY.test(method)) {
      const messageId = testIdMessage(exactText(node.arguments[0]), stubs)
      return messageId === undefined ? [] : [{ node, messageId, data: { id } }]
    }
    if (SELECTOR_QUERY.test(method) && !DECORATIVE_SELECTOR.test(id)) {
      return [{ node, messageId: 'selector', data: { id } }]
    }
    return []
  })
}

/**
 * testing.md "Test from the user's perspective": query by role, label or
 * text, not by test id or selector; test ids are for the rare element no
 * accessible query reaches. A test-id query is reported, unless the file's
 * own module mock (`vi.mock`, `vi.doMock`, `jest.mock`) sets that exact test
 * id on a stub element no role reaches, rendered in place of a component: the
 * test reads what the stub was given. An own stub's link, button or other
 * element with a role is queried by its role. A stub declared outside a mock
 * factory, or in another file, is reported. A
 * selector for markup no role can reach (a decorative image, an icon, a slot)
 * passes.
 */
export const noForeignTestid = createRule({
  name: 'no-foreign-testid',
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Query by role, label or text, not by a test id or selector',
    },
    messages: {
      testid:
        'Query by role, label or text the way a user finds the element, not by the test id `{{id}}`.',
      stubRole:
        "This file's stub gives the test id `{{id}}` to an element with a role: query it by its role.",
      selector:
        'Query by role, label or text the way a user finds the element, not with the selector `{{id}}`.',
    },
    schema: [],
  },
  create(context) {
    return {
      Program(program) {
        const nodes = descendants(program, context.sourceCode.visitorKeys)
        for (const finding of findingsIn(nodes)) {
          context.report(finding)
        }
      },
    }
  },
})
