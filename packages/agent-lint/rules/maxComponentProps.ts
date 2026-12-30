import {
  AST_NODE_TYPES,
  ASTUtils,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match, P } from 'ts-pattern'
import {
  calleeName,
  descendants,
  type FunctionNode,
  isAbsent,
  isFunction,
  outermostWrapper,
  wrapperCall,
} from './ast.ts'
import { createRule } from './create.ts'

/** The most props a component takes before each further one is reported. */
export const MAX_PROPS = 10

/** Utility types whose first type argument is the props type itself. */
const TRANSPARENT_TYPES: ReadonlySet<string> = new Set([
  'Readonly',
  'Partial',
  'Required',
  'PropsWithChildren',
])

/** The name of the const that holds the function, also through memo(…) or forwardRef(…). */
const holderOf = (
  functionNode: FunctionNode,
): TSESTree.Identifier | undefined => {
  const holder = outermostWrapper(functionNode).parent
  return holder?.type === 'VariableDeclarator' &&
    holder.parent.kind === 'const' &&
    holder.id.type === 'Identifier'
    ? holder.id
    : undefined
}

const componentName = (
  functionNode: FunctionNode,
): TSESTree.Identifier | undefined =>
  match(functionNode)
    .with(
      { type: AST_NODE_TYPES.FunctionDeclaration },
      (declaration) => declaration.id ?? undefined,
    )
    .otherwise(() => holderOf(functionNode))

/** JSX anywhere in a returned expression, also in `items.map(…)` or in the branches of a `match(…)`. */
const holdsJsx = (
  node: TSESTree.Node | null | undefined,
  keys: TSESLint.SourceCode.VisitorKeys,
): boolean =>
  !isAbsent(node) &&
  descendants(node, keys).some(
    (inner) => inner.type === 'JSXElement' || inner.type === 'JSXFragment',
  )

const returnsJsx = (
  functionNode: FunctionNode,
  keys: TSESLint.SourceCode.VisitorKeys,
): boolean =>
  match(functionNode.body)
    .with({ type: AST_NODE_TYPES.BlockStatement }, (block) =>
      descendants(block, keys, isFunction).some(
        (node) =>
          node.type === 'ReturnStatement' && holdsJsx(node.argument, keys),
      ),
    )
    .otherwise(() => holdsJsx(functionNode.body, keys))

/**
 * The name of the component `functionNode` is: a capitalised function that
 * returns JSX, declared or held by a const, also through memo(…) or
 * forwardRef(…).
 */
export const componentIdentifier = (
  functionNode: FunctionNode,
  keys: TSESLint.SourceCode.VisitorKeys,
): TSESTree.Identifier | undefined => {
  const name = componentName(functionNode)
  return name !== undefined &&
    /^[A-Z]/u.test(name.name) &&
    returnsJsx(functionNode, keys)
    ? name
    : undefined
}

type Keys = ReadonlyArray<TSESTree.Node>

const keysOf = (members: ReadonlyArray<TSESTree.TypeElement>): Keys =>
  members.flatMap((member) =>
    member.type === 'TSPropertySignature' || member.type === 'TSMethodSignature'
      ? [member.key]
      : [],
  )

/** The members of a union type, or the one type that is not a union. */
const unionParts = (
  keys: TSESTree.TypeNode | undefined,
): ReadonlyArray<TSESTree.TypeNode | undefined> =>
  match(keys)
    .with({ type: AST_NODE_TYPES.TSUnionType }, (union) => union.types)
    .otherwise(() => [keys])

/** The keys `Pick<Type, 'a' | 'b'>` names: each string literal of its second argument. */
const pickedKeys = (keys: TSESTree.TypeNode | undefined): Keys =>
  unionParts(keys).flatMap((key) =>
    match(key)
      .with({ type: AST_NODE_TYPES.TSLiteralType }, (literalType) => [
        literalType,
      ])
      .otherwise(() => []),
  )

/** The names `Omit<Type, 'a' | 'b'>` leaves out; undefined when one is not a string literal. */
const omittedNames = (
  keys: TSESTree.TypeNode | undefined,
): ReadonlySet<string> | undefined => {
  const parts = unionParts(keys)
  const names = parts.flatMap((part) =>
    part?.type === 'TSLiteralType' &&
    part.literal.type === 'Literal' &&
    typeof part.literal.value === 'string'
      ? [part.literal.value]
      : [],
  )
  return names.length === parts.length ? new Set(names) : undefined
}

const keyName = (key: TSESTree.Node): string | undefined => {
  if (key.type === 'Identifier') return key.name
  const literal = match(key)
    .with(
      { type: AST_NODE_TYPES.TSLiteralType },
      (literalType) => literalType.literal,
    )
    .otherwise(() => key)
  return match(literal)
    .with({ type: AST_NODE_TYPES.Literal }, (value) => String(value.value))
    .otherwise(() => undefined)
}

/** A key written in brackets, in a type member or a destructured property. */
const isComputedKey = (key: TSESTree.Node): boolean =>
  match(key.parent)
    .with(
      {
        type: P.union(
          AST_NODE_TYPES.TSPropertySignature,
          AST_NODE_TYPES.TSMethodSignature,
          AST_NODE_TYPES.Property,
        ),
      },
      (member) => member.computed,
    )
    .otherwise(() => false)

/** How the rule names a computed key; undefined when the name cannot be known. */
type ComputedName = (key: TSESTree.Node) => string | undefined

/** The prop a value spells: a string, a number, or a template with no expression. */
const spelledName = (
  value: TSESTree.Node | null | undefined,
): string | undefined =>
  match(value)
    .with({ type: AST_NODE_TYPES.Literal }, (literal) =>
      typeof literal.value === 'string' || typeof literal.value === 'number'
        ? String(literal.value)
        : undefined,
    )
    .with(
      { type: AST_NODE_TYPES.TemplateLiteral, expressions: [] },
      (template) => template.quasis[0]?.value.cooked ?? undefined,
    )
    .with(
      {
        type: P.union(
          AST_NODE_TYPES.TSAsExpression,
          AST_NODE_TYPES.TSSatisfiesExpression,
        ),
      },
      (wrapped) => spelledName(wrapped.expression),
    )
    .otherwise(() => undefined)

/** The declaration a name of this file stands for: a `const`'s value, or an enum. */
const declarationOf = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): TSESTree.Node | undefined => {
  const definitions =
    ASTUtils.findVariable(sourceCode.getScope(identifier), identifier)?.defs ??
    []
  const [definition] = definitions
  if (definitions.length !== 1 || definition === undefined) return undefined
  return match(definition.node)
    .with(
      {
        type: AST_NODE_TYPES.VariableDeclarator,
        id: { type: AST_NODE_TYPES.Identifier, typeAnnotation: P.nullish },
        parent: { kind: 'const' },
      },
      (declarator) => declarator.init ?? undefined,
    )
    .with(
      { type: AST_NODE_TYPES.TSEnumDeclaration },
      (declaration) => declaration,
    )
    .otherwise(() => undefined)
}

/** The value an object written in this file holds under `name`; none when a spread or a computed key could replace it. */
const memberValue = (
  container: TSESTree.Node | undefined,
  name: string,
): TSESTree.Node | undefined =>
  match(container)
    .with(
      {
        type: P.union(
          AST_NODE_TYPES.TSAsExpression,
          AST_NODE_TYPES.TSSatisfiesExpression,
        ),
      },
      (wrapped) => memberValue(wrapped.expression, name),
    )
    .with({ type: AST_NODE_TYPES.ObjectExpression }, (object) => {
      const properties = object.properties.flatMap((property) =>
        property.type === 'Property' ? [property] : [],
      )
      return properties.length === object.properties.length &&
        properties.every((property) => !property.computed)
        ? properties.findLast((property) => keyName(property.key) === name)
            ?.value
        : undefined
    })
    .with(
      { type: AST_NODE_TYPES.TSEnumDeclaration },
      (declaration) =>
        declaration.body.members.find((member) => keyName(member.id) === name)
          ?.initializer,
    )
    .otherwise(() => undefined)

/**
 * The prop a computed key names, read from this file's own text: what it
 * spells, the value of a `const` of this file, or the value of a member of an
 * object or enum of this file. Undefined for any other key: a name imported,
 * a call such as `Symbol()`, or an enum member with no written value.
 */
const ownTextName = (
  key: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
): string | undefined =>
  match(key)
    .with({ type: AST_NODE_TYPES.Identifier }, (identifier) =>
      spelledName(declarationOf(identifier, sourceCode)),
    )
    .with(
      {
        type: AST_NODE_TYPES.MemberExpression,
        computed: false,
        object: { type: AST_NODE_TYPES.Identifier },
        property: { type: AST_NODE_TYPES.Identifier },
      },
      (member) =>
        spelledName(
          memberValue(
            declarationOf(member.object, sourceCode),
            member.property.name,
          ),
        ),
    )
    .otherwise(() => spelledName(key))

/** The type literal, interface body or pattern a key is written in; none for a key a `Pick` names. */
const partOf = (key: TSESTree.Node): TSESTree.Node | undefined =>
  match(key.parent)
    .with(
      {
        type: P.union(
          AST_NODE_TYPES.TSPropertySignature,
          AST_NODE_TYPES.TSMethodSignature,
          AST_NODE_TYPES.Property,
        ),
      },
      (member) => member.parent,
    )
    .otherwise(() => undefined)

/**
 * Whether every key is written in one type literal, interface body or
 * pattern. TypeScript lets no two keys of one part be one prop, except the
 * signatures of one method; only across parts can a prop be declared twice.
 */
const isOnePart = (keys: Keys): boolean => {
  const parts = keys.map(partOf)
  return parts.every((part) => part !== undefined && part === parts[0])
}

/**
 * Each prop once: a key declared again, narrowed or as another signature, is
 * the same prop. A computed key whose name the file does not hold is a prop
 * of its own, by its text, where the props type has one part, and is not
 * counted where it has several, since it may declare again a prop another
 * part names.
 */
const distinct = (
  keys: Keys,
  computedName: ComputedName,
  sourceCode: Readonly<TSESLint.SourceCode>,
): Keys => {
  const hasOnePart = isOnePart(keys)
  const nameOf = (key: TSESTree.Node): string | undefined => {
    if (!isComputedKey(key)) return keyName(key)
    const name = computedName(key)
    return name === undefined && hasOnePart
      ? `[${sourceCode.getText(key)}]`
      : name
  }
  const counted = keys.filter(
    (key) => !isComputedKey(key) || nameOf(key) !== undefined,
  )
  return counted.filter((key, index) => {
    const name = nameOf(key)
    return (
      name === undefined ||
      counted.findIndex((other) => nameOf(other) === name) === index
    )
  })
}

/** The parts' keys together; undefined when no part is declared in this file. */
const combined = (parts: ReadonlyArray<Keys | undefined>): Keys | undefined =>
  parts.every((part) => part === undefined)
    ? undefined
    : parts.flatMap((part) => part ?? [])

/**
 * The keys of the props a type declares in this file, following the names of
 * types declared here; undefined when no part of it is declared here.
 */
const declaredProps = (
  type: TSESTree.Node,
  sourceCode: Readonly<TSESLint.SourceCode>,
  seen: ReadonlySet<string>,
): Keys | undefined => {
  switch (type.type) {
    case 'TSTypeLiteral':
      return keysOf(type.members)
    case 'TSIntersectionType':
      return combined(
        type.types.map((part) => declaredProps(part, sourceCode, seen)),
      )
    case 'TSTypeReference':
      return match(type.typeName)
        .with({ type: AST_NODE_TYPES.Identifier }, (identifier) =>
          namedProps(identifier.name, type, sourceCode, seen),
        )
        .otherwise(() => undefined)
    case 'TSTypeAliasDeclaration':
      return declaredProps(type.typeAnnotation, sourceCode, seen)
    case 'TSInterfaceDeclaration':
      return [
        ...(combined(
          type.extends.map((heritage) =>
            match(heritage.expression)
              .with({ type: AST_NODE_TYPES.Identifier }, (identifier) =>
                namedProps(identifier.name, heritage, sourceCode, seen),
              )
              .otherwise(() => undefined),
          ),
        ) ?? []),
        ...keysOf(type.body.body),
      ]
    default:
      return undefined
  }
}

const namedProps = (
  name: string,
  reference: TSESTree.TSTypeReference | TSESTree.TSInterfaceHeritage,
  sourceCode: Readonly<TSESLint.SourceCode>,
  seen: ReadonlySet<string>,
): Keys | undefined => {
  const argument = reference.typeArguments?.params[0]
  if (name === 'Pick') return pickedKeys(reference.typeArguments?.params[1])
  if (name === 'Omit') {
    const omitted = omittedNames(reference.typeArguments?.params[1])
    return omitted === undefined || argument === undefined
      ? undefined
      : declaredProps(argument, sourceCode, seen)?.filter(
          (key) => !omitted.has(keyName(key) ?? ''),
        )
  }
  if (TRANSPARENT_TYPES.has(name)) {
    return argument === undefined
      ? undefined
      : declaredProps(argument, sourceCode, seen)
  }
  if (seen.has(name)) return undefined
  const definitions =
    ASTUtils.findVariable(sourceCode.getScope(reference), name)?.defs ?? []
  return combined(
    definitions.map((definition) =>
      declaredProps(definition.node, sourceCode, new Set([...seen, name])),
    ),
  )
}

/** forwardRef<Element, Props>(…) gives the props type as its second type argument. */
const forwardRefPropsType = (
  functionNode: FunctionNode,
): TSESTree.TypeNode | undefined => {
  const call = wrapperCall(functionNode)
  return call !== undefined && calleeName(call.callee) === 'forwardRef'
    ? call.typeArguments?.params[1]
    : undefined
}

const FUNCTION_COMPONENT_TYPES: ReadonlySet<string> = new Set([
  'FC',
  'FunctionComponent',
])

/** `const Card: FC<Props> = (props) => …` gives the props type as the type argument of its const's type. */
const functionComponentPropsType = (
  functionNode: FunctionNode,
): TSESTree.TypeNode | undefined => {
  const annotation = holderOf(functionNode)?.typeAnnotation?.typeAnnotation
  if (annotation?.type !== 'TSTypeReference') return undefined
  const typeName = match(annotation.typeName)
    .with(
      { type: AST_NODE_TYPES.TSQualifiedName },
      (qualifiedName) => qualifiedName.right,
    )
    .otherwise(() => annotation.typeName)
  return typeName.type === 'Identifier' &&
    FUNCTION_COMPONENT_TYPES.has(typeName.name)
    ? annotation.typeArguments?.params[0]
    : undefined
}

const destructuredKeys = (pattern: TSESTree.Parameter | undefined): Keys =>
  match(pattern)
    .with({ type: AST_NODE_TYPES.ObjectPattern }, (objectPattern) =>
      objectPattern.properties.flatMap((property) =>
        property.type === 'Property' ? [property.key] : [],
      ),
    )
    .otherwise(() => [])

/**
 * STYLEGUIDE "Number of Props" and react.md "Split components by complexity,
 * not by line count": a component, a capitalised function that returns JSX,
 * takes at most ten props. A prop is each property its props type declares
 * in this file (inline, or a type or interface of this file, followed by
 * name, each key a `Pick` names, and those an `Omit` of string keys leaves;
 * the type argument of `FC<…>` where the parameter has no type), or, with no
 * such type, each property its parameter destructures. A rest element is
 * not counted, and a name declared twice is one prop; a computed key counts
 * by the name this file's own text gives it, so the rule reads no types
 * (OWN_TEXT_RULES in src/filter.ts). One the file does not name is a prop of
 * its own in a props type of one part, and is not counted in one of several. Each prop beyond the tenth is reported on its own line, and
 * the message starts with the component's name in backticks: the tool
 * matches a finding to the base version's by that name (COMPONENT_RULES in
 * src/filter.ts).
 *
 * Not counted, as limits:
 * - a props type imported whole from another file, and the parts of a type
 *   that come from another file;
 * - a union of props types;
 * - a class component.
 */
export const maxComponentProps = createRule({
  name: 'max-component-props',
  meta: {
    type: 'suggestion',
    docs: { description: 'A component takes at most ten props' },
    messages: {
      tooMany:
        '`{{name}}` takes more than {{max}} props: group related props into one object, compose with children, or split the component.',
    },
    schema: [],
  },
  create(context) {
    const computedName: ComputedName = (key) =>
      ownTextName(key, context.sourceCode)
    const reportPropsBeyondLimit = (functionNode: FunctionNode): void => {
      const name = componentIdentifier(
        functionNode,
        context.sourceCode.visitorKeys,
      )?.name
      if (name === undefined) return
      const parameter = functionNode.params[0]
      const pattern = match(parameter)
        .with(
          { type: AST_NODE_TYPES.AssignmentPattern },
          (assignment) => assignment.left,
        )
        .otherwise(() => parameter)
      const type =
        (pattern?.type === 'Identifier' || pattern?.type === 'ObjectPattern'
          ? pattern.typeAnnotation?.typeAnnotation
          : undefined) ?? forwardRefPropsType(functionNode)
      const componentType = functionComponentPropsType(functionNode)
      const props =
        type === undefined
          ? ((componentType === undefined
              ? undefined
              : declaredProps(componentType, context.sourceCode, new Set())) ??
            destructuredKeys(pattern))
          : (declaredProps(type, context.sourceCode, new Set()) ?? [])
      for (const key of distinct(props, computedName, context.sourceCode).slice(
        MAX_PROPS,
      )) {
        context.report({
          node: key,
          messageId: 'tooMany',
          data: { name, max: String(MAX_PROPS) },
        })
      }
    }
    return {
      FunctionDeclaration: reportPropsBeyondLimit,
      FunctionExpression: reportPropsBeyondLimit,
      ArrowFunctionExpression: reportPropsBeyondLimit,
    }
  },
})
