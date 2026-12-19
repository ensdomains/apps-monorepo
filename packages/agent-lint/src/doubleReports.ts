import { match, P } from 'ts-pattern'
import ts from 'typescript'
import { isDirectRead } from '../rules/noEffectHelperIo.ts'
import { TYPED_QUERY_KEY } from './guidance.ts'
import type { Diagnostic } from './types.ts'

type Span = { readonly start: number; readonly end: number }

/** A line and column as an offset into the text, counting columns as the tool does. */
const offsetOf = (
  lines: ReadonlyArray<string>,
  line: number,
  column: number,
  tool: Diagnostic['tool'],
): number | undefined => {
  const lineText = lines[line - 1]
  if (lineText === undefined) return undefined
  const units = match(tool)
    .with('biome', () => Array.from(lineText))
    .with(P.union('eslint', 'tsc', 'text'), () => lineText.split(''))
    .exhaustive()
  if (column < 1 || column - 1 > units.length) return undefined
  const lineStart = lines
    .slice(0, line - 1)
    .reduce((sum, earlier) => sum + earlier.length + 1, 0)
  return lineStart + units.slice(0, column - 1).join('').length
}

const spanOf = (finding: Diagnostic, text: string): Span | undefined => {
  if (finding.column === undefined || finding.endColumn === undefined) {
    return undefined
  }
  const lines = text.split('\n')
  const start = offsetOf(lines, finding.line, finding.column, finding.tool)
  const end = offsetOf(lines, finding.endLine, finding.endColumn, finding.tool)
  return start === undefined || end === undefined ? undefined : { start, end }
}

/** Biome's span of an element of a list ends with the list's separator, which is no part of the element. */
const withoutSeparator = (span: Span, text: string): Span => {
  const element = text.slice(span.start, span.end)
  const trimmed = element.endsWith(',')
    ? element.slice(0, -1).trimEnd()
    : element
  return { start: span.start, end: span.start + trimmed.length }
}

const spans = (node: ts.Node, span: Span, source: ts.SourceFile): boolean =>
  node.getStart(source) === span.start && node.getEnd() === span.end

/** Every node of the file that spans exactly `span`, outermost first. */
const nodesAt = (
  container: ts.Node,
  span: Span,
  source: ts.SourceFile,
): ReadonlyArray<ts.Node> => [
  ...(spans(container, span, source) ? [container] : []),
  ...container
    .getChildren(source)
    .filter(
      (child) =>
        child.getFullStart() <= span.start && span.end <= child.getEnd(),
    )
    .flatMap((child) => nodesAt(child, span, source)),
]

/** The value of the filter object's own `queryKey`, when it has exactly one. */
const ownKeyOf = (
  filter: Span,
  source: ts.SourceFile,
): ts.Expression | undefined => {
  const ownKeys = nodesAt(source, filter, source)
    .filter(ts.isObjectLiteralExpression)
    .flatMap((object) => object.properties)
    .flatMap((member) =>
      ts.isPropertyAssignment(member) &&
      ts.isIdentifier(member.name) &&
      member.name.text === 'queryKey'
        ? [member.initializer]
        : [],
    )
  return ownKeys.length === 1 ? ownKeys[0] : undefined
}

/**
 * TanStack's typed-key message spans the key given by position, or the filter
 * object whose own `queryKey` it is; the plugin's finding spans the array.
 * The filter is read as syntax, so members before its key, a predicate or a
 * comment among them, cannot be taken for it.
 */
const isSameKey = (
  array: Span,
  typedKey: Span,
  source: ts.SourceFile,
): boolean => {
  if (array.start === typedKey.start && array.end === typedKey.end) return true
  const ownKey = ownKeyOf(typedKey, source)
  return (
    ownKey !== undefined &&
    ownKey.getStart(source) === array.start &&
    array.end <= ownKey.getEnd()
  )
}

/**
 * The values an expression hands on as its own: itself, and what its wrappers
 * and branches hold. An `as` is no wrapper: it changes the type handed on.
 */
const handedOn = (node: ts.Node): ReadonlyArray<ts.Node> => {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    return [node, ...handedOn(node.expression)]
  }
  if (ts.isConditionalExpression(node)) {
    return [node, ...handedOn(node.whenTrue), ...handedOn(node.whenFalse)]
  }
  return ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ? [node, ...handedOn(node.left), ...handedOn(node.right)]
    : [node]
}

/** The `return` statements of a function body, not those of functions inside it. */
const ownReturns = (
  node: ts.Node,
  source: ts.SourceFile,
): ReadonlyArray<ts.ReturnStatement> => {
  if (ts.isReturnStatement(node)) return [node]
  return ts.isFunctionLike(node)
    ? []
    : node.getChildren(source).flatMap((child) => ownReturns(child, source))
}

/** What a mapper returns: its expression body, or the value of each of its own `return`s. */
const returnedBy = (
  mapper: ts.Node,
  source: ts.SourceFile,
): ReadonlyArray<ts.Node> => {
  if (!ts.isArrowFunction(mapper) && !ts.isFunctionExpression(mapper)) {
    return []
  }
  return ts.isBlock(mapper.body)
    ? ownReturns(mapper.body, source).flatMap((statement) =>
        statement.expression === undefined
          ? []
          : handedOn(statement.expression),
      )
    : handedOn(mapper.body)
}

/**
 * The typed rule spans what enters the error channel: an `err` argument, or a
 * lifting helper's mapper. The plugin spans that same argument or mapper, or
 * a bare Error the mapper returns.
 */
const isSameErrorValue = (
  bare: Span,
  channel: Span,
  source: ts.SourceFile,
): boolean =>
  (bare.start === channel.start && bare.end === channel.end) ||
  nodesAt(source, channel, source).some((mapper) =>
    returnedBy(mapper, source).some((value) => spans(value, bare, source)),
  )

/** The plugin spans `err(new Error(…))`; its twin spans the call's one argument. */
const isArgumentOfCall = (
  call: Span,
  argument: Span,
  source: ts.SourceFile,
): boolean =>
  nodesAt(source, call, source).some(
    (node) =>
      ts.isCallExpression(node) &&
      node.arguments.length === 1 &&
      node.arguments.every((only) => spans(only, argument, source)),
  )

/** An `||` chain and every `||` it is made of, through parentheses. */
const orParts = (node: ts.Node): ReadonlyArray<ts.Node> => {
  if (ts.isParenthesizedExpression(node)) return orParts(node.expression)
  return ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.BarBarToken
    ? [node, ...orParts(node.left), ...orParts(node.right)]
    : []
}

/** The plugin spans one `||` of two plain reads; the typed rule spans the whole chain it is part of. */
const isPartOfChain = (
  pair: Span,
  chain: Span,
  source: ts.SourceFile,
): boolean =>
  nodesAt(source, chain, source).some((node) =>
    orParts(node).some((part) => spans(part, pair, source)),
  )

const descendantsOf = (
  node: ts.Node,
  source: ts.SourceFile,
): ReadonlyArray<ts.Node> =>
  node
    .getChildren(source)
    .flatMap((child) => [child, ...descendantsOf(child, source)])

/** A call the plugin reads by its name: a reader (`fetch…`, `get…`, `read…`, `query…`) or `.json()`. */
const isNamedRead = (node: ts.Node): boolean =>
  ts.isCallExpression(node) &&
  /^(?:(?:fetch|get|read|query)[A-Z]|json$)/u.test(
    ts.isPropertyAccessExpression(node.expression)
      ? node.expression.name.text
      : node.expression.getText(),
  )

/**
 * The plugin spans the effect; the typed rule spans a call in it that reads
 * through a helper. One fault only where nothing else in the effect makes
 * the plugin report: no read written in place and no other call it reads by
 * its name.
 */
const isEffectReadThroughHelper = (
  effect: Span,
  call: Span,
  source: ts.SourceFile,
): boolean =>
  effect.start <= call.start &&
  call.end <= effect.end &&
  nodesAt(source, effect, source).some(
    (node) =>
      ts.isCallExpression(node) &&
      !descendantsOf(node, source).some(
        (inner) =>
          !spans(inner, call, source) &&
          (isDirectRead(inner) || isNamedRead(inner)),
      ),
  )

/**
 * One fault that a Biome plugin and another rule both report: where both
 * stand on it, the plugin's finding gives way to the rule's, which says more
 * exactly what to write. `isSameFault` gets the plugin's span, the rule's, and
 * the file's syntax tree; a pair the syntax cannot tie keeps both findings.
 */
type Pair = {
  readonly plugin: string
  readonly rule: string
  /** The rule's messages that name the fault; all of them when absent. */
  readonly message?: RegExp
  readonly isSameFault: (
    plugin: Span,
    rule: Span,
    source: ts.SourceFile,
  ) => boolean
}

const PAIRS: ReadonlyArray<Pair> = [
  {
    // A key typed in place, where TanStack's rule can follow the client.
    plugin: 'plugin/no-literal-query-keys',
    rule: '@tanstack/query/prefer-query-options',
    message: TYPED_QUERY_KEY,
    isSameFault: isSameKey,
  },
  {
    // A bare Error or a string entering a Result's error channel; the typed rule names its type.
    plugin: 'plugin/no-bare-error-value',
    rule: 'agent/tagged-error-channel',
    isSameFault: isSameErrorValue,
  },
  {
    plugin: 'plugin/tagged-errors',
    rule: 'agent/tagged-error-channel',
    isSameFault: isArgumentOfCall,
  },
  {
    // The same call where the typed rule is silent: the finding on the bare Error itself stays.
    plugin: 'plugin/tagged-errors',
    rule: 'plugin/no-bare-error-value',
    isSameFault: isArgumentOfCall,
  },
  {
    // Query errors joined with ||; the typed rule spans the whole chain, copied names included.
    plugin: 'plugin/no-or-grouped-query-states',
    rule: 'agent/independent-query-errors',
    isSameFault: isPartOfChain,
  },
  {
    // A read through a helper whose result goes into state; the typed rule names the helper and the read.
    plugin: 'plugin/no-effect-data-fetching',
    rule: 'agent/no-effect-helper-io',
    message:
      /^This call (?:fetches data|sends a network request) from an effect/u,
    isSameFault: isEffectReadThroughHelper,
  },
]

const isPairedRule = (pair: Pair, finding: Diagnostic): boolean =>
  finding.rule === pair.rule && (pair.message?.test(finding.message) ?? true)

/**
 * `findings`, less each plugin finding whose fault the other rule of the same
 * pair reports at the same place among `twins`.
 */
const withoutTwinned = <Found extends Diagnostic>(
  findings: ReadonlyArray<Found>,
  twins: ReadonlyArray<Diagnostic>,
  texts: ReadonlyMap<string, string>,
): ReadonlyArray<Found> => {
  const paired = twins.filter((finding) =>
    PAIRS.some((pair) => isPairedRule(pair, finding)),
  )
  const sources: ReadonlyMap<string, ts.SourceFile> = new Map(
    [...new Set(paired.map((finding) => finding.path))].flatMap((path) => {
      const text = texts.get(path)
      return text === undefined
        ? []
        : [
            [
              path,
              ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true),
            ] as const,
          ]
    }),
  )
  return findings.filter((finding) => {
    const text = texts.get(finding.path)
    const source = sources.get(finding.path)
    const pairs = PAIRS.filter((pair) => pair.plugin === finding.rule)
    if (pairs.length === 0 || text === undefined || source === undefined) {
      return true
    }
    const reported = spanOf(finding, text)
    const pluginSpan =
      reported === undefined ? undefined : withoutSeparator(reported, text)
    return !paired.some((other) => {
      const reportedByRule = spanOf(other, text)
      const ruleSpan =
        reportedByRule === undefined || other.tool !== 'biome'
          ? reportedByRule
          : withoutSeparator(reportedByRule, text)
      return (
        other.path === finding.path &&
        pluginSpan !== undefined &&
        ruleSpan !== undefined &&
        pairs.some(
          (pair) =>
            isPairedRule(pair, other) &&
            pair.isSameFault(pluginSpan, ruleSpan, source),
        )
      )
    })
  })
}

/**
 * The report's findings, with one finding for each fault that a plugin and
 * another rule both report at the same place: the plugin's gives way. It is
 * dropped only where the rule's finding stands in the same list, or, for one
 * already there, among the change's own: a rule's finding that starts on a
 * line the change left alone is not reported, so the plugin's then stays.
 * A finding without a span or text stays.
 */
export const withoutDoubleReports = <Found extends Diagnostic>(input: {
  readonly counted: ReadonlyArray<Found>
  readonly preExisting: ReadonlyArray<Found>
  readonly texts: ReadonlyMap<string, string>
}): {
  readonly counted: ReadonlyArray<Found>
  readonly preExisting: ReadonlyArray<Found>
} => ({
  counted: withoutTwinned(input.counted, input.counted, input.texts),
  preExisting: withoutTwinned(
    input.preExisting,
    [...input.counted, ...input.preExisting],
    input.texts,
  ),
})
