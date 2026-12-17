/**
 * Every rule agent-lint adds on top of the repo's own gate, and where it is
 * stated. A rule is stated once, in the company wiki; this list only points at
 * the page and heading. The README table is generated from it, and
 * test/registry.test.ts keeps it in step with the Biome config, the ESLint
 * config, the compiler flags and the text checks.
 */
export type RuleEntry = {
  /** The id agent-lint reports, e.g. `lint/style/noNestedTernary`. */
  readonly id: string
  /** Wiki headings that state the rule, as `page › heading` under standards/engineering. */
  readonly wiki: ReadonlyArray<string>
  /** Only where the wiki states no such rule: the STYLEGUIDE.md `section › heading` that does. */
  readonly styleguide: ReadonlyArray<string>
}

const rule = (
  id: string,
  sources: {
    readonly wiki?: ReadonlyArray<string>
    readonly styleguide?: ReadonlyArray<string>
  } = {},
): RuleEntry => ({
  id,
  wiki: sources.wiki ?? [],
  styleguide: sources.styleguide ?? [],
})

export const RULES: ReadonlyArray<RuleEntry> = [
  // Biome: stock rules, errors in source code and warnings in test kinds.
  rule('lint/suspicious/noExplicitAny', {
    wiki: ['typescript/automated-rules.md › no-any'],
  }),
  rule('lint/style/noNonNullAssertion', {
    wiki: ['typescript/automated-rules.md › no-non-null-assertion'],
  }),
  rule('lint/style/useConst', {
    wiki: ['typescript/README.md › Immutability constructs'],
  }),
  rule('lint/style/noNestedTernary', {
    wiki: [
      'typescript/README.md › Explicit data flow and branching',
      'typescript/libraries/react.md › Pattern-match conditional rendering; no leaky `&&` (Default)',
    ],
  }),
  rule('lint/style/noNegationElse', {
    wiki: ['typescript/automated-rules.md › no-negated-else'],
  }),
  rule('lint/style/noUselessElse', {
    wiki: ['typescript/automated-rules.md › no-else-after-return'],
  }),
  rule('lint/style/noUnusedTemplateLiteral', {
    wiki: ['typescript/automated-rules.md › no-plain-template-literals'],
  }),
  rule('lint/style/useFilenamingConvention', {
    styleguide: ['File Structure & Organization › File Naming Conventions'],
  }),
  rule('lint/style/noRestrictedImports', {
    wiki: [
      'typescript/libraries/tanstack-query.md › Wrap fallible query functions so the Result is unwrapped at the boundary',
      'typescript/libraries/styling.md › Utility-first markup',
    ],
  }),
  rule('lint/complexity/noForEach', {
    wiki: ['typescript/automated-rules.md › for-of-over-foreach'],
  }),
  rule('lint/complexity/noUselessFragments', {
    wiki: [
      'typescript/libraries/react-automated-rules.md › no-useless-fragments',
    ],
  }),
  rule('lint/complexity/noExcessiveCognitiveComplexity', {
    wiki: ['automated-rules.md › complexity-limit'],
  }),
  rule('lint/correctness/noUnusedImports', {
    wiki: ['typescript/automated-rules.md › no-unused-imports'],
  }),
  rule('lint/correctness/noUnusedVariables', {
    wiki: ['typescript/automated-rules.md › no-unused-variables'],
  }),
  rule('lint/correctness/noUnusedFunctionParameters', {
    wiki: ['typescript/automated-rules.md › no-unused-parameters'],
  }),
  rule('lint/suspicious/noConfusingVoidType', {
    wiki: ['typescript/automated-rules.md › void-only-as-return-type'],
  }),
  rule('lint/suspicious/noDocumentCookie', {
    wiki: ['typescript/automated-rules.md › no-direct-cookie-writes'],
  }),
  rule('lint/complexity/useOptionalChain', {
    wiki: ['typescript/automated-rules.md › optional-chaining'],
  }),
  rule('lint/correctness/noNestedComponentDefinitions', {
    wiki: [
      'typescript/libraries/react-automated-rules.md › no-nested-components',
    ],
  }),
  rule('lint/a11y/noStaticElementInteractions', {
    wiki: [
      'typescript/libraries/react-automated-rules.md › no-handlers-on-plain-elements',
    ],
  }),
  rule('lint/a11y/useKeyWithClickEvents', {
    wiki: [
      'typescript/libraries/react-automated-rules.md › keyboard-with-click',
    ],
  }),
  rule('lint/a11y/noLabelWithoutControl', {
    wiki: [
      'typescript/libraries/react-automated-rules.md › label-with-control',
    ],
  }),
  rule('lint/a11y/useButtonType', {
    wiki: ['typescript/libraries/react-automated-rules.md › button-type'],
  }),
  rule('agent/button-type', {
    wiki: ['typescript/libraries/react-automated-rules.md › button-type'],
  }),
  rule('lint/nursery/useSortedClasses', {
    wiki: ['typescript/libraries/tailwind-automated-rules.md › sorted-classes'],
  }),
  rule('lint/nursery/useReactFunctionComponentDefinition', {
    wiki: [
      'typescript/libraries/react.md › Define components as arrow functions (Default)',
    ],
  }),
  rule('lint/nursery/noJsRestrictedProperties', {
    styleguide: ['Web3 & Blockchain Patterns › Working with ENS'],
  }),
  rule('lint/nursery/noRestrictedDependencies', {
    wiki: ['typescript/automated-rules.md › no-replaceable-dependencies'],
  }),
  // Biome: GritQL plugins.
  rule('plugin/no-empty-catch', { wiki: ['core.md › Errors as values'] }),
  rule('plugin/no-yield-await', {
    wiki: [
      'typescript/libraries/neverthrow.md › Compose with ResultFn generators and yield*',
    ],
  }),
  rule('plugin/alias-xstate-from-promise', {}),
  rule('plugin/no-throw-result-error', {
    wiki: [
      'typescript/libraries/neverthrow.md › Compose with ResultFn generators and yield*',
    ],
  }),
  rule('plugin/no-try-in-resultfn', {
    wiki: [
      'typescript/libraries/neverthrow.md › Never mix Result with try-catch',
    ],
  }),
  rule('plugin/no-bare-error-value', {
    wiki: [
      'typescript/libraries/neverthrow.md › Specific error classes built from TaggedError',
    ],
  }),
  rule('plugin/no-json-parse-in-try', {
    wiki: [
      'typescript/libraries/neverthrow.md › Lift throwing code in with fromSync, fromThrowable, fromPromise',
    ],
  }),
  rule('agent/no-silent-fallback', { wiki: ['core.md › Errors as values'] }),
  rule('agent/no-throw', {
    wiki: [
      'core.md › Errors as values',
      'typescript/README.md › Errors as values: neverthrow',
      'typescript/libraries/neverthrow.md › Result for sync, ResultAsync for async',
    ],
  }),
  rule('plugin/no-try-catch-into-result', {
    wiki: [
      'core.md › Errors as values',
      'typescript/libraries/neverthrow.md › Never mix Result with try-catch',
    ],
  }),
  rule('plugin/tagged-errors', {
    wiki: [
      'typescript/libraries/neverthrow.md › Specific error classes built from TaggedError',
    ],
  }),
  rule('plugin/no-effect-data-fetching', {
    wiki: [
      'typescript/libraries/react.md › Never use useEffect for data fetching (Must)',
      'typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state',
    ],
  }),
  rule('plugin/effect-in-named-hook', {
    wiki: [
      'typescript/libraries/react.md › Extract non-trivial effects into named hooks (Default)',
    ],
  }),
  rule('plugin/no-effect-transactions', {
    wiki: [
      'typescript/libraries/xstate.md › Never chain transactions with useEffect',
    ],
  }),
  rule('plugin/no-copied-mutation-state', {
    wiki: [
      'typescript/libraries/xstate.md › Single transactions do not need a machine',
    ],
  }),
  rule('plugin/no-or-grouped-query-states', {
    wiki: [
      "typescript/libraries/tanstack-query.md › Handle each query's loading and error states independently",
    ],
  }),
  rule('plugin/no-literal-query-keys', {
    wiki: [
      'typescript/libraries/tanstack-query.md › Build query keys with the object-param key factory',
    ],
  }),
  rule('plugin/no-try-in-query-fn', {
    wiki: [
      'typescript/libraries/tanstack-query.md › Wrap fallible query functions so the Result is unwrapped at the boundary',
    ],
  }),
  rule('plugin/no-raw-request-reads', {
    wiki: [
      'typescript/libraries/valibot.md › Validate inbound HTTP bodies with vValidator at the boundary',
    ],
  }),
  rule('plugin/no-throwing-parse', {
    wiki: [
      'typescript/libraries/valibot.md › Lift parse failures into a Result, never let them throw at non-HTTP boundaries',
    ],
  }),
  rule('plugin/picklist-over-literal-union', {
    wiki: [
      'typescript/libraries/valibot.md › Model closed string enums with v.picklist and derive the union from it',
    ],
  }),
  rule('plugin/address-type', {
    wiki: [
      'typescript/libraries/web3.md › Use the Address type and validate at the boundary with isAddress',
    ],
  }),
  rule('plugin/no-client-in-function', {
    wiki: [
      'typescript/libraries/web3.md › Instantiate clients once; access them through a safe accessor',
    ],
  }),
  rule('plugin/jsonb-needs-type', {
    wiki: [
      'typescript/libraries/drizzle.md › Type enum-like and JSON columns with `.$type<>()` against shared-schema unions',
    ],
  }),
  rule('plugin/tables-with-relations', {
    wiki: [
      'typescript/libraries/drizzle.md › Express identity and relations on the table, not in queries',
    ],
  }),
  rule('plugin/no-getdatabase-in-routes', {
    wiki: [
      'typescript/libraries/drizzle.md › Inject the db through `injectDb`; read it from `c.var.db`, never ambient state',
    ],
  }),
  rule('plugin/no-vite-secret-env', {
    wiki: [
      'typescript/libraries/tanstack-start.md › Choose a server function for RPC, a server route for a fixed HTTP URL',
    ],
  }),
  rule('plugin/readonly-members', {
    wiki: [
      'typescript/README.md › Immutability constructs',
      'typescript/libraries/react.md › Name and co-locate props types (Default)',
    ],
  }),
  rule('plugin/constants-upper-snake', {
    wiki: ['typescript/README.md › Naming conventions'],
  }),
  rule('plugin/no-bare-outline-none', {
    wiki: [
      'typescript/libraries/react.md › Build accessible, semantic, keyboard-operable UI (Default)',
    ],
  }),
  rule('plugin/no-emoji', {
    wiki: ['typescript/README.md › No emojis in code, comments or logs'],
  }),
  rule('plugin/no-arbitrary-tailwind', {
    wiki: [
      'typescript/libraries/styling.md › Design tokens over arbitrary values',
    ],
  }),
  rule('plugin/no-skipped-tests', {
    wiki: ['typescript/libraries/testing.md › Agent-enforced'],
  }),
  // ESLint: rules that need type information or scope analysis.
  rule('agent/no-unchecked-cast', {
    wiki: [
      'core.md › Type-safety first',
      'typescript/README.md › Type-safety: strict and no holes',
    ],
  }),
  rule('agent/no-shared-mutation', {
    wiki: [
      'core.md › Minimal mutation',
      'typescript/README.md › Immutability constructs',
    ],
  }),
  rule('agent/hoist-pure-helpers', {
    wiki: [
      'typescript/libraries/react.md › Hoist static values and pure functions out of the body (Default)',
    ],
  }),
  rule('agent/no-foreign-testid', {
    wiki: [
      "typescript/libraries/testing.md › Test from the user's perspective",
    ],
  }),
  rule('testing-library/prefer-user-event', {
    wiki: [
      "typescript/libraries/testing.md › Test from the user's perspective",
    ],
  }),
  rule('@typescript-eslint/naming-convention', {
    wiki: ['typescript/README.md › Naming conventions'],
  }),
  rule('@eslint-react/no-leaked-conditional-rendering', {
    wiki: [
      'typescript/libraries/react.md › Pattern-match conditional rendering; no leaky `&&` (Default)',
    ],
  }),
  rule('@tanstack/query/prefer-query-options', {
    wiki: [
      'typescript/libraries/tanstack-query.md › Define data as query-options factories, not custom hook wrappers',
    ],
  }),
  rule('agent/must-use-result', {
    wiki: [
      'core.md › Errors as values',
      'typescript/README.md › Errors as values: neverthrow',
      'typescript/libraries/neverthrow.md › Always handle both ok and err',
    ],
  }),
  rule('agent/no-number-on-bigint', {
    wiki: [
      'typescript/libraries/web3.md › Use BigInt for every blockchain numeric value',
    ],
  }),
  rule('agent/icon-size-classes', {
    wiki: [
      'typescript/libraries/styling.md › Icon sizing through size utilities',
    ],
  }),
  rule('testing-library/prefer-find-by', {
    wiki: [
      "typescript/libraries/testing.md › Test from the user's perspective",
    ],
  }),
  // Text checks: comments, which no linter reads.
  rule('text/no-a11y-suppression', {
    wiki: [
      'typescript/libraries/react.md › Build accessible, semantic, keyboard-operable UI (Default)',
    ],
  }),
  rule('text/eslint-disable-reason', {
    wiki: ['typescript/automated-rules.md › suppression-with-reason'],
  }),
  rule('text/no-emoji-in-comments', {
    wiki: ['typescript/README.md › No emojis in code, comments or logs'],
  }),
  // Compiler.
  rule('tsc/noUncheckedIndexedAccess', {
    wiki: ['typescript/README.md › Type-safety: strict and no holes'],
  }),
]
