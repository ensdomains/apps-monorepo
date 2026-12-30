import { dirname, join } from 'node:path'
import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match } from 'ts-pattern'
import ts from 'typescript'
import { calleeName, descendants, isAbsent, isFunction } from './ast.ts'
import { createRule } from './create.ts'

const NULLISH = ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void
const MINIMUM_VARIANTS = 3
/** Two variants are a state only by name; any other pair reads as a boolean (`'asc' | 'desc'`). */
const MINIMUM_NAMED_VARIANTS = 2
const STATE_MEMBER_NAMES: ReadonlySet<string> = new Set([
  'status',
  'state',
  'kind',
  'step',
  'phase',
  '_tag',
])
const STATE_TYPE_NAME = /(?:Status|State|Kind|Step)$/u
/** How many declarations deep a value's type is followed to a library. */
const LIBRARY_SEARCH_DEPTH = 5
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
] as const

/** A string literal or an enum member names a variant. */
const isVariant = (type: ts.Type): boolean =>
  (type.flags & (ts.TypeFlags.StringLiteral | ts.TypeFlags.EnumLiteral)) !== 0

/** Null, undefined and a number that is no enum member: a quantity names no variant. */
const isSkipped = (type: ts.Type): boolean =>
  (type.flags & NULLISH) !== 0 ||
  ((type.flags & ts.TypeFlags.NumberLike) !== 0 && !isVariant(type))

/** The variants of a closed union of string literals and enum members, its skipped members left out; 0 for any other type. */
const variantCount = (type: ts.Type): number => {
  if (!type.isUnion()) return 0
  const present = type.types.filter((member) => !isSkipped(member))
  return present.every(isVariant) ? present.length : 0
}

/** The name of a type alias or an enum, which may say the union is a state. */
const typeName = (type: ts.Type): string | undefined =>
  type.aliasSymbol?.name ?? type.symbol?.name

const isJsx = (node: TSESTree.Node): boolean =>
  node.type === AST_NODE_TYPES.JSXElement ||
  node.type === AST_NODE_TYPES.JSXFragment

/** Inside a JSX attribute's value, outside any function or element there. */
const isInAttribute = (node: TSESTree.Node): boolean => {
  const parent = node.parent
  if (isAbsent(parent) || isFunction(parent) || isJsx(parent)) return false
  return parent.type === AST_NODE_TYPES.JSXAttribute || isInAttribute(parent)
}

const isLibraryDeclaration = (declaration: ts.Declaration): boolean =>
  declaration.getSourceFile().fileName.includes('/node_modules/')

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null

/** The parsed package.json nearest above a file; undefined where none is found. */
const nearestManifest = (file: string): unknown => {
  const directory = dirname(file)
  if (directory === file) return undefined
  const path = join(directory, 'package.json')
  const text = ts.sys.readFile(path)
  return text === undefined
    ? nearestManifest(directory)
    : ts.parseConfigFileTextToJson(path, text).config
}

/** The file's own package lists ts-pattern, so a match needs no new dependency. */
const canUseMatch = (file: string): boolean => {
  const manifest = nearestManifest(file)
  return DEPENDENCY_FIELDS.some((field) => {
    const dependencies = isRecord(manifest) ? manifest[field] : undefined
    return isRecord(dependencies) && 'ts-pattern' in dependencies
  })
}

/** A ternary whose test only picks a suffix in a template literal or a class name in `cn`, where a match is only longer. */
const isInlinePick = (ternary: TSESTree.ConditionalExpression): boolean => {
  const parent = ternary.parent
  return (
    parent.type === AST_NODE_TYPES.TemplateLiteral ||
    (parent.type === AST_NODE_TYPES.CallExpression &&
      calleeName(parent.callee) === 'cn')
  )
}

/** `null`, `undefined` or `false`: a branch that renders nothing. */
const rendersNothing = (node: TSESTree.Node): boolean =>
  (node.type === AST_NODE_TYPES.Literal &&
    (node.value === null || node.value === false)) ||
  (node.type === AST_NODE_TYPES.Identifier && node.name === 'undefined')

/** A ternary among an element's children that renders one variant or nothing: the same code as a lone `&&`. */
const isOneVariantRender = (ternary: TSESTree.ConditionalExpression): boolean =>
  ternary.parent.type === AST_NODE_TYPES.JSXExpressionContainer &&
  isJsx(ternary.parent.parent) &&
  [ternary.consequent, ternary.alternate].some(rendersNothing)

/** The identifier that names a compared variable or property, whose name may say it holds a state. */
const nameOf = (node: TSESTree.Node): TSESTree.Identifier | undefined =>
  match(node)
    .with({ type: AST_NODE_TYPES.ChainExpression }, (chain) =>
      nameOf(chain.expression),
    )
    .with({ type: AST_NODE_TYPES.Identifier }, (identifier) => identifier)
    .with(
      {
        type: AST_NODE_TYPES.MemberExpression,
        computed: false,
        property: { type: AST_NODE_TYPES.Identifier },
      },
      (member) => member.property,
    )
    .otherwise(() => undefined)

const BOOLEAN_LIKE =
  ts.TypeFlags.BooleanLike | ts.TypeFlags.Null | ts.TypeFlags.Undefined

/** A boolean, perhaps nullish; a call that returns nothing is no boolean. */
const isBooleanLike = (type: ts.Type): boolean =>
  (type.isUnion() ? type.types : [type]).every(
    (member) => (member.flags & BOOLEAN_LIKE) !== 0,
  )

/** `value === literal` or `value !== literal`, with neither side a `typeof`. */
const asComparison = (
  node: TSESTree.Node,
): TSESTree.BinaryExpression | undefined =>
  node.type === AST_NODE_TYPES.BinaryExpression &&
  (node.operator === '===' || node.operator === '!==') &&
  [node.left, node.right].every(
    (side) =>
      side.type !== AST_NODE_TYPES.UnaryExpression ||
      side.operator !== 'typeof',
  )
    ? node
    : undefined

const isTernary = (
  node: TSESTree.Node | undefined,
): node is TSESTree.ConditionalExpression =>
  node?.type === AST_NODE_TYPES.ConditionalExpression

/** A ternary in another's branch, or with one in its own: Biome's noNestedTernary reports it. */
const isNestedTernary = (ternary: TSESTree.ConditionalExpression): boolean =>
  isTernary(ternary.consequent) ||
  isTernary(ternary.alternate) ||
  (isTernary(ternary.parent) && ternary.parent.test !== ternary)

/** The `&&` decides a test, through `&&`, `||` and `!` around it, rather than giving a value. */
const isCondition = (node: TSESTree.Node): boolean => {
  const parent = node.parent
  if (parent === undefined) return false
  switch (parent.type) {
    case AST_NODE_TYPES.LogicalExpression:
      return isCondition(parent)
    case AST_NODE_TYPES.UnaryExpression:
      return parent.operator === '!'
    case AST_NODE_TYPES.IfStatement:
    case AST_NODE_TYPES.WhileStatement:
    case AST_NODE_TYPES.DoWhileStatement:
    case AST_NODE_TYPES.ForStatement:
    case AST_NODE_TYPES.ConditionalExpression:
      return parent.test === node
    default:
      return false
  }
}

/**
 * TypeScript README "Explicit data flow and branching" and react.md
 * "Pattern-match conditional rendering": a test for one variant of a state or
 * a kind takes ts-pattern's `match`, not a ternary or a `&&`, so that a new
 * variant cannot fall silently into the other branch. Reports a ternary whose
 * test, or a `&&` whose left side, compares a closed union of three or more
 * string literals or enum members (also a discriminating property such as
 * `event.type`) with one of them; the checker's narrowing counts, and a value
 * typed by a generic parameter counts the variants of its constraint. Numbers
 * among the members are a quantity and are left out like null. A union of
 * two variants is a state only when the compared variable or property is
 * named as one (STATE_MEMBER_NAMES) or the union's type name ends as one
 * (STATE_TYPE_NAME), the code's own files declare it as a closed union (a
 * library's pair, such as a receipt's status, cannot grow under the code, and
 * a string narrowed to two literals declares none), and the test is no plain
 * value inline in a JSX attribute (a class name or a prop); a pair is reported
 * only in a ternary, not in a template literal or as an argument of `cn`, nor
 * as a JSX child with a `null`, `undefined` or `false` branch (a lone `&&`), and
 * only where the file's package lists ts-pattern. Any other pair reads as a
 * boolean and passes. Left to other rules: a nested ternary
 * (noNestedTernary) and three or more `&&` renders on one value
 * (plugin/match-long-branches); a `&&` that decides a test or whose right side
 * is a boolean is a condition, not a branch. A branch that yields cannot move
 * into a match's callback, so it passes.
 */
export const matchStateVariants = createRule({
  name: 'match-state-variants',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'A ternary or && that tests one variant of a state of three or more, or a ternary on a state of two, is a match',
    },
    messages: {
      pair: '`{{text}}` tests one of the two variants of a state; a third added later would fall silently into the other branch. Write it as ts-pattern’s `match({{subject}})` with one `.with(...)` for each variant, ended by `.exhaustive()`, so that the compiler asks for a third variant; `.otherwise(...)` gives that up.',
      variant:
        '`{{text}}` tests one of {{count}} variants of a state; the others fall silently into the other branch. Write it as ts-pattern’s `match({{subject}})` with one `.with` per variant and `.exhaustive()` (for class names, a CVA variant), so that a new variant cannot be forgotten.',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()
    const typeOf = (node: TSESTree.Node): ts.Type =>
      checker.getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(node))
    const textOf = (node: TSESTree.Node): string =>
      context.sourceCode.getText(node)

    /** A value typed by a generic parameter is read through its constraint. */
    const constrained = (type: ts.Type): ts.Type =>
      type.isTypeParameter()
        ? (checker.getBaseConstraintOfType(type) ?? type)
        : type

    /** One variant, not a whole enum, whose type TypeScript also marks as an enum literal. */
    const isOneVariant = (node: TSESTree.Node): boolean => {
      const type = typeOf(node)
      return isVariant(type) && !type.isUnion()
    }

    /** The side a comparison tests against one variant, the other being that variant. */
    const subjectOf = (
      comparison: TSESTree.BinaryExpression,
    ): TSESTree.Node | undefined => {
      if (isOneVariant(comparison.right)) return comparison.left
      return isOneVariant(comparison.left) ? comparison.right : undefined
    }

    /** The variable or property a compared value names. */
    const ownSymbolOf = (subject: TSESTree.Node): ts.Symbol | undefined => {
      const name = nameOf(subject)
      return name === undefined
        ? undefined
        : checker.getSymbolAtLocation(services.esTreeNodeToTSNodeMap.get(name))
    }

    /** The declaration behind a compared value: its property, or the property a destructured variable takes. */
    const declaringSymbol = (subject: TSESTree.Node): ts.Symbol | undefined => {
      const symbol = ownSymbolOf(subject)
      const declaration = symbol?.valueDeclaration
      if (
        declaration === undefined ||
        !ts.isBindingElement(declaration) ||
        !ts.isObjectBindingPattern(declaration.parent)
      ) {
        return symbol
      }
      const property = (declaration.propertyName ?? declaration.name).getText()
      return (
        checker.getTypeAtLocation(declaration.parent).getProperty(property) ??
        symbol
      )
    }

    /** A type written in the code that comes from a library: a library's type, or a member or an alias of one. */
    const isLibraryTypeNode = (node: ts.TypeNode, depth: number): boolean => {
      if (ts.isParenthesizedTypeNode(node)) {
        return isLibraryTypeNode(node.type, depth)
      }
      if (ts.isIndexedAccessTypeNode(node)) {
        const index = checker.getTypeFromTypeNode(node.indexType)
        const property = index.isStringLiteral()
          ? checker
              .getTypeFromTypeNode(node.objectType)
              .getProperty(index.value)
          : undefined
        return property !== undefined && isLibrarySymbol(property, depth)
      }
      if (!ts.isTypeReferenceNode(node)) return false
      const found = checker.getSymbolAtLocation(node.typeName)
      const symbol =
        found === undefined || (found.flags & ts.SymbolFlags.Alias) === 0
          ? found
          : checker.getAliasedSymbol(found)
      if (symbol === undefined) return false
      // TypeScript's own helpers (Exclude, Extract, Pick) give back what they are given.
      return node.typeArguments !== undefined &&
        (symbol.declarations ?? []).some((declaration) =>
          services.program.isSourceFileDefaultLibrary(
            declaration.getSourceFile(),
          ),
        )
        ? node.typeArguments.some((argument) =>
            isLibraryTypeNode(argument, depth),
          )
        : isLibrarySymbol(symbol, depth)
    }

    /** A declaration whose type comes from a library: through its written type, the property it destructures, or the value it is set from. */
    const isLibraryTyped = (
      declaration: ts.Declaration,
      depth: number,
    ): boolean => {
      if (
        ts.isBindingElement(declaration) &&
        ts.isObjectBindingPattern(declaration.parent)
      ) {
        const property = checker
          .getTypeAtLocation(declaration.parent)
          .getProperty((declaration.propertyName ?? declaration.name).getText())
        return property !== undefined && isLibrarySymbol(property, depth)
      }
      const written =
        ts.isTypeAliasDeclaration(declaration) ||
        ts.isVariableDeclaration(declaration) ||
        ts.isParameter(declaration) ||
        ts.isPropertySignature(declaration) ||
        ts.isPropertyDeclaration(declaration)
          ? declaration.type
          : undefined
      if (written !== undefined) return isLibraryTypeNode(written, depth)
      const initializer = ts.isVariableDeclaration(declaration)
        ? declaration.initializer
        : undefined
      const source =
        initializer !== undefined && ts.isPropertyAccessExpression(initializer)
          ? initializer.name
          : initializer
      const symbol =
        source === undefined ? undefined : checker.getSymbolAtLocation(source)
      return symbol !== undefined && isLibrarySymbol(symbol, depth)
    }

    /** A symbol a library declares, or whose type comes from one. */
    const isLibrarySymbol = (symbol: ts.Symbol, depth: number): boolean => {
      const declarations = symbol.declarations ?? []
      return (
        declarations.some(isLibraryDeclaration) ||
        (depth > 0 &&
          declarations.some((declaration) =>
            isLibraryTyped(declaration, depth - 1),
          ))
      )
    }

    /** A pair of variants named as a state and declared as a closed union in the code's own files, not one narrowed out of a string. */
    const isOwnNamedState = (
      subject: TSESTree.Node,
      type: ts.Type,
    ): boolean => {
      const symbol = declaringSymbol(subject)
      const declared =
        symbol === undefined
          ? type
          : constrained(checker.getTypeOfSymbol(symbol))
      return (
        (STATE_MEMBER_NAMES.has(nameOf(subject)?.name ?? '') ||
          STATE_TYPE_NAME.test(typeName(type) ?? '')) &&
        variantCount(declared) >= MINIMUM_NAMED_VARIANTS &&
        ![type.aliasSymbol, ownSymbolOf(subject)].some(
          (origin) =>
            origin !== undefined &&
            isLibrarySymbol(origin, LIBRARY_SEARCH_DEPTH),
        )
      )
    }

    /** The variants of the state a value holds where a test of one must be a match; 0 where it need not. */
    const stateVariants = (
      branching: TSESTree.Node,
      subject: TSESTree.Node,
      branches: ReadonlyArray<TSESTree.Node>,
    ): number => {
      const type = constrained(typeOf(subject))
      const count = variantCount(type)
      if (count >= MINIMUM_VARIANTS) return count
      const isPlainAttributeValue =
        isInAttribute(branching) &&
        !branches.some((branch) =>
          descendants(branch, context.sourceCode.visitorKeys, isFunction).some(
            isJsx,
          ),
        )
      return count === MINIMUM_NAMED_VARIANTS &&
        isTernary(branching) &&
        !isInlinePick(branching) &&
        !isOneVariantRender(branching) &&
        !isPlainAttributeValue &&
        isOwnNamedState(subject, type) &&
        canUseMatch(context.filename)
        ? count
        : 0
    }

    /** One of three or more `{value === x && …}` renders side by side, which plugin/match-long-branches reports. */
    const isLongRenderRow = (
      conjunction: TSESTree.LogicalExpression,
      comparison: TSESTree.BinaryExpression,
    ): boolean => {
      const container = conjunction.parent
      const element = container?.parent
      if (
        comparison.operator !== '===' ||
        container?.type !== AST_NODE_TYPES.JSXExpressionContainer ||
        (element?.type !== AST_NODE_TYPES.JSXElement &&
          element?.type !== AST_NODE_TYPES.JSXFragment)
      ) {
        return false
      }
      const cases = element.children.flatMap((child) => {
        if (
          child.type !== AST_NODE_TYPES.JSXExpressionContainer ||
          child.expression.type !== AST_NODE_TYPES.LogicalExpression ||
          child.expression.operator !== '&&'
        ) {
          return []
        }
        const sibling = asComparison(child.expression.left)
        return sibling?.operator === '===' &&
          textOf(sibling.left) === textOf(comparison.left)
          ? [textOf(sibling.right)]
          : []
      })
      return new Set(cases).size >= MINIMUM_VARIANTS
    }

    const yields = (branches: ReadonlyArray<TSESTree.Node>): boolean =>
      branches.some(
        (branch) =>
          !isFunction(branch) &&
          descendants(branch, context.sourceCode.visitorKeys, isFunction).some(
            (node) => node.type === AST_NODE_TYPES.YieldExpression,
          ),
      )

    const reportVariantTest = (
      branching: TSESTree.Node,
      test: TSESTree.Node,
      branches: ReadonlyArray<TSESTree.Node>,
    ): void => {
      const comparison = asComparison(test)
      const subject =
        comparison === undefined ? undefined : subjectOf(comparison)
      if (subject === undefined || yields(branches)) return
      const count = stateVariants(branching, subject, branches)
      if (count > 0) {
        context.report({
          node: test,
          messageId: count === MINIMUM_NAMED_VARIANTS ? 'pair' : 'variant',
          data: {
            text: textOf(test),
            count: String(count),
            subject: textOf(subject),
          },
        })
      }
    }

    return {
      ConditionalExpression(ternary) {
        if (!isNestedTernary(ternary)) {
          reportVariantTest(ternary, ternary.test, [
            ternary.consequent,
            ternary.alternate,
          ])
        }
      },
      'LogicalExpression[operator="&&"]'(
        conjunction: TSESTree.LogicalExpression,
      ) {
        const comparison = asComparison(conjunction.left)
        if (
          comparison !== undefined &&
          !isCondition(conjunction) &&
          !isBooleanLike(typeOf(conjunction.right)) &&
          !isLongRenderRow(conjunction, comparison)
        ) {
          reportVariantTest(conjunction, comparison, [conjunction.right])
        }
      },
    }
  },
})
