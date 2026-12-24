import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match } from 'ts-pattern'
import ts from 'typescript'
import { descendants } from './ast.ts'
import { createRule } from './create.ts'

/** TanStack Router's route factories, whose options may set `errorComponent`. */
const ROUTE_FACTORIES: ReadonlySet<string> = new Set([
  'createFileRoute',
  'createLazyFileRoute',
  'createRoute',
  'createLazyRoute',
  'createRootRoute',
  'createRootRouteWithContext',
])

const BOUNDARIES: ReadonlySet<string> = new Set([
  'ErrorBoundary',
  'CatchBoundary',
])

/** The error component's `reset` prop, and react-error-boundary's name for it. */
const RESET_NAMES: ReadonlySet<string> = new Set([
  'reset',
  'resetErrorBoundary',
])

/** Calls that retry the route or leave it: `router.invalidate()`, `router.load()`, `navigate(…)`, `location.assign(…)`, `history.go(-1)`. */
const WAY_OUT_CALLS: ReadonlySet<string> = new Set([
  'invalidate',
  'load',
  'navigate',
  'reload',
  'assign',
  'replace',
  'back',
  'go',
])

/** Elements a user can act on. */
const INTERACTIVE_TAGS: ReadonlySet<string> = new Set([
  'a',
  'button',
  'form',
  'input',
  'select',
  'textarea',
  'summary',
])

/** Attributes that carry a link or an action: `href`, `to`, `action`, and any `on…` handler. */
const isActionAttribute = (name: string): boolean =>
  /^(?:href|to|action|formAction|on[A-Z].*)$/u.test(name)

/** Packages whose import marks a file as a test helper or a story. */
const TEST_PACKAGES = /^(?:vitest|@testing-library\/|@storybook\/|storybook)/u

const TYPES_OF_TEXT =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Void |
  ts.TypeFlags.Never

/** The local names of what the file imports from a TanStack package, to the names they are exported by. */
const tanstackImports = (
  program: TSESTree.Program,
): ReadonlyMap<string, string> =>
  new Map(
    program.body.flatMap((statement) =>
      statement.type === 'ImportDeclaration' &&
      statement.source.value.startsWith('@tanstack/')
        ? statement.specifiers.flatMap((specifier) =>
            specifier.type === 'ImportSpecifier' &&
            specifier.imported.type === 'Identifier'
              ? [[specifier.local.name, specifier.imported.name] as const]
              : [],
          )
        : [],
    ),
  )

const importsTestPackage = (program: TSESTree.Program): boolean =>
  program.body.some(
    (statement) =>
      statement.type === 'ImportDeclaration' &&
      TEST_PACKAGES.test(statement.source.value),
  )

const propertyNamed = (
  options: TSESTree.ObjectExpression,
  name: string,
): TSESTree.ObjectLiteralElement | undefined =>
  options.properties.find(
    (property) =>
      property.type === 'Property' &&
      !property.computed &&
      property.key.type === 'Identifier' &&
      property.key.name === name,
  )

const jsxName = (name: TSESTree.JSXTagNameExpression): string | undefined => {
  if (name.type === 'JSXIdentifier') return name.name
  return name.type === 'JSXMemberExpression' ? name.property.name : undefined
}

/** Every node under `node`, nested functions included. */
const nodesUnder = (node: ts.Node): ReadonlyArray<ts.Node> =>
  node.getChildren().flatMap((child) => [child, ...nodesUnder(child)])

const isJsxTag = (node: ts.Node): node is ts.JsxOpeningLikeElement =>
  ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)

const tagName = (element: ts.JsxOpeningLikeElement): string =>
  ts.isPropertyAccessExpression(element.tagName)
    ? element.tagName.name.text
    : element.tagName.getText()

const isIntrinsic = (element: ts.JsxOpeningLikeElement): boolean =>
  /^[a-z]/u.test(element.tagName.getText())

const calledName = (call: ts.CallExpression): string =>
  ts.isPropertyAccessExpression(call.expression)
    ? call.expression.name.text
    : call.expression.getText()

/** `location.href = '/'`, or any other assignment to an `href`. */
const assignsHref = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node) &&
  node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
  ts.isPropertyAccessExpression(node.left) &&
  node.left.name.text === 'href'

/** The function a component is written as, inside `memo(…)`, `forwardRef(…)`, parentheses or a cast. */
const functionIn = (expression: ts.Expression): ts.Node | undefined => {
  if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) {
    return expression
  }
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression)
  ) {
    return functionIn(expression.expression)
  }
  const [first] = ts.isCallExpression(expression) ? expression.arguments : []
  return ts.isCallExpression(expression) &&
    /^(?:memo|forwardRef)$/u.test(calledName(expression)) &&
    first !== undefined
    ? functionIn(first)
    : undefined
}

const functionOfDeclaration = (
  declaration: ts.Declaration,
): ts.Node | undefined => {
  if (ts.isFunctionDeclaration(declaration)) return declaration
  return ts.isVariableDeclaration(declaration) &&
    declaration.initializer !== undefined
    ? functionIn(declaration.initializer)
    : undefined
}

/** Code of this repository: not a declaration file and not an installed package. */
const isOwnCode = (declaration: ts.Declaration): boolean => {
  const file = declaration.getSourceFile()
  return !file.isDeclarationFile && !file.fileName.includes('/node_modules/')
}

const nearestFunction = (node: ts.Node): ts.Node | undefined =>
  ts.isFunctionLike(node.parent) ? node.parent : nearestFunction(node.parent)

/** What a component function returns: its arrow's expression body, or the value of each of its own `return`s. */
const returnedBy = (component: ts.Node): ReadonlyArray<ts.Expression> => {
  if (ts.isArrowFunction(component) && !ts.isBlock(component.body)) {
    return [component.body]
  }
  return nodesUnder(component).flatMap((node) =>
    ts.isReturnStatement(node) &&
    node.expression !== undefined &&
    nearestFunction(node) === component
      ? [node.expression]
      : [],
  )
}

/**
 * react.md "Use route-level error boundaries; they complement Result, not
 * replace it (Default)". Reported, outside tests and stories: an error screen
 * of ours, given as a TanStack route's `errorComponent` or a router's
 * `defaultErrorComponent`, that shows only markup and text, with nothing a
 * user can act on anywhere in our own components it renders; a `createRouter`
 * call whose options, written in place, set no `defaultOnCatch` while no file
 * of the program sets React's `onCaughtError`; and an `ErrorBoundary` or
 * `CatchBoundary` with `RouterProvider` written inside it. A screen passes
 * where the rule cannot be sure: a component that is not ours or has no
 * function to read, a prop that could carry an action or a link, a rendered
 * value that is not text. A router passes with a spread, a `history` (memory
 * routers in stories and tests), in a `.storybook` folder, or in a file that
 * imports a test or story package.
 */
export const routeErrorRecovery = createRule({
  name: 'route-error-recovery',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Route error screens offer a way out, routers log caught errors, and no boundary wraps the whole app',
    },
    messages: {
      noWayOut:
        'Give this error screen a way out: use `reset`, call `router.invalidate()`, or render a `Link`.',
      noOnCatch:
        'Log the errors this router catches: set `defaultOnCatch` to the monitoring call, or `onCaughtError` on the React root.',
      catchAll:
        'Do not wrap `RouterProvider` in one catch-all error boundary: catch errors per route, with each route’s `errorComponent`.',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    const imported = tanstackImports(context.sourceCode.ast)

    /** The name a TanStack factory is exported by, also when curried: `createFileRoute('/a')({…})`. */
    const factoryName = (callee: TSESTree.Expression): string | undefined =>
      match(callee)
        .with({ type: AST_NODE_TYPES.Identifier }, (identifier) =>
          imported.get(identifier.name),
        )
        .with({ type: AST_NODE_TYPES.CallExpression }, (call) =>
          factoryName(call.callee),
        )
        .otherwise(() => undefined)

    const symbolOf = (reference: ts.Node): ts.Symbol | undefined => {
      const symbol = ts.isShorthandPropertyAssignment(reference.parent)
        ? checker.getShorthandAssignmentValueSymbol(reference.parent)
        : checker.getSymbolAtLocation(reference)
      return symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0
        ? checker.getAliasedSymbol(symbol)
        : symbol
    }

    /** The functions of our own code that a name refers to. */
    const ownFunctions = (reference: ts.Node): ReadonlyArray<ts.Node> =>
      (symbolOf(reference)?.getDeclarations() ?? [])
        .filter(isOwnCode)
        .flatMap((declaration) => {
          const found = functionOfDeclaration(declaration)
          return found === undefined ? [] : [found]
        })

    const componentFunctions = (
      element: ts.JsxOpeningLikeElement,
    ): ReadonlyArray<ts.Node> =>
      ownFunctions(
        ts.isPropertyAccessExpression(element.tagName)
          ? element.tagName.name
          : element.tagName,
      )

    /** Rendered as text for certain: text, a number, a flag or nothing, an element read on its own, or `children`. */
    const isText = (expression: ts.Expression | undefined): boolean => {
      if (expression === undefined) return true
      if (
        ts.isJsxElement(expression) ||
        ts.isJsxSelfClosingElement(expression) ||
        ts.isJsxFragment(expression)
      ) {
        return true
      }
      if (ts.isParenthesizedExpression(expression)) {
        return isText(expression.expression)
      }
      if (ts.isConditionalExpression(expression)) {
        return isText(expression.whenTrue) && isText(expression.whenFalse)
      }
      if (ts.isBinaryExpression(expression)) {
        return isText(expression.left) && isText(expression.right)
      }
      if (
        (ts.isIdentifier(expression) ||
          ts.isPropertyAccessExpression(expression)) &&
        expression.getText().replace(/^.*\./u, '') === 'children'
      ) {
        return true
      }
      const type = checker.getTypeAtLocation(expression)
      return (type.isUnion() ? type.types : [type]).every(
        (part) => (part.flags & TYPES_OF_TEXT) !== 0,
      )
    }

    /** An element a user can act on, one that may hold such an element, or one passed a prop that could carry an action. */
    const elementMayAct = (element: ts.JsxOpeningLikeElement): boolean => {
      const name = tagName(element)
      if (/Link|^Navigate$/u.test(name)) return true
      const attributes = element.attributes.properties
      const hasActionAttribute = attributes.some(
        (attribute) =>
          !ts.isJsxAttribute(attribute) ||
          isActionAttribute(attribute.name.getText()),
      )
      if (isIntrinsic(element)) {
        return hasActionAttribute || INTERACTIVE_TAGS.has(name)
      }
      const hasPropBeyondText = attributes.some(
        (attribute) =>
          ts.isJsxAttribute(attribute) &&
          attribute.initializer !== undefined &&
          ts.isJsxExpression(attribute.initializer) &&
          !isText(attribute.initializer.expression),
      )
      return (
        hasActionAttribute ||
        hasPropBeyondText ||
        (name !== 'Fragment' && componentFunctions(element).length === 0)
      )
    }

    /** Whether a function of the screen may give a way out, or holds what the rule cannot be sure of. */
    const mayOfferWayOut = (component: ts.Node): boolean =>
      returnedBy(component).some((returned) => !isText(returned)) ||
      nodesUnder(component).some(
        (node) =>
          (ts.isIdentifier(node) && RESET_NAMES.has(node.text)) ||
          (ts.isCallExpression(node) && WAY_OUT_CALLS.has(calledName(node))) ||
          assignsHref(node) ||
          (isJsxTag(node) && elementMayAct(node)) ||
          (ts.isJsxExpression(node) &&
            !ts.isJsxAttribute(node.parent) &&
            !isText(node.expression)),
      )

    /** Our own components a function renders. */
    const renderedBy = (component: ts.Node): ReadonlyArray<ts.Node> =>
      nodesUnder(component).flatMap((node) =>
        isJsxTag(node) && !isIntrinsic(node) ? componentFunctions(node) : [],
      )

    /** True only when no function of the screen, through every component of ours it renders, may give a way out. */
    const isBare = (
      waiting: ReadonlyArray<ts.Node>,
      seen: ReadonlySet<ts.Node>,
    ): boolean => {
      const [component, ...rest] = waiting
      if (component === undefined) return true
      if (seen.has(component)) return isBare(rest, seen)
      return (
        !mayOfferWayOut(component) &&
        isBare(
          [...rest, ...renderedBy(component)],
          new Set([...seen, component]),
        )
      )
    }

    const componentsOf = (value: ts.Node): ReadonlyArray<ts.Node> => {
      const written = ts.isExpression(value) ? functionIn(value) : undefined
      if (written !== undefined) return [written]
      if (ts.isPropertyAccessExpression(value)) return ownFunctions(value.name)
      return ts.isIdentifier(value) ? ownFunctions(value) : []
    }

    const checkErrorComponent = (
      property: TSESTree.ObjectLiteralElement | undefined,
    ) => {
      if (property?.type !== 'Property') return
      const components = componentsOf(
        services.esTreeNodeToTSNodeMap.get(property.value),
      )
      if (components.length > 0 && isBare(components, new Set())) {
        context.report({ node: property, messageId: 'noWayOut' })
      }
    }

    const isTestOrStoryFile =
      importsTestPackage(context.sourceCode.ast) ||
      context.filename.includes('/.storybook/')

    /** React's `onCaughtError` set anywhere in our own code of the program logs what a boundary catches. */
    const isLoggedByReact = (): boolean =>
      services.program
        .getSourceFiles()
        .some(
          (file) =>
            !file.isDeclarationFile &&
            !file.fileName.includes('/node_modules/') &&
            file.text.includes('onCaughtError'),
        )

    const checkRouter = (options: TSESTree.ObjectExpression): void => {
      const isUncertain =
        isTestOrStoryFile ||
        options.properties.some(
          (property) => property.type === 'SpreadElement',
        ) ||
        propertyNamed(options, 'history') !== undefined
      if (
        !isUncertain &&
        propertyNamed(options, 'defaultOnCatch') === undefined &&
        !isLoggedByReact()
      ) {
        context.report({ node: options, messageId: 'noOnCatch' })
      }
      checkErrorComponent(propertyNamed(options, 'defaultErrorComponent'))
    }

    return {
      CallExpression(node) {
        const [options] = node.arguments
        if (options?.type !== 'ObjectExpression') return
        const factory = factoryName(node.callee)
        if (factory === 'createRouter') checkRouter(options)
        if (factory !== undefined && ROUTE_FACTORIES.has(factory)) {
          checkErrorComponent(propertyNamed(options, 'errorComponent'))
        }
      },
      JSXElement(node) {
        if (!BOUNDARIES.has(jsxName(node.openingElement.name) ?? '')) return
        const isWrappingRouter = descendants(
          node,
          context.sourceCode.visitorKeys,
        )
          .slice(1)
          .some(
            (inner) =>
              inner.type === 'JSXOpeningElement' &&
              jsxName(inner.name) === 'RouterProvider',
          )
        if (isWrappingRouter) {
          context.report({ node: node.openingElement, messageId: 'catchAll' })
        }
      },
    }
  },
})
