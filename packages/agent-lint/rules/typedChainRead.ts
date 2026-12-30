import ts from 'typescript'

/** Modules whose functions read the chain through the viem client handed to them first. */
const READ_MODULES: ReadonlySet<string> = new Set([
  'viem/actions',
  '@ensdomains/ensjs/public',
  '@ensdomains/ensjs/public/v1',
  '@ensdomains/ensjs/public/v2',
])

/**
 * Public actions that read nothing now: subscriptions, which may invalidate a
 * query, the filters they install and remove, and the writes the plugin
 * no-client-method-writes lists.
 */
const NOT_READS =
  /^(?:watch[A-Z]\w*|create\w*Filter|uninstallFilter|(?:writeContract|sendTransaction|sendRawTransaction|sendCalls|deployContract)(?:Sync)?)$/u

const isViemDeclaration = (node: ts.Node): boolean =>
  node.getSourceFile().fileName.includes('/node_modules/viem/')

/** A member of viem's `PublicActions`, the actions of a public client. */
const isPublicActionsMember = (declaration: ts.Declaration): boolean =>
  ts.isTypeLiteralNode(declaration.parent) &&
  ts.isTypeAliasDeclaration(declaration.parent.parent) &&
  declaration.parent.parent.name.text === 'PublicActions' &&
  isViemDeclaration(declaration)

/** A viem action of a public client, not one of a wallet or a test node. */
const isPublicActionFunction = (declaration: ts.Declaration): boolean =>
  /\/node_modules\/viem\/_types\/actions\/(?:public|ens)\//u.test(
    declaration.getSourceFile().fileName,
  )

/** The call hands a viem `Client` as its first argument, by the signature it resolves to. */
const hasClientFirst = (
  checker: ts.TypeChecker,
  call: ts.CallExpression,
): boolean => {
  const [first] = checker.getResolvedSignature(call)?.parameters ?? []
  const alias =
    first === undefined ? undefined : checker.getTypeOfSymbol(first).aliasSymbol
  return (
    alias?.name === 'Client' &&
    (alias.declarations ?? []).some(isViemDeclaration)
  )
}

/** The name a public action imported from viem or ENSjs is exported under. */
const importedReadName = (
  checker: ts.TypeChecker,
  call: ts.CallExpression,
  callee: ts.Identifier,
): string | undefined => {
  const symbol = checker.getSymbolAtLocation(callee)
  const specifier = symbol?.declarations?.[0]
  if (symbol === undefined || specifier === undefined) return undefined
  if (!ts.isImportSpecifier(specifier)) return undefined
  const { moduleSpecifier } = specifier.parent.parent.parent
  if (!ts.isStringLiteral(moduleSpecifier)) return undefined
  const isPublicAction =
    moduleSpecifier.text !== 'viem/actions' ||
    (checker.getAliasedSymbol(symbol).declarations ?? []).some(
      isPublicActionFunction,
    )
  return READ_MODULES.has(moduleSpecifier.text) &&
    isPublicAction &&
    hasClientFirst(checker, call)
    ? (specifier.propertyName ?? specifier.name).text
    : undefined
}

/** The name viem or ENSjs gives the chain read a call makes. */
const readName = (
  checker: ts.TypeChecker,
  call: ts.CallExpression,
): string | undefined => {
  const callee = call.expression
  if (ts.isIdentifier(callee)) return importedReadName(checker, call, callee)
  if (!ts.isPropertyAccessExpression(callee)) return undefined
  const declarations =
    checker.getSymbolAtLocation(callee.name)?.declarations ?? []
  return declarations.some(isPublicActionsMember) ? callee.name.text : undefined
}

/**
 * A chain read known by its type, under any local name: a method of viem's
 * `PublicActions` on any client, or a public action imported from
 * `viem/actions` or ENSjs's `public` entry points and called with a viem
 * `Client` first. Subscriptions, filters and writes are no reads.
 */
export const typedChainRead =
  (checker: ts.TypeChecker) =>
  (call: ts.CallExpression): boolean => {
    const name = readName(checker, call)
    return name !== undefined && !NOT_READS.test(name)
  }
