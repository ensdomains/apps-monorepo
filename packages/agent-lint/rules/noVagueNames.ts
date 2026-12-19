import {
  ASTUtils,
  ESLintUtils,
  type ParserServices,
  type ParserServicesWithTypeInformation,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import ts from 'typescript'
import {
  calleeName,
  type FunctionNode,
  isAbsent,
  isFunction,
  withoutWrappers,
} from './ast.ts'
import { createRule } from './create.ts'
import { importOf } from './libraryCallbacks.ts'

/**
 * Names that say only a value's type, abbreviate it, or hold its place:
 * `str`, `res`, `tmp`, `foo`. Each has a name of its meaning instead.
 */
const VAGUE_NAMES: ReadonlySet<string> = new Set([
  'arr',
  'bool',
  'cb',
  'fn',
  'foo',
  'func',
  'num',
  'obj',
  'res',
  'str',
  'stuff',
  'temp',
  'thing',
  'tmp',
  'val',
])

/**
 * Common abbreviations, each with the word it shortens. `desc` is left out:
 * in this code it means a descending sort order.
 */
const ABBREVIATIONS: ReadonlyMap<string, string> = new Map([
  ['btn', 'button'],
  ['cfg', 'config'],
  ['elem', 'element'],
  ['evt', 'event'],
  ['idx', 'index'],
  ['len', 'length'],
  ['msg', 'message'],
  ['opts', 'options'],
  ['req', 'request'],
  ['resp', 'response'],
])

/** A vague word with a number in place of a meaning: `data2`, `value1`, `result3`. */
const NUMBERED_NAME =
  /^(?:data|value|val|item|result|res|temp|tmp|obj|str|arr|thing|info|stuff)\d+$/

/** `check` is vague as a function's name; as a value it is often a domain's own word. */
const VAGUE_FUNCTION_NAMES: ReadonlySet<string> = new Set(['check'])

/** The definitions a name is chosen for: variables, functions, parameters and catch errors. */
const OWN_DEFINITIONS: ReadonlySet<string> = new Set([
  'Variable',
  'FunctionName',
  'Parameter',
  'CatchClause',
])

/**
 * A name taken from an object, such as a prop or a field of a response, is
 * the object's: `{ data: response }` renames it, `{ data }` does not.
 */
const isTakenFromObject = (identifier: TSESTree.Node): boolean => {
  const parent = identifier.parent
  if (parent?.type === 'AssignmentPattern') return isTakenFromObject(parent)
  return (
    parent?.type === 'Property' &&
    parent.parent?.type === 'ObjectPattern' &&
    parent.shorthand
  )
}

/**
 * A variable named for the property it reads, as a destructuring keeps it:
 * `const req = c.req`, `const msg = line?.msg`.
 */
const isReadFromSameProperty = (identifier: TSESTree.Identifier): boolean => {
  const declarator = identifier.parent
  if (
    declarator?.type !== 'VariableDeclarator' ||
    declarator.id !== identifier ||
    declarator.init === null
  ) {
    return false
  }
  const read = withoutWrappers(declarator.init)
  return (
    read.type === 'MemberExpression' &&
    !read.computed &&
    read.property.type === 'Identifier' &&
    read.property.name === identifier.name
  )
}

const holdsFunction = (definition: TSESLint.Scope.Definition): boolean => {
  if (definition.type === 'FunctionName') return true
  const node = definition.node
  return (
    node.type === 'VariableDeclarator' &&
    (node.init?.type === 'ArrowFunctionExpression' ||
      node.init?.type === 'FunctionExpression')
  )
}

/** A one-letter name may live this many lines past its declaration. */
const TINY_SCOPE_LINES = 3

const ONE_LETTER = /^[A-Za-z]$/

/** Where an array method's callback takes the index: `map((item, index) => …)`. */
const INDEX_POSITIONS: ReadonlyMap<string, number> = new Map([
  ['every', 1],
  ['filter', 1],
  ['find', 1],
  ['findIndex', 1],
  ['findLast', 1],
  ['findLastIndex', 1],
  ['flatMap', 1],
  ['forEach', 1],
  ['from', 1],
  ['map', 1],
  ['some', 1],
  ['reduce', 2],
  ['reduceRight', 2],
])

const COORDINATE_PARTNERS: ReadonlyMap<string, ReadonlyArray<string>> = new Map(
  [
    ['x', ['y']],
    ['y', ['x']],
    ['z', ['x', 'y']],
  ],
)

/** Calls that take a Hono route handler or middleware: `app.get(path, (c) => …)`. */
const HONO_HANDLER_CALLS: ReadonlySet<string> = new Set([
  'all',
  'createHandlers',
  'createMiddleware',
  'delete',
  'get',
  'notFound',
  'on',
  'onError',
  'options',
  'patch',
  'post',
  'put',
  'use',
])

/** The lines from a name's declaration to its last use. */
const spanOf = (
  variable: TSESLint.Scope.Variable,
  identifier: TSESTree.Identifier,
): number =>
  Math.max(
    identifier.loc.start.line,
    ...variable.references.map(
      (reference) => reference.identifier.loc.end.line,
    ),
  ) - identifier.loc.start.line

const isLoopCounter = (definition: TSESLint.Scope.Definition): boolean =>
  definition.type === 'Variable' &&
  definition.parent?.parent?.type === 'ForStatement'

/** The call a parameter's function is passed to as a callback, if it is. */
const callbackCall = (
  definition: TSESLint.Scope.Definition,
): TSESTree.CallExpression | undefined => {
  const callback = definition.node
  const call = callback.parent
  return definition.type === 'Parameter' &&
    call?.type === 'CallExpression' &&
    call.arguments.some((argument) => argument === callback)
    ? call
    : undefined
}

const isCallbackIndex = (
  definition: TSESLint.Scope.Definition,
  identifier: TSESTree.Identifier,
): boolean => {
  const call = callbackCall(definition)
  const callback = definition.node
  return (
    call !== undefined &&
    isFunction(callback) &&
    INDEX_POSITIONS.get(calleeName(call.callee) ?? '') ===
      callback.params.indexOf(identifier)
  )
}

/** A type imported from `hono`, directly or through one local alias: `type AppContext = Context<Env>`. */
const isHonoType = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  type: TSESTree.TypeNode | undefined,
  canFollowAlias: boolean,
): boolean => {
  if (type?.type !== 'TSTypeReference' || type.typeName.type !== 'Identifier') {
    return false
  }
  if (
    /^hono(?:\/|$)/u.test(importOf(sourceCode, type.typeName)?.source ?? '')
  ) {
    return true
  }
  const alias = ASTUtils.findVariable(
    sourceCode.getScope(type.typeName),
    type.typeName.name,
  )?.defs[0]?.node
  return (
    canFollowAlias &&
    alias?.type === 'TSTypeAliasDeclaration' &&
    isHonoType(sourceCode, alias.typeAnnotation, false)
  )
}

const isHonoContext = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  definition: TSESLint.Scope.Definition,
  identifier: TSESTree.Identifier,
): boolean => {
  const call = callbackCall(definition)
  return (
    (call !== undefined &&
      HONO_HANDLER_CALLS.has(calleeName(call.callee) ?? '')) ||
    isHonoType(sourceCode, identifier.typeAnnotation?.typeAnnotation, true)
  )
}

/** The letters that keep their convention: an index, a coordinate, Hono's context. */
const isConventionalLetter = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  variable: TSESLint.Scope.Variable,
  definition: TSESLint.Scope.Definition,
  identifier: TSESTree.Identifier,
): boolean => {
  switch (identifier.name) {
    case 'i':
    case 'j':
    case 'k':
      return (
        isLoopCounter(definition) || isCallbackIndex(definition, identifier)
      )
    case 'x':
    case 'y':
    case 'z':
      return (COORDINATE_PARTNERS.get(identifier.name) ?? []).some((partner) =>
        variable.scope.set.has(partner),
      )
    case 'c':
      return isHonoContext(sourceCode, definition, identifier)
    default:
      return false
  }
}

const isOneLetterTooFar = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  variable: TSESLint.Scope.Variable,
  definition: TSESLint.Scope.Definition,
  identifier: TSESTree.Identifier,
): boolean =>
  ONE_LETTER.test(identifier.name) &&
  spanOf(variable, identifier) > TINY_SCOPE_LINES &&
  !isConventionalLetter(sourceCode, variable, definition, identifier)

/**
 * A function whose parameters only this code names: a function declaration, a
 * method of a class that extends and implements nothing, or a function held in
 * a variable without a type.
 */
const hasOwnSignature = (functionNode: FunctionNode): boolean => {
  const parent = functionNode.parent
  if (functionNode.type === 'FunctionDeclaration') return true
  if (parent?.type === 'MethodDefinition') {
    const owner = parent.parent.parent
    return owner.superClass === null && (owner.implements ?? []).length === 0
  }
  return (
    parent?.type === 'VariableDeclarator' &&
    parent.init === functionNode &&
    parent.id.typeAnnotation === undefined
  )
}

/**
 * The types a function takes its signature from: the type it is passed or
 * assigned as, or, for a method, the method of that name on its object's type
 * or on the types its class extends and implements.
 */
const shapingTypes = (
  services: ParserServicesWithTypeInformation,
  functionNode: FunctionNode,
): ReadonlyArray<ts.Type> => {
  const checker = services.program.getTypeChecker()
  const nodeMap = services.esTreeNodeToTSNodeMap
  const parent = functionNode.parent
  const isMethod =
    parent?.type === 'MethodDefinition' ||
    (parent?.type === 'Property' && parent.method)
  if (!isMethod) {
    const typeScriptNode = nodeMap.get(functionNode)
    const contextual = ts.isExpression(typeScriptNode)
      ? checker.getContextualType(typeScriptNode)
      : undefined
    return contextual === undefined ? [] : [contextual]
  }
  const method = nodeMap.get(parent)
  if (!ts.isMethodDeclaration(method)) return []
  const owner = method.parent
  const owners = ts.isClassLike(owner)
    ? (owner.heritageClauses ?? []).flatMap((clause) =>
        clause.types.map((heritage) => checker.getTypeAtLocation(heritage)),
      )
    : [checker.getContextualType(owner)]
  return owners.flatMap((ownerType) => {
    const property = ownerType?.getProperty(method.name.getText())
    return property === undefined
      ? []
      : [checker.getTypeOfSymbolAtLocation(property, method)]
  })
}

const MOCKS_FOLDER = /(?:^|[/\\])__mocks__[/\\]/u

/**
 * A function passed to a call whose callee has no type at all (an untyped
 * module's import): what that callee names its parameters is unknown.
 */
const isUntypedCallback = (
  services: ParserServicesWithTypeInformation,
  functionNode: FunctionNode,
): boolean => {
  const call = functionNode.parent
  if (
    (call?.type !== 'CallExpression' && call?.type !== 'NewExpression') ||
    !call.arguments.some((argument) => argument === functionNode)
  ) {
    return false
  }
  const calleeType = services.program
    .getTypeChecker()
    .getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(call.callee))
  return (calleeType.flags & ts.TypeFlags.Any) !== 0
}

/** Inside `declare module 'name' { … }`, which repeats an outside API's names. */
const isInModuleDeclaration = (node: TSESTree.Node): boolean => {
  const parent = node.parent
  if (isAbsent(parent)) return false
  return (
    (parent.type === 'TSModuleDeclaration' && parent.id.type === 'Literal') ||
    isInModuleDeclaration(parent)
  )
}

/**
 * A name the code takes over rather than chooses: any inside a `declare
 * module` block, and a parameter that keeps the name the signature it is
 * typed by gives it at its position, such as Node's handler `(req, res)`.
 * Where that signature is our own, the name is reported where it is declared.
 * Without types, or for a callback to a callee with no type, the name passes.
 */
const isNamedElsewhere = (
  services: ParserServices,
  definition: TSESLint.Scope.Definition,
  identifier: TSESTree.Identifier,
): boolean => {
  if (isInModuleDeclaration(identifier)) return true
  if (definition.type !== 'Parameter') return false
  const functionNode = definition.node
  if (!isFunction(functionNode) || hasOwnSignature(functionNode)) return false
  if (services.program === null) return true
  if (isUntypedCallback(services, functionNode)) return true
  const position = functionNode.params.findIndex(
    (parameter) =>
      parameter === identifier ||
      (parameter.type === 'AssignmentPattern' && parameter.left === identifier),
  )
  const ownNode = services.esTreeNodeToTSNodeMap.get(functionNode)
  return shapingTypes(services, functionNode)
    .flatMap((type) => (type.isUnion() ? type.types : [type]))
    .flatMap((type) => type.getCallSignatures())
    .some((signature) => {
      const declaration = signature.getParameters()[position]?.declarations?.[0]
      // A generic callee such as useCallback<T> infers the function's own signature.
      return (
        declaration !== undefined &&
        declaration.parent !== ownNode &&
        ts.getNameOfDeclaration(declaration)?.getText() === identifier.name
      )
    })
}

const isVague = (
  name: string,
  definition: TSESLint.Scope.Definition,
): boolean =>
  VAGUE_NAMES.has(name) ||
  NUMBERED_NAME.test(name) ||
  (VAGUE_FUNCTION_NAMES.has(name) && holdsFunction(definition))

/**
 * The TypeScript README "Naming conventions" and core.md "Descriptive,
 * intention-revealing naming": names say what a thing is or does, not its
 * type, and are not abbreviated. Reports a variable, function, parameter or
 * catch error named from a short list of names that say only the type,
 * abbreviate or hold a place (`str`, `res`, `tmp`, `foo`), a vague word with a
 * number (`data2`), a function named `check`, and a one-letter name that
 * lives more than three lines past its declaration ("single letters outside
 * tiny scopes"). A name destructured from an object is the object's, an import
 * is its module's, and a type parameter has its own rule.
 */
export const noVagueNames = createRule({
  name: 'no-vague-names',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'A name says what the value means, not its type, an abbreviation, a placeholder or one letter',
    },
    messages: {
      abbreviation:
        '`{{name}}` is an abbreviation. Write it out as `{{word}}`, or name the value for its meaning in the domain.',
      vague:
        '`{{name}}` says nothing about what the value means. Name it for its meaning in the domain, written out in full (`response`, not `res`; `ownerName`, not `str`; `resolveOwner`, not `check`).',
      oneLetter:
        "`{{name}}` is one letter used {{span}} lines past its declaration. Write the name out for what the value means (`label`, not `l`; `error`, not `e`); one letter stays only as `_`, a type parameter, `i`, `j` or `k` counting a loop or indexing an array callback, `x`, `y` or `z` beside a partner coordinate, and Hono's context `c`.",
    },
    schema: [],
  },
  create(context) {
    // A mock in a __mocks__ folder copies the names of what it stands in for.
    if (MOCKS_FOLDER.test(context.filename)) return {}
    const services = ESLintUtils.getParserServices(context, true)
    return {
      'Program:exit'() {
        const scopeManager = context.sourceCode.scopeManager
        if (scopeManager === null) return
        for (const scope of scopeManager.scopes) {
          for (const variable of scope.variables) {
            for (const definition of variable.defs) {
              const identifier = definition.name
              if (
                !OWN_DEFINITIONS.has(definition.type) ||
                identifier.type !== 'Identifier' ||
                isTakenFromObject(identifier) ||
                isReadFromSameProperty(identifier)
              ) {
                continue
              }
              const word = ABBREVIATIONS.get(identifier.name)
              if (word !== undefined) {
                if (!isNamedElsewhere(services, definition, identifier)) {
                  context.report({
                    // The name alone, without its type annotation.
                    loc: {
                      start: identifier.loc.start,
                      end: {
                        line: identifier.loc.start.line,
                        column:
                          identifier.loc.start.column + identifier.name.length,
                      },
                    },
                    messageId: 'abbreviation',
                    data: { name: identifier.name, word },
                  })
                }
              } else if (isVague(identifier.name, definition)) {
                context.report({
                  node: identifier,
                  messageId: 'vague',
                  data: { name: identifier.name },
                })
              } else if (
                isOneLetterTooFar(
                  context.sourceCode,
                  variable,
                  definition,
                  identifier,
                )
              ) {
                context.report({
                  node: identifier,
                  messageId: 'oneLetter',
                  data: {
                    name: identifier.name,
                    span: String(spanOf(variable, identifier)),
                  },
                })
              }
            }
          }
        }
      },
    }
  },
})
