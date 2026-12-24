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
  /**
   * The short name the wiki's automated pages give the rule: the heading of an
   * entry, or a name listed under "Checked on changed lines". Rules that hold
   * one listed line share its name. A new rule carries the name proposed for
   * the wiki. A setting that holds several listed lines carries each name.
   */
  readonly wikiRule: string | ReadonlyArray<string>
}

const rule = (
  id: string,
  sources: Partial<Pick<RuleEntry, 'wiki' | 'styleguide'>> &
    Pick<RuleEntry, 'wikiRule'>,
): RuleEntry => ({
  id,
  wiki: sources.wiki ?? [],
  styleguide: sources.styleguide ?? [],
  wikiRule: sources.wikiRule,
})

export const RULES: ReadonlyArray<RuleEntry> = [
  // Biome: stock rules, errors in source code and warnings in test kinds,
  // except noFocusedTests, which fails there too.
  rule('lint/suspicious/noExplicitAny', {
    wiki: ['typescript/automated-rules.md › no-any'],
    wikiRule: 'no-any',
  }),
  rule('lint/style/noNonNullAssertion', {
    wiki: ['typescript/automated-rules.md › no-non-null-assertion'],
    wikiRule: 'no-non-null-assertion',
  }),
  rule('lint/style/useConst', {
    wiki: ['typescript/README.md › Immutability constructs'],
    wikiRule: 'const-over-let',
  }),
  rule('lint/style/noNestedTernary', {
    wiki: ['typescript/README.md › Explicit data flow and branching'],
    wikiRule: 'no-nested-ternary',
  }),
  rule('lint/style/noNegationElse', {
    wiki: ['typescript/automated-rules.md › no-negated-else'],
    wikiRule: 'no-negated-else',
  }),
  rule('lint/style/noUselessElse', {
    wiki: ['typescript/automated-rules.md › no-else-after-return'],
    wikiRule: 'no-else-after-return',
  }),
  rule('lint/style/noUnusedTemplateLiteral', {
    wiki: ['typescript/automated-rules.md › no-plain-template-literals'],
    wikiRule: 'no-plain-template-literals',
  }),
  rule('lint/style/useFilenamingConvention', {
    wiki: ['typescript/automated-rules.md › file-name-case'],
    wikiRule: 'file-name-case',
  }),
  rule('lint/style/noRestrictedImports', {
    wiki: [
      'typescript/libraries/styling.md › Utility-first markup',
      'typescript/libraries/web3.md › Every write goes through the transaction manager',
      'typescript/libraries/styling.md › One class-merge helper, used consistently',
    ],
    wikiRule: [
      'no-raw-query-options',
      'no-css-modules-or-css-in-js',
      'writes-through-transaction-manager',
      'batch-support-from-transaction-manager',
      'one-class-helper',
    ],
  }),
  rule('lint/complexity/noForEach', {
    wiki: ['typescript/automated-rules.md › for-of-over-foreach'],
    wikiRule: 'for-of-over-foreach',
  }),
  rule('lint/complexity/noUselessFragments', {
    wiki: [
      'typescript/libraries/react-automated-rules.md › no-useless-fragments',
    ],
    wikiRule: 'no-useless-fragments',
  }),
  rule('lint/complexity/noExcessiveCognitiveComplexity', {
    wiki: ['automated-rules.md › complexity-limit'],
    wikiRule: 'complexity-limit',
  }),
  rule('lint/style/noExcessiveLinesPerFile', {
    wiki: [
      'typescript/README.md › Notice when a module outgrows its structure',
    ],
    wikiRule: 'file-length-limit',
  }),
  rule('lint/correctness/noUnusedImports', {
    wiki: ['typescript/automated-rules.md › no-unused-imports'],
    wikiRule: 'no-unused-imports',
  }),
  rule('lint/correctness/noUnusedVariables', {
    wiki: ['typescript/automated-rules.md › no-unused-variables'],
    wikiRule: 'no-unused-variables',
  }),
  rule('lint/correctness/noUnusedFunctionParameters', {
    wiki: ['typescript/automated-rules.md › no-unused-parameters'],
    wikiRule: 'no-unused-parameters',
  }),
  rule('lint/suspicious/noConfusingVoidType', {
    wiki: ['typescript/automated-rules.md › void-only-as-return-type'],
    wikiRule: 'void-only-as-return-type',
  }),
  rule('lint/suspicious/noDocumentCookie', {
    wiki: ['typescript/automated-rules.md › no-direct-cookie-writes'],
    wikiRule: 'no-direct-cookie-writes',
  }),
  rule('lint/complexity/useOptionalChain', {
    wiki: ['typescript/automated-rules.md › optional-chaining'],
    wikiRule: 'optional-chaining',
  }),
  rule('lint/correctness/noNestedComponentDefinitions', {
    wiki: [
      'typescript/libraries/react-automated-rules.md › no-nested-components',
    ],
    wikiRule: 'no-nested-components',
  }),
  rule('lint/a11y/noStaticElementInteractions', {
    wiki: [
      'typescript/libraries/react-automated-rules.md › no-handlers-on-plain-elements',
    ],
    wikiRule: 'no-handlers-on-plain-elements',
  }),
  rule('lint/a11y/useKeyWithClickEvents', {
    wiki: [
      'typescript/libraries/react-automated-rules.md › keyboard-with-click',
    ],
    wikiRule: 'keyboard-with-click',
  }),
  rule('lint/a11y/noLabelWithoutControl', {
    wiki: [
      'typescript/libraries/react-automated-rules.md › label-with-control',
    ],
    wikiRule: 'label-with-control',
  }),
  rule('lint/a11y/useButtonType', {
    wiki: ['typescript/libraries/react-automated-rules.md › button-type'],
    wikiRule: 'button-type',
  }),
  rule('agent/button-type', {
    wiki: ['typescript/libraries/react-automated-rules.md › button-type'],
    wikiRule: 'button-type',
  }),
  rule('lint/nursery/useSortedClasses', {
    wiki: ['typescript/libraries/tailwind-automated-rules.md › sorted-classes'],
    wikiRule: 'sorted-classes',
  }),
  rule('lint/nursery/useReactFunctionComponentDefinition', {
    wiki: [
      'typescript/libraries/react.md › Define components as arrow functions (Default)',
    ],
    wikiRule: 'arrow-function-components',
  }),
  rule('lint/nursery/noJsRestrictedProperties', {
    wiki: [
      'typescript/libraries/neverthrow-automated-rules.md › bare-from-promise',
    ],
    wikiRule: 'bare-from-promise',
  }),
  rule('lint/nursery/noRestrictedDependencies', {
    wiki: ['typescript/automated-rules.md › no-replaceable-dependencies'],
    wikiRule: 'no-replaceable-dependencies',
  }),
  rule('lint/suspicious/noFocusedTests', {
    wiki: ['typescript/libraries/testing.md › Agent-enforced'],
    wikiRule: 'no-skipped-tests',
  }),
  // Biome: GritQL plugins, with the ESLint rules that hold the same
  // errors-as-values entries beside them.
  rule('plugin/no-empty-catch', {
    wiki: ['core.md › Errors as values'],
    wikiRule: 'no-silent-catch',
  }),
  rule('plugin/no-yield-await', {
    wiki: [
      'typescript/libraries/neverthrow.md › Compose with ResultFn generators and yield*',
    ],
    wikiRule: ['no-yield-await', 'yield-errors-in-result-fn'],
  }),
  rule('plugin/alias-xstate-from-promise', {
    wiki: [
      'typescript/libraries/xstate-automated-rules.md › xstate-from-promise-alias',
    ],
    wikiRule: 'xstate-from-promise-alias',
  }),
  rule('plugin/no-throw-result-error', {
    wiki: [
      'typescript/libraries/neverthrow.md › Compose with ResultFn generators and yield*',
    ],
    wikiRule: 'no-throw-result-error',
  }),
  rule('plugin/no-try-in-resultfn', {
    wiki: ['core.md › Errors as values'],
    wikiRule: 'no-try-in-result-fn',
  }),
  rule('plugin/no-bare-error-value', {
    wiki: [
      'typescript/libraries/neverthrow.md › Specific error classes built from TaggedError',
    ],
    wikiRule: 'tagged-errors',
  }),
  rule('agent/ensjs-error-cause', {
    wiki: [
      'typescript/libraries/web3.md › Import ENSjs parameter and error types; keep one error channel',
    ],
    wikiRule: 'ensjs-error-cause',
  }),
  rule('plugin/no-json-parse-in-try', {
    wiki: [
      'typescript/libraries/neverthrow.md › Lift throwing code in with fromSync, fromThrowable, fromPromise',
    ],
    wikiRule: 'lift-json-parse',
  }),
  rule('plugin/from-sync-for-one-shot-lift', {
    wiki: [
      'typescript/libraries/neverthrow.md › Lift throwing code in with fromSync, fromThrowable, fromPromise',
    ],
    wikiRule: 'from-sync-for-one-shot-lifts',
  }),
  rule('agent/no-silent-fallback', {
    wiki: ['core.md › Errors as values'],
    wikiRule: 'no-silent-catch',
  }),
  rule('agent/no-throw', {
    wiki: [
      'core.md › Errors as values',
      'typescript/README.md › Errors as values: neverthrow',
      'typescript/libraries/neverthrow.md › Result for sync, ResultAsync for async',
    ],
    wikiRule: 'no-throw',
  }),
  rule('agent/no-escaping-rejection', {
    wiki: [
      'core.md › Errors as values',
      'typescript/libraries/neverthrow.md › Result for sync, ResultAsync for async',
      'typescript/libraries/neverthrow.md › The generator runner does not catch',
      'typescript/libraries/drizzle.md › Lift every DB call into a neverthrow `ResultAsync` with `intoDbResult`',
      'typescript/libraries/neverthrow.md › Lift throwing code in with fromSync, fromThrowable, fromPromise',
    ],
    wikiRule: 'no-escaping-rejection',
  }),
  rule('plugin/no-try-catch-into-result', {
    wiki: [
      'core.md › Errors as values',
      'typescript/libraries/neverthrow.md › Lift throwing code in with fromSync, fromThrowable, fromPromise',
    ],
    wikiRule: 'no-try-catch-into-result',
  }),
  rule('plugin/tagged-errors', {
    wiki: [
      'typescript/libraries/neverthrow.md › Specific error classes built from TaggedError',
    ],
    wikiRule: 'tagged-errors',
  }),
  rule('plugin/error-class-from-tagged-error', {
    wiki: [
      'typescript/libraries/neverthrow.md › Specific error classes built from TaggedError',
    ],
    wikiRule: 'tagged-errors',
  }),
  rule('plugin/no-effect-data-fetching', {
    wiki: [
      'typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state',
    ],
    wikiRule: 'no-fetch-in-effect',
  }),
  rule('plugin/effect-in-named-hook', {
    wiki: [
      'typescript/libraries/react.md › Extract non-trivial effects into named hooks (Default)',
    ],
    wikiRule: 'effects-in-named-hooks',
  }),
  rule('plugin/no-effect-transactions', {
    wiki: [
      'typescript/libraries/xstate.md › Never chain transactions with useEffect',
      'typescript/libraries/web3.md › Every write goes through the transaction manager',
      'typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state',
    ],
    wikiRule: 'no-transaction-in-effect',
  }),
  rule('plugin/no-chained-writes', {
    wiki: [
      'typescript/libraries/web3.md › Every write goes through the transaction manager',
    ],
    wikiRule: 'no-chained-writes',
  }),
  rule('plugin/machine-file-name', {
    wiki: [
      'typescript/libraries/xstate-automated-rules.md › Checked on changed lines',
    ],
    wikiRule: 'machine-file-name',
  }),
  rule('plugin/no-copied-mutation-state', {
    wiki: [
      'typescript/libraries/xstate.md › Single transactions do not need a machine',
    ],
    wikiRule: 'no-copied-mutation-state',
  }),
  rule('plugin/no-or-grouped-query-states', {
    wiki: [
      "typescript/libraries/tanstack-query.md › Handle each query's loading and error states independently",
    ],
    wikiRule: 'independent-query-errors',
  }),
  rule('plugin/no-literal-query-keys', {
    wiki: [
      'typescript/libraries/tanstack-query.md › Build query keys with the object-param key factory',
    ],
    wikiRule: 'no-literal-query-keys',
  }),
  rule('plugin/no-try-in-query-fn', {
    wiki: ['core.md › Errors as values'],
    wikiRule: 'no-try-in-result-fn',
  }),
  rule('plugin/no-manual-loading-flag', {
    wiki: [
      'typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state',
    ],
    wikiRule: 'no-manual-loading-flag',
  }),
  rule('plugin/no-raw-request-reads', {
    wiki: [
      'typescript/libraries/valibot.md › Validate inbound HTTP bodies with vValidator at the boundary',
    ],
    wikiRule: 'validated-request-reads',
  }),
  rule('plugin/validator-after-middleware', {
    wiki: [
      'typescript/libraries/valibot.md › Validate inbound HTTP bodies with vValidator at the boundary',
    ],
    wikiRule: 'validator-after-middleware',
  }),
  rule('plugin/no-throwing-parse', {
    wiki: [
      'typescript/libraries/valibot.md › Lift parse failures into a Result, never let them throw at non-HTTP boundaries',
    ],
    wikiRule: 'no-throwing-parse',
  }),
  rule('plugin/picklist-over-literal-union', {
    wiki: [
      'typescript/libraries/valibot.md › Model closed string enums with v.picklist and derive the union from it',
    ],
    wikiRule: 'picklist-over-literal-union',
  }),
  rule('plugin/address-type', {
    wiki: [
      'typescript/libraries/web3.md › Use the Address type and validate at the boundary with isAddress',
    ],
    wikiRule: 'address-type',
  }),
  rule('plugin/chain-quantity-not-number', {
    wiki: [
      'typescript/libraries/web3.md › Use BigInt for every blockchain numeric value',
    ],
    wikiRule: 'chain-quantity-not-number',
  }),
  rule('plugin/no-client-in-function', {
    wiki: [
      'typescript/libraries/web3.md › Instantiate clients once; access them through a safe accessor',
    ],
    wikiRule: 'clients-at-module-scope',
  }),
  rule('plugin/no-client-method-writes', {
    wiki: [
      'typescript/libraries/web3.md › Every write goes through the transaction manager',
    ],
    wikiRule: 'writes-through-transaction-manager',
  }),
  rule('plugin/no-ensjs-wallet-sends', {
    wiki: [
      'typescript/libraries/web3.md › Every write goes through the transaction manager',
    ],
    wikiRule: 'writes-through-transaction-manager',
  }),
  rule('plugin/no-raw-wallet-sends', {
    wiki: [
      'typescript/libraries/web3.md › Every write goes through the transaction manager',
    ],
    wikiRule: 'writes-through-transaction-manager',
  }),
  rule('plugin/safe-client-accessor', {
    wiki: [
      'typescript/libraries/web3.md › Instantiate clients once; access them through a safe accessor',
    ],
    wikiRule: 'safe-client-accessor',
  }),
  rule('agent/safe-client-accessor-inferred', {
    wiki: [
      'typescript/libraries/web3.md › Instantiate clients once; access them through a safe accessor',
    ],
    wikiRule: 'safe-client-accessor',
  }),
  rule('plugin/jsonb-needs-type', {
    wiki: [
      'typescript/libraries/valibot.md › Carry a schema-derived union onto Drizzle columns with .$type',
    ],
    wikiRule: 'typed-columns',
  }),
  rule('plugin/tables-with-relations', {
    wiki: [
      'typescript/libraries/drizzle.md › Express identity and relations on the table, not in queries',
    ],
    wikiRule: 'relations-beside-tables',
  }),
  rule('plugin/no-getdatabase-in-routes', {
    wiki: ['core.md › Explicit over implicit'],
    wikiRule: 'injected-database',
  }),
  rule('plugin/no-db-singleton', {
    wiki: ['core.md › Explicit over implicit'],
    wikiRule: 'no-database-singleton',
  }),
  rule('plugin/no-vite-secret-env', {
    wiki: [
      'typescript/libraries/tanstack-start.md › Choose a server function for RPC, a server route for a fixed HTTP URL',
    ],
    wikiRule: 'no-secret-in-client-env',
  }),
  rule('plugin/readonly-members', {
    wiki: ['typescript/README.md › Immutability constructs'],
    wikiRule: 'readonly-members',
  }),
  rule('plugin/props-types', {
    wiki: ['typescript/README.md › Naming conventions'],
    wikiRule: 'named-props-types',
  }),
  rule('plugin/constants-upper-snake', {
    wiki: ['typescript/README.md › Naming conventions'],
    wikiRule: 'constants-upper-snake',
  }),
  rule('plugin/generic-parameter-names', {
    wiki: ['typescript/README.md › Naming conventions'],
    wikiRule: 'generic-parameter-names',
  }),
  rule('plugin/no-bare-outline-none', {
    wiki: [
      'typescript/libraries/react.md › Build accessible, semantic, keyboard-operable UI (Default)',
    ],
    wikiRule: 'no-bare-outline-none',
  }),
  rule('plugin/composite-widget-keys', {
    wiki: [
      'typescript/libraries/react.md › Build accessible, semantic, keyboard-operable UI (Default)',
    ],
    wikiRule: 'keyboard-operable-widgets',
  }),
  rule('plugin/no-stylesheet-outline-none', {
    wiki: [
      'typescript/libraries/react.md › Build accessible, semantic, keyboard-operable UI (Default)',
    ],
    wikiRule: 'no-bare-outline-none',
  }),
  rule('plugin/stylesheet-utility-rules', {
    wiki: ['typescript/libraries/styling.md › Utility-first markup'],
    wikiRule: 'utilities-over-stylesheet-classes',
  }),
  rule('plugin/no-emoji', {
    wiki: ['typescript/README.md › No emojis in code, comments or logs'],
    wikiRule: 'no-emoji-in-logs-and-comments',
  }),
  rule('plugin/no-skipped-tests', {
    wiki: ['typescript/libraries/testing.md › Agent-enforced'],
    wikiRule: 'no-skipped-tests',
  }),
  rule('plugin/as-const-literals', {
    wiki: ['typescript/README.md › Immutability constructs'],
    wikiRule: 'as-const-literals',
  }),
  rule('plugin/match-long-branches', {
    wiki: ['typescript/README.md › Explicit data flow and branching'],
    wikiRule: 'match-long-branches',
  }),
  rule('plugin/no-literal-style-prop', {
    wiki: ['typescript/libraries/styling.md › Utility-first markup'],
    wikiRule: 'no-literal-style-prop',
  }),
  rule('plugin/cn-for-class-lists', {
    wiki: [
      'typescript/libraries/styling.md › One class-merge helper, used consistently',
    ],
    wikiRule: 'cn-for-class-lists',
  }),
  rule('plugin/no-effect-on-mutation-state', {
    wiki: [
      "typescript/libraries/tanstack-query.md › Handle a mutation's result in the mutation, not a `useEffect`",
      'typescript/libraries/react.md › Extract non-trivial effects into named hooks (Default)',
    ],
    wikiRule: 'no-effect-on-mutation-state',
  }),
  rule('plugin/long-and-then-chain', {
    wiki: [
      'typescript/libraries/neverthrow.md › Compose with ResultFn generators and yield*',
    ],
    wikiRule: 'long-and-then-chain',
  }),
  rule('plugin/icon-button-name', {
    wiki: [
      'typescript/libraries/react.md › Build accessible, semantic, keyboard-operable UI (Default)',
    ],
    wikiRule: 'icon-button-name',
  }),
  rule('plugin/no-hand-written-page-links', {
    wiki: [
      'typescript/libraries/react.md › Type-safe routing with TanStack Router (Default)',
    ],
    wikiRule: 'no-hand-written-page-links',
  }),
  // ESLint: rules that need type information, scope analysis or comments.
  rule('agent/no-unchecked-cast', {
    wiki: [
      'core.md › Type-safety first',
      'typescript/README.md › Type-safety: strict and no holes',
    ],
    wikiRule: 'no-unchecked-cast',
  }),
  rule('agent/no-shared-mutation', {
    wiki: [
      'core.md › Minimal mutation',
      'typescript/README.md › Immutability constructs',
    ],
    wikiRule: 'no-shared-mutation',
  }),
  rule('agent/no-reassigned-let', {
    wiki: [
      'core.md › Composition over ad-hoc control flow',
      'typescript/README.md › Immutability constructs',
    ],
    wikiRule: 'no-reassigned-let',
  }),
  rule('agent/hoist-pure-helpers', {
    wiki: [
      'typescript/libraries/react.md › Hoist static values and pure functions out of the body (Default)',
    ],
    wikiRule: 'hoist-pure-helpers',
  }),
  rule('agent/max-component-props', {
    wiki: [
      'typescript/libraries/react.md › Split components by complexity, not by line count (Guideline)',
    ],
    wikiRule: 'max-component-props',
  }),
  rule('agent/one-exported-component', {
    wiki: [
      'typescript/libraries/react.md › Split components by complexity, not by line count (Guideline)',
    ],
    wikiRule: 'one-exported-component',
  }),
  rule('agent/no-callback-for-html', {
    wiki: [
      'typescript/libraries/react.md › Measure before optimising (Guideline)',
    ],
    wikiRule: 'no-callback-for-html',
  }),
  rule('agent/no-effect-helper-io', {
    wiki: [
      'typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state',
      'typescript/libraries/xstate.md › Never chain transactions with useEffect',
      'typescript/libraries/web3.md › Every write goes through the transaction manager',
    ],
    wikiRule: ['no-fetch-in-effect', 'no-transaction-in-effect'],
  }),
  rule('agent/no-chained-mutation-writes', {
    wiki: [
      'typescript/libraries/web3.md › Every write goes through the transaction manager',
    ],
    wikiRule: 'no-chained-writes',
  }),
  rule('agent/no-effect-on-mutation-result', {
    wiki: [
      "typescript/libraries/tanstack-query.md › Handle a mutation's result in the mutation, not a `useEffect`",
      'typescript/libraries/react.md › Extract non-trivial effects into named hooks (Default)',
    ],
    wikiRule: 'no-effect-on-mutation-state',
  }),
  rule('agent/no-read-in-render', {
    wiki: [
      'typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state',
      'typescript/libraries/web3.md › Read on-chain state through wagmi hooks in components, not raw client calls',
    ],
    wikiRule: 'no-read-in-render',
  }),
  rule('agent/no-foreign-testid', {
    wiki: [
      "typescript/libraries/testing.md › Test from the user's perspective",
    ],
    wikiRule: 'no-test-id-or-selector-queries',
  }),
  rule('testing-library/prefer-user-event', {
    wiki: [
      "typescript/libraries/testing.md › Test from the user's perspective",
    ],
    wikiRule: 'user-event-over-fire-event',
  }),
  rule('testing-library/prefer-find-by', {
    wiki: [
      "typescript/libraries/testing.md › Test from the user's perspective",
    ],
    wikiRule: 'find-by-for-async-elements',
  }),
  rule('agent/find-by-in-wait-for', {
    wiki: [
      "typescript/libraries/testing.md › Test from the user's perspective",
    ],
    wikiRule: 'find-by-for-async-elements',
  }),
  rule('agent/test-file-name', {
    wiki: ['typescript/automated-rules.md › Checked on changed lines: Testing'],
    wikiRule: 'test-file-name',
  }),
  rule('@typescript-eslint/naming-convention', {
    wiki: ['typescript/README.md › Naming conventions'],
    wikiRule: ['name-case', 'boolean-names'],
  }),
  rule('@typescript-eslint/ban-ts-comment', {
    wiki: [
      'typescript/automated-rules.md › suppression-with-reason',
      'typescript/README.md › Type-safety: strict and no holes',
    ],
    wikiRule: 'specific-suppression-reason',
  }),
  rule('@typescript-eslint/no-deprecated', {
    wiki: [
      'typescript/libraries/web3.md › Read on-chain state through wagmi hooks in components, not raw client calls',
    ],
    wikiRule: 'no-deprecated-apis',
  }),
  rule('agent/no-vague-names', {
    wiki: [
      'typescript/README.md › Naming conventions',
      'core.md › Descriptive, intention-revealing naming',
    ],
    wikiRule: ['no-vague-names', 'no-single-letter-names'],
  }),
  rule('@eslint-react/no-leaked-conditional-rendering', {
    wiki: ['core.md › Explicit over implicit'],
    wikiRule: 'no-leaked-conditional-rendering',
  }),
  rule('agent/no-leaked-branded-number', {
    wiki: ['core.md › Explicit over implicit'],
    wikiRule: 'no-leaked-conditional-rendering',
  }),
  rule('agent/match-state-variants', {
    wiki: ['typescript/README.md › Explicit data flow and branching'],
    wikiRule: 'match-long-branches',
  }),
  rule('@tanstack/query/prefer-query-options', {
    wiki: [
      'typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state',
    ],
    wikiRule: 'query-options-factories',
  }),
  rule('agent/result-query-fn-wrapper', {
    wiki: [
      'typescript/libraries/tanstack-query.md › Wrap fallible query functions so the Result is unwrapped at the boundary',
    ],
    wikiRule: 'result-query-fn-wrapper',
  }),
  rule('agent/no-wrapper-query-hook', {
    wiki: [
      'typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state',
    ],
    wikiRule: 'no-query-hook-wrappers',
  }),
  rule('agent/client-query-options', {
    wiki: [
      'typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state',
    ],
    wikiRule: 'query-options-factories',
  }),
  rule('agent/independent-query-errors', {
    wiki: [
      "typescript/libraries/tanstack-query.md › Handle each query's loading and error states independently",
    ],
    wikiRule: 'independent-query-errors',
  }),
  rule('agent/route-error-recovery', {
    wiki: [
      'typescript/libraries/react.md › Use route-level error boundaries; they complement Result, not replace it (Default)',
    ],
    wikiRule: 'route-errors-offer-recovery',
  }),
  rule('agent/must-use-result', {
    wiki: [
      'core.md › Errors as values',
      'typescript/README.md › Errors as values: neverthrow',
    ],
    wikiRule: 'must-use-result',
  }),
  rule('agent/exported-plain-return-type', {
    wiki: ['typescript/README.md › Type-safety: strict and no holes'],
    wikiRule: 'exported-plain-return-type',
  }),
  rule('agent/tagged-error-channel', {
    wiki: [
      'typescript/libraries/neverthrow.md › Specific error classes built from TaggedError',
    ],
    wikiRule: 'tagged-errors',
  }),
  rule('agent/no-number-on-bigint', {
    wiki: [
      'typescript/libraries/web3.md › Use BigInt for every blockchain numeric value',
    ],
    wikiRule: 'no-number-on-bigint',
  }),
  rule('agent/query-key-params-object', {
    wiki: [
      'typescript/libraries/tanstack-query.md › Build query keys with the object-param key factory',
    ],
    wikiRule: 'query-key-params-object',
  }),
  rule('agent/icon-size-classes', {
    wiki: [
      'typescript/libraries/styling.md › Icon sizing through size utilities',
    ],
    wikiRule: 'icon-size-classes',
  }),
  rule('agent/no-arbitrary-tailwind', {
    wiki: [
      'typescript/libraries/styling.md › Design tokens over arbitrary values',
    ],
    wikiRule: 'design-tokens-over-arbitrary-values',
  }),
  rule('agent/shared-schema-types', {
    wiki: [
      'typescript/libraries/valibot.md › Carry a schema-derived union onto Drizzle columns with .$type',
    ],
    wikiRule: 'shared-schema-column-types',
  }),
  rule('agent/tables-through-registry', {
    wiki: [
      'typescript/libraries/drizzle.md › Reference tables through the typed `TABLE` registry or the `schema` namespace',
    ],
    wikiRule: 'tables-through-registry',
  }),
  // Text checks: comments, which no linter reads.
  rule('text/no-a11y-suppression', {
    wiki: [
      'typescript/libraries/react.md › Build accessible, semantic, keyboard-operable UI (Default)',
    ],
    wikiRule: 'no-a11y-suppression',
  }),
  rule('text/eslint-disable-reason', {
    wiki: ['typescript/automated-rules.md › suppression-with-reason'],
    wikiRule: 'suppression-with-reason',
  }),
  rule('text/specific-suppression-reason', {
    wiki: [
      'typescript/automated-rules.md › suppression-with-reason',
      'typescript/README.md › Type-safety: strict and no holes',
      'core.md › Severity tiers',
    ],
    wikiRule: 'specific-suppression-reason',
  }),
  rule('text/no-emoji-in-comments', {
    wiki: ['typescript/README.md › No emojis in code, comments or logs'],
    wikiRule: 'no-emoji-in-logs-and-comments',
  }),
  // Compiler.
  rule('tsc/noUncheckedIndexedAccess', {
    wiki: ['typescript/README.md › Type-safety: strict and no holes'],
    wikiRule: 'no-unchecked-index-access',
  }),
  rule('tsc/strict', {
    wiki: ['typescript/README.md › Type-safety: strict and no holes'],
    wikiRule: 'strict-compiler-mode',
  }),
  rule('tsc/noImplicitAny', {
    wiki: ['typescript/README.md › Type-safety: strict and no holes'],
    wikiRule: 'strict-compiler-mode',
  }),
  rule('tsc/strictNullChecks', {
    wiki: ['typescript/README.md › Type-safety: strict and no holes'],
    wikiRule: 'strict-compiler-mode',
  }),
  rule('tsc/strictFunctionTypes', {
    wiki: ['typescript/README.md › Type-safety: strict and no holes'],
    wikiRule: 'strict-compiler-mode',
  }),
  rule('tsc/strictBindCallApply', {
    wiki: ['typescript/README.md › Type-safety: strict and no holes'],
    wikiRule: 'strict-compiler-mode',
  }),
  rule('tsc/strictPropertyInitialization', {
    wiki: ['typescript/README.md › Type-safety: strict and no holes'],
    wikiRule: 'strict-compiler-mode',
  }),
  rule('tsc/noImplicitThis', {
    wiki: ['typescript/README.md › Type-safety: strict and no holes'],
    wikiRule: 'strict-compiler-mode',
  }),
  rule('tsc/useUnknownInCatchVariables', {
    wiki: ['typescript/README.md › Type-safety: strict and no holes'],
    wikiRule: 'strict-compiler-mode',
  }),
  rule('tsc/alwaysStrict', {
    wiki: ['typescript/README.md › Type-safety: strict and no holes'],
    wikiRule: 'strict-compiler-mode',
  }),
  rule('tsc/strictBuiltinIteratorReturn', {
    wiki: ['typescript/README.md › Type-safety: strict and no holes'],
    wikiRule: 'strict-compiler-mode',
  }),
]
