import {
  ASTUtils,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'

/**
 * Option keys whose function fails by throwing: TanStack Query's and
 * Router's, and a Cloudflare Worker's scheduled and queue handlers (a thrown
 * run is marked failed, a thrown batch is retried).
 */
const THROWING_KEYS: ReadonlySet<string> = new Set([
  'queryFn',
  'mutationFn',
  'loader',
  'beforeLoad',
  'scheduled',
  'queue',
])

/** XState actor creators whose function fails the actor by throwing. */
const XSTATE_ACTORS: ReadonlySet<string> = new Set([
  'fromPromise',
  'fromCallback',
])

/** TanStack Start builders whose chained callbacks fail the request by throwing. */
const SERVER_BUILDERS: ReadonlySet<string> = new Set([
  'createServerFn',
  'createMiddleware',
])

export type Imported = { readonly source: string; readonly name: string }

const importedName = (
  specifier:
    | TSESTree.ImportClause
    | TSESTree.TSImportEqualsDeclaration
    | TSESTree.ImportSpecifier,
): string => {
  if (specifier.type !== 'ImportSpecifier') return 'default'
  return specifier.imported.type === 'Identifier'
    ? specifier.imported.name
    : specifier.imported.value
}

/** Where `identifier` was imported from, and under which name. */
export const importOf = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  identifier: TSESTree.Identifier,
): Imported | undefined => {
  const variable = ASTUtils.findVariable(
    sourceCode.getScope(identifier),
    identifier.name,
  )
  const definition = variable?.defs[0]
  if (
    definition?.type !== 'ImportBinding' ||
    definition.parent.type !== 'ImportDeclaration'
  ) {
    return undefined
  }
  return {
    source: definition.parent.source.value,
    name: importedName(definition.node),
  }
}

export const isTanstackImport = (
  imported: Imported | undefined,
  names: ReadonlySet<string>,
): boolean =>
  imported?.source.startsWith('@tanstack/') === true && names.has(imported.name)

/** The first callee of a builder chain such as `createServerFn().handler(serverFunction)`. */
const chainRoot = (node: TSESTree.Node): TSESTree.Node => {
  if (node.type === 'CallExpression') return chainRoot(node.callee)
  if (node.type === 'MemberExpression') return chainRoot(node.object)
  return node
}

/** `node` sits where a library calls a function and expects it to throw on failure. */
export const isLibraryCallbackPosition = (
  sourceCode: Readonly<TSESLint.SourceCode>,
  node: TSESTree.Node,
): boolean => {
  const parent = node.parent
  if (parent?.type === 'Property' && parent.value === node) {
    return (
      !parent.computed &&
      parent.key.type === 'Identifier' &&
      THROWING_KEYS.has(parent.key.name)
    )
  }
  if (
    parent?.type !== 'CallExpression' ||
    !parent.arguments.some((argument) => argument === node)
  ) {
    return false
  }
  if (parent.callee.type === 'Identifier') {
    const imported = importOf(sourceCode, parent.callee)
    return imported?.source === 'xstate' && XSTATE_ACTORS.has(imported.name)
  }
  const root = chainRoot(parent.callee)
  return (
    root.type === 'Identifier' &&
    isTanstackImport(importOf(sourceCode, root), SERVER_BUILDERS)
  )
}
