# agent-lint

A stricter check for the code AI agents write. Git hooks run the Biome and GritQL rules as feedback on whole files. Run `pnpm -w lint:agent:fast` for staged paths (the default) or `pnpm -w lint:agent:fast --changed --since=origin/main` for paths changed by commits. Biome reads the working-tree contents of selected paths, including unstaged edits.

The full command compares against the base and includes ESLint and TypeScript. It looks only at what a change adds: existing code that breaks a rule never blocks it.

## Running it

From any folder of the repo:

```sh
pnpm -w lint:agent
```

`-w` runs the root's script, from the root, wherever it is typed; the check still starts from the folder it was typed in.

It compares the working tree, committed or not, with the point where the branch left `origin/main`. Pass `--base <branch or commit>` to measure from somewhere else, `--repo <path>` to check another checkout, and `--json` for machine-readable output. `--repo` names a checkout you trust, because the compiler stage runs that checkout's own TypeScript. A changed file that is a symbolic link is not linted, and the report names it. A rule fails in source code and only warns in tests, end-to-end tests, their helpers and fixtures, mocks and stories; a rule the registry does not list fails there too: Biome's recommended rules, as in the repo's own gate, and the rules of Biome's test domain, which the agent settings switch on and main's gate does not run. So do the suppression checks (`text/eslint-disable-reason`, `text/specific-suppression-reason`, `@typescript-eslint/ban-ts-comment`), whose wiki entry holds in tests too, the six rules that exist only for tests (`plugin/no-skipped-tests`, `lint/suspicious/noFocusedTests`, `agent/no-foreign-testid`, `testing-library/prefer-user-event`, `testing-library/prefer-find-by`, `agent/find-by-in-wait-for`), and `agent/test-file-name`, which judges the names of test files. It exits 0 when the change adds no problems or only warnings, 1 when it adds an error, and 2 when the tool itself or one of its checkers could not run: a failure of the tool prints one line, and a check that could not finish is named in the report's first line.

A problem counts as the change's own when:

- it is on a line the change added or modified;
- it comes from a whole-file rule, such as file naming, on a file the change added or renamed;
- it is elsewhere in a changed file, but that file now has more problems of that rule than it had at the base (deleting the last use of an import leaves the import unused, on a line the change never touched).
- it is on lines the change left alone, from a rule whose verdict reads only the file's own text (`agent/max-component-props`, `agent/no-arbitrary-tailwind`, `agent/no-wrapper-query-hook`, `agent/one-exported-component`; `OWN_TEXT_RULES` in [src/filter.ts](./src/filter.ts)), and the base version had no such problem at the base line the hunks map it to, with the same flagged text (deleting or rewording the comment that let it pass). Such a finding carries a note saying so. Where the hunk above it does not say what it replaced, or the base version was not linted, it does not count. `agent/no-silent-fallback` is not among them: it reads declarations in other files through the type checker, and the base version is linted with the other files of the change.

`agent/one-exported-component` is told which components each changed file's base version exported, by name ([src/baseExports.ts](./src/baseExports.ts)): a file may keep as many exported components as its base had, at least one, and the rule reports only the rise, at the exported components the base did not export, wherever they stand. An export that was moved, renamed, or kept while another was removed is not reported.

A problem on a changed line does not count when the base version had the same problem there: Biome, ESLint and the text checks also lint the base versions of the changed files, and a problem is left out only when it matches a distinct problem in the base lines its hunk replaced, of the same rule, with the same message and the same flagged text (from the start of its line to the end of its span) once identifiers are masked; the report counts them under its first line and names each by its `file:line` and rule, and `--json` lists them under `preExisting`. Everything less certain counts in full: a new file, a pure insertion, a base version that does not parse, a finding with no span, a problem with no distinct twin, and every compiler finding, since the compiler stage is not run on the base.

A finding of `agent/max-component-props` does not count when the base version of its file already reported the same component, matched by name: a component that had more than ten props before the change may take more props, and the change answers only for taking a component past ten or adding one past ten (`GROWS_PAST_BASE_RULES` in [src/filter.ts](./src/filter.ts)). Such findings on changed lines are listed with the others that were there before. A renamed component counts as new, but its untouched props still match their base lines, so only a prop the change adds to it counts.

A file moved with plain `mv` and left untracked counts as moved, not as new, when git pairs it by content with the path it left, as it does for a committed or staged move: only the lines the change added there are new.

Class order (`lint/nursery/useSortedClasses`) is a finding Biome fixes by itself. The command sorts every class list in a file, so the report offers it only for files that had no class-order finding before the change, where it sorts only what the change wrote: it lists those findings together under the one command, with absolute paths so that it runs from any folder. In a file that already had unsorted classes, the new findings are listed as ordinary ones, to sort by hand. The agent settings mark that fix as safe, so the command needs only `--write`. agent-lint itself changes no file.

## What it runs

1. **Biome** with [biome/agent.jsonc](./biome/agent.jsonc): every rule the repo's own Biome configs enforce, raised to error in source code (warnings in test kinds), plus the rules below and the GritQL plugins in [biome/plugins](./biome/plugins). Biome takes every rule it can express.
2. **ESLint**, only for rules Biome cannot express because they need type information, scope analysis or comments ([src/eslintConfig.ts](./src/eslintConfig.ts), custom rules in [rules](./rules)). It reads types with TypeScript 6.0, because typescript-eslint does not support the repo's TypeScript 7 yet. A file that no `tsconfig.json` covers (its include lists do not name it and no listed file imports it) has no types to read, and the project service rebuilds every program it holds before it gives up on such a file, so ESLint lints it in a second pass without type information: the rules that read types do not run on it, the others do (`untypedEslintConfig` in [src/eslintConfig.ts](./src/eslintConfig.ts)). The report names every changed file it linted that way, each on one line with why it had no types: no tsconfig above it, the nearest tsconfig excludes it (as `packages/transaction-manager` excludes its tests), or the nearest one does not include it (`untyped` in the `--json` output, with each file's reason).
3. **The TypeScript compiler** with stricter settings for every touched package, keeping only the errors those settings add ([src/tsc.ts](./src/tsc.ts)). It compiles with the strict flags first, and a second time with the package's own settings only when the first finds an error on a changed line. A package whose tsconfig already sets the flags is not compiled.

## Rules that skip test kinds

Most rules also run in test kinds and warn there. These do not run in test kinds at all, by their scope in [biome/agent.jsonc](./biome/agent.jsonc) and [src/eslintConfig.ts](./src/eslintConfig.ts):

- Biome settings: `noExcessiveCognitiveComplexity` (as on main), `noJsRestrictedProperties`, `useFilenamingConvention`.
- Plugins that leave out tests and specs: `no-empty-catch`, `no-throw-result-error`, `no-throwing-parse`, `no-or-grouped-query-states`, `no-literal-query-keys`, `no-client-in-function`, `no-client-method-writes`, `no-ensjs-wallet-sends`, `no-raw-wallet-sends`, `safe-client-accessor`, `effect-in-named-hook`, `no-try-catch-into-result`, `tagged-errors`, `error-class-from-tagged-error`, `jsonb-needs-type`, `no-raw-request-reads`, `no-getdatabase-in-routes`, `no-db-singleton`, `constants-upper-snake`, `no-emoji`, `address-type`, `no-bare-outline-none`, `props-types`, `composite-widget-keys`, `validator-after-middleware`, `generic-parameter-names`, `no-manual-loading-flag`, `chain-quantity-not-number`, `as-const-literals`, `match-long-branches`, `no-literal-style-prop`, `cn-for-class-lists`, `no-effect-on-mutation-state`, `long-and-then-chain`, `icon-button-name`, `no-chained-writes`, `from-sync-for-one-shot-lift`, `machine-file-name`, `no-hand-written-page-links`; `no-bare-error-value` and `no-json-parse-in-try` still run on end-to-end code and test helpers.
- ESLint: every source rule, `agent/no-throw`, `agent/button-type`, `agent/max-component-props`, `agent/one-exported-component` and `agent/no-arbitrary-tailwind`; `agent/no-silent-fallback` still runs on end-to-end code and test helpers, and `agent/no-arbitrary-tailwind` on test helpers and mocks outside end-to-end code.
- The compiler stage.

The six rules that exist only for tests (`plugin/no-skipped-tests`, `lint/suspicious/noFocusedTests`, `agent/no-foreign-testid`, `testing-library/prefer-user-event`, `testing-library/prefer-find-by`, `agent/find-by-in-wait-for`) fail there, and so does `agent/test-file-name`, which judges the names of test files.

## Fixing a finding

Rewrite the code so that it complies. Do not add a suppression comment (`biome-ignore`, `eslint-disable`, `@ts-expect-error`): the repo's instructions forbid getting green that way. Where you believe a rule is wrong for a case, do not work around it: raise it with the owner, naming the file, the line and why. agent-lint has no ignore comment of its own. Four rules take a comment as their answer, and the review judges its reason: `plugin/no-empty-catch` and `agent/no-silent-fallback` a comment of 15 characters or more inside the catch, `agent/no-wrapper-query-hook` a comment on the hook, and `agent/no-arbitrary-tailwind` a comment on the bracketed value's line or directly above it that names the value and says why (`// 101px: the exported badge's exact width`). A suppression comment with a reason passes this check, because the linters it runs honour it; the repository's instructions still say not to add one.

## Adding a rule

1. Prefer Biome. A stock rule goes in `biome/agent.jsonc`. A rule Biome lacks but syntax can decide becomes a GritQL plugin in `biome/plugins/<id>.grit`, with a message that starts with `[<id>]` and a fixture folder `fixtures/<id>/` whose lines carry `// expect: <id>` where the plugin must report.
2. Use ESLint only when the rule needs type information, scope analysis or comments: a plugin rule in `src/eslintConfig.ts`, or a custom rule in `rules/` with tests in `test/rules.test.ts`. A rule that reads types also goes in `TYPED_RULES` in `src/eslintConfig.ts`, so that files outside every `tsconfig.json`, which have no types, do not run it.
3. Register it in `src/registry.ts` with the wiki page and heading that state it (the rule's own words stay in the wiki), then run `pnpm --filter @ens-apps/agent-lint run docs:rules` to refresh the table below and `pnpm --filter @ens-apps/agent-lint test:run`. The tests fail if a rule is switched on but not registered, or registered but not switched on.

## Rules

Besides Biome's recommended set, which the repo's gate already enforces. Each rule is stated once, in the company wiki (`ensdomains/ens-labs-wiki`); the table names each rule, what holds it, and the wiki page and heading it follows.

<!-- agent-lint:rules:start -->
| Rule | Held by | Wiki page › heading (under standards/engineering) |
| --- | --- | --- |
| `lint/suspicious/noExplicitAny` | Biome setting | typescript/automated-rules.md › no-any |
| `lint/style/noNonNullAssertion` | Biome setting | typescript/automated-rules.md › no-non-null-assertion |
| `lint/style/useConst` | Biome setting | typescript/README.md › Immutability constructs |
| `lint/style/noNestedTernary` | Biome setting | typescript/README.md › Explicit data flow and branching |
| `lint/style/noNegationElse` | Biome setting | typescript/automated-rules.md › no-negated-else |
| `lint/style/noUselessElse` | Biome setting | typescript/automated-rules.md › no-else-after-return |
| `lint/style/noUnusedTemplateLiteral` | Biome setting | typescript/automated-rules.md › no-plain-template-literals |
| `lint/style/useFilenamingConvention` | Biome setting | typescript/automated-rules.md › file-name-case |
| `lint/style/noRestrictedImports` | Biome setting | typescript/libraries/styling.md › Utility-first markup<br>typescript/libraries/web3.md › Every write goes through the transaction manager<br>typescript/libraries/styling.md › One class-merge helper, used consistently |
| `lint/complexity/noForEach` | Biome setting | typescript/automated-rules.md › for-of-over-foreach |
| `lint/complexity/noUselessFragments` | Biome setting | typescript/libraries/react-automated-rules.md › no-useless-fragments |
| `lint/complexity/noExcessiveCognitiveComplexity` | Biome setting | automated-rules.md › complexity-limit |
| `lint/style/noExcessiveLinesPerFile` | Biome setting | typescript/README.md › Notice when a module outgrows its structure |
| `lint/correctness/noUnusedImports` | Biome setting | typescript/automated-rules.md › no-unused-imports |
| `lint/correctness/noUnusedVariables` | Biome setting | typescript/automated-rules.md › no-unused-variables |
| `lint/correctness/noUnusedFunctionParameters` | Biome setting | typescript/automated-rules.md › no-unused-parameters |
| `lint/suspicious/noConfusingVoidType` | Biome setting | typescript/automated-rules.md › void-only-as-return-type |
| `lint/suspicious/noDocumentCookie` | Biome setting | typescript/automated-rules.md › no-direct-cookie-writes |
| `lint/complexity/useOptionalChain` | Biome setting | typescript/automated-rules.md › optional-chaining |
| `lint/correctness/noNestedComponentDefinitions` | Biome setting | typescript/libraries/react-automated-rules.md › no-nested-components |
| `lint/a11y/noStaticElementInteractions` | Biome setting | typescript/libraries/react-automated-rules.md › no-handlers-on-plain-elements |
| `lint/a11y/useKeyWithClickEvents` | Biome setting | typescript/libraries/react-automated-rules.md › keyboard-with-click |
| `lint/a11y/noLabelWithoutControl` | Biome setting | typescript/libraries/react-automated-rules.md › label-with-control |
| `lint/a11y/useButtonType` | Biome setting | typescript/libraries/react-automated-rules.md › button-type |
| `agent/button-type` | ESLint rule in `rules/` | typescript/libraries/react-automated-rules.md › button-type |
| `lint/nursery/useSortedClasses` | Biome setting | typescript/libraries/tailwind-automated-rules.md › sorted-classes |
| `lint/nursery/useReactFunctionComponentDefinition` | Biome setting | typescript/libraries/react.md › Define components as arrow functions (Default) |
| `lint/nursery/noJsRestrictedProperties` | Biome setting | typescript/libraries/neverthrow-automated-rules.md › bare-from-promise |
| `lint/nursery/noRestrictedDependencies` | Biome setting | typescript/automated-rules.md › no-replaceable-dependencies |
| `lint/suspicious/noFocusedTests` | Biome setting | typescript/libraries/testing.md › Agent-enforced |
| `plugin/no-empty-catch` | Biome plugin `biome/plugins/no-empty-catch.grit` | core.md › Errors as values |
| `plugin/no-yield-await` | Biome plugin `biome/plugins/no-yield-await.grit` | typescript/libraries/neverthrow.md › Compose with ResultFn generators and yield* |
| `plugin/alias-xstate-from-promise` | Biome plugin `biome/plugins/alias-xstate-from-promise.grit` | typescript/libraries/xstate-automated-rules.md › xstate-from-promise-alias |
| `plugin/no-throw-result-error` | Biome plugin `biome/plugins/no-throw-result-error.grit` | typescript/libraries/neverthrow.md › Compose with ResultFn generators and yield* |
| `plugin/no-try-in-resultfn` | Biome plugin `biome/plugins/no-try-in-resultfn.grit` | core.md › Errors as values |
| `plugin/no-bare-error-value` | Biome plugin `biome/plugins/no-bare-error-value.grit` | typescript/libraries/neverthrow.md › Specific error classes built from TaggedError |
| `agent/ensjs-error-cause` | ESLint rule in `rules/` | typescript/libraries/web3.md › Import ENSjs parameter and error types; keep one error channel |
| `plugin/no-json-parse-in-try` | Biome plugin `biome/plugins/no-json-parse-in-try.grit` | typescript/libraries/neverthrow.md › Lift throwing code in with fromSync, fromThrowable, fromPromise |
| `plugin/from-sync-for-one-shot-lift` | Biome plugin `biome/plugins/from-sync-for-one-shot-lift.grit` | typescript/libraries/neverthrow.md › Lift throwing code in with fromSync, fromThrowable, fromPromise |
| `agent/no-silent-fallback` | ESLint rule in `rules/` | core.md › Errors as values |
| `agent/no-throw` | ESLint rule in `rules/` | core.md › Errors as values<br>typescript/README.md › Errors as values: neverthrow<br>typescript/libraries/neverthrow.md › Result for sync, ResultAsync for async |
| `agent/no-escaping-rejection` | ESLint rule in `rules/` | core.md › Errors as values<br>typescript/libraries/neverthrow.md › Result for sync, ResultAsync for async<br>typescript/libraries/neverthrow.md › The generator runner does not catch<br>typescript/libraries/drizzle.md › Lift every DB call into a neverthrow `ResultAsync` with `intoDbResult`<br>typescript/libraries/neverthrow.md › Lift throwing code in with fromSync, fromThrowable, fromPromise |
| `plugin/no-try-catch-into-result` | Biome plugin `biome/plugins/no-try-catch-into-result.grit` | core.md › Errors as values<br>typescript/libraries/neverthrow.md › Lift throwing code in with fromSync, fromThrowable, fromPromise |
| `plugin/tagged-errors` | Biome plugin `biome/plugins/tagged-errors.grit` | typescript/libraries/neverthrow.md › Specific error classes built from TaggedError |
| `plugin/error-class-from-tagged-error` | Biome plugin `biome/plugins/error-class-from-tagged-error.grit` | typescript/libraries/neverthrow.md › Specific error classes built from TaggedError |
| `plugin/no-effect-data-fetching` | Biome plugin `biome/plugins/no-effect-data-fetching.grit` | typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state |
| `plugin/effect-in-named-hook` | Biome plugin `biome/plugins/effect-in-named-hook.grit` | typescript/libraries/react.md › Extract non-trivial effects into named hooks (Default) |
| `plugin/no-effect-transactions` | Biome plugin `biome/plugins/no-effect-transactions.grit` | typescript/libraries/xstate.md › Never chain transactions with useEffect<br>typescript/libraries/web3.md › Every write goes through the transaction manager<br>typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state |
| `plugin/no-chained-writes` | Biome plugin `biome/plugins/no-chained-writes.grit` | typescript/libraries/web3.md › Every write goes through the transaction manager |
| `plugin/machine-file-name` | Biome plugin `biome/plugins/machine-file-name.grit` | typescript/libraries/xstate-automated-rules.md › Checked on changed lines |
| `plugin/no-copied-mutation-state` | Biome plugin `biome/plugins/no-copied-mutation-state.grit` | typescript/libraries/xstate.md › Single transactions do not need a machine |
| `plugin/no-or-grouped-query-states` | Biome plugin `biome/plugins/no-or-grouped-query-states.grit` | typescript/libraries/tanstack-query.md › Handle each query's loading and error states independently |
| `plugin/no-literal-query-keys` | Biome plugin `biome/plugins/no-literal-query-keys.grit` | typescript/libraries/tanstack-query.md › Build query keys with the object-param key factory |
| `plugin/no-try-in-query-fn` | Biome plugin `biome/plugins/no-try-in-query-fn.grit` | core.md › Errors as values |
| `plugin/no-manual-loading-flag` | Biome plugin `biome/plugins/no-manual-loading-flag.grit` | typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state |
| `plugin/no-raw-request-reads` | Biome plugin `biome/plugins/no-raw-request-reads.grit` | typescript/libraries/valibot.md › Validate inbound HTTP bodies with vValidator at the boundary |
| `plugin/validator-after-middleware` | Biome plugin `biome/plugins/validator-after-middleware.grit` | typescript/libraries/valibot.md › Validate inbound HTTP bodies with vValidator at the boundary |
| `plugin/no-throwing-parse` | Biome plugin `biome/plugins/no-throwing-parse.grit` | typescript/libraries/valibot.md › Lift parse failures into a Result, never let them throw at non-HTTP boundaries |
| `plugin/picklist-over-literal-union` | Biome plugin `biome/plugins/picklist-over-literal-union.grit` | typescript/libraries/valibot.md › Model closed string enums with v.picklist and derive the union from it |
| `plugin/address-type` | Biome plugin `biome/plugins/address-type.grit` | typescript/libraries/web3.md › Use the Address type and validate at the boundary with isAddress |
| `plugin/chain-quantity-not-number` | Biome plugin `biome/plugins/chain-quantity-not-number.grit` | typescript/libraries/web3.md › Use BigInt for every blockchain numeric value |
| `plugin/no-client-in-function` | Biome plugin `biome/plugins/no-client-in-function.grit` | typescript/libraries/web3.md › Instantiate clients once; access them through a safe accessor |
| `plugin/no-client-method-writes` | Biome plugin `biome/plugins/no-client-method-writes.grit` | typescript/libraries/web3.md › Every write goes through the transaction manager |
| `plugin/no-ensjs-wallet-sends` | Biome plugin `biome/plugins/no-ensjs-wallet-sends.grit` | typescript/libraries/web3.md › Every write goes through the transaction manager |
| `plugin/no-raw-wallet-sends` | Biome plugin `biome/plugins/no-raw-wallet-sends.grit` | typescript/libraries/web3.md › Every write goes through the transaction manager |
| `plugin/safe-client-accessor` | Biome plugin `biome/plugins/safe-client-accessor.grit` | typescript/libraries/web3.md › Instantiate clients once; access them through a safe accessor |
| `agent/safe-client-accessor-inferred` | ESLint rule in `rules/` | typescript/libraries/web3.md › Instantiate clients once; access them through a safe accessor |
| `plugin/jsonb-needs-type` | Biome plugin `biome/plugins/jsonb-needs-type.grit` | typescript/libraries/valibot.md › Carry a schema-derived union onto Drizzle columns with .$type |
| `plugin/tables-with-relations` | Biome plugin `biome/plugins/tables-with-relations.grit` | typescript/libraries/drizzle.md › Express identity and relations on the table, not in queries |
| `plugin/no-getdatabase-in-routes` | Biome plugin `biome/plugins/no-getdatabase-in-routes.grit` | core.md › Explicit over implicit |
| `plugin/no-db-singleton` | Biome plugin `biome/plugins/no-db-singleton.grit` | core.md › Explicit over implicit |
| `plugin/no-vite-secret-env` | Biome plugin `biome/plugins/no-vite-secret-env.grit` | typescript/libraries/tanstack-start.md › Choose a server function for RPC, a server route for a fixed HTTP URL |
| `plugin/readonly-members` | Biome plugin `biome/plugins/readonly-members.grit` | typescript/README.md › Immutability constructs |
| `plugin/props-types` | Biome plugin `biome/plugins/props-types.grit` | typescript/README.md › Naming conventions |
| `plugin/constants-upper-snake` | Biome plugin `biome/plugins/constants-upper-snake.grit` | typescript/README.md › Naming conventions |
| `plugin/generic-parameter-names` | Biome plugin `biome/plugins/generic-parameter-names.grit` | typescript/README.md › Naming conventions |
| `plugin/no-bare-outline-none` | Biome plugin `biome/plugins/no-bare-outline-none.grit` | typescript/libraries/react.md › Build accessible, semantic, keyboard-operable UI (Default) |
| `plugin/composite-widget-keys` | Biome plugin `biome/plugins/composite-widget-keys.grit` | typescript/libraries/react.md › Build accessible, semantic, keyboard-operable UI (Default) |
| `plugin/no-stylesheet-outline-none` | Biome plugin `biome/plugins/no-stylesheet-outline-none.grit` | typescript/libraries/react.md › Build accessible, semantic, keyboard-operable UI (Default) |
| `plugin/stylesheet-utility-rules` | Biome plugin `biome/plugins/stylesheet-utility-rules.grit` | typescript/libraries/styling.md › Utility-first markup |
| `plugin/no-emoji` | Biome plugin `biome/plugins/no-emoji.grit` | typescript/README.md › No emojis in code, comments or logs |
| `plugin/no-skipped-tests` | Biome plugin `biome/plugins/no-skipped-tests.grit` | typescript/libraries/testing.md › Agent-enforced |
| `plugin/as-const-literals` | Biome plugin `biome/plugins/as-const-literals.grit` | typescript/README.md › Immutability constructs |
| `plugin/match-long-branches` | Biome plugin `biome/plugins/match-long-branches.grit` | typescript/README.md › Explicit data flow and branching |
| `plugin/no-literal-style-prop` | Biome plugin `biome/plugins/no-literal-style-prop.grit` | typescript/libraries/styling.md › Utility-first markup |
| `plugin/cn-for-class-lists` | Biome plugin `biome/plugins/cn-for-class-lists.grit` | typescript/libraries/styling.md › One class-merge helper, used consistently |
| `plugin/no-effect-on-mutation-state` | Biome plugin `biome/plugins/no-effect-on-mutation-state.grit` | typescript/libraries/tanstack-query.md › Handle a mutation's result in the mutation, not a `useEffect`<br>typescript/libraries/react.md › Extract non-trivial effects into named hooks (Default) |
| `plugin/long-and-then-chain` | Biome plugin `biome/plugins/long-and-then-chain.grit` | typescript/libraries/neverthrow.md › Compose with ResultFn generators and yield* |
| `plugin/icon-button-name` | Biome plugin `biome/plugins/icon-button-name.grit` | typescript/libraries/react.md › Build accessible, semantic, keyboard-operable UI (Default) |
| `plugin/no-hand-written-page-links` | Biome plugin `biome/plugins/no-hand-written-page-links.grit` | typescript/libraries/react.md › Type-safe routing with TanStack Router (Default) |
| `agent/no-unchecked-cast` | ESLint rule in `rules/` | core.md › Type-safety first<br>typescript/README.md › Type-safety: strict and no holes |
| `agent/no-shared-mutation` | ESLint rule in `rules/` | core.md › Minimal mutation<br>typescript/README.md › Immutability constructs |
| `agent/no-reassigned-let` | ESLint rule in `rules/` | core.md › Composition over ad-hoc control flow<br>typescript/README.md › Immutability constructs |
| `agent/hoist-pure-helpers` | ESLint rule in `rules/` | typescript/libraries/react.md › Hoist static values and pure functions out of the body (Default) |
| `agent/max-component-props` | ESLint rule in `rules/` | typescript/libraries/react.md › Split components by complexity, not by line count (Guideline) |
| `agent/one-exported-component` | ESLint rule in `rules/` | typescript/libraries/react.md › Split components by complexity, not by line count (Guideline) |
| `agent/no-callback-for-html` | ESLint rule in `rules/` | typescript/libraries/react.md › Measure before optimising (Guideline) |
| `agent/no-effect-helper-io` | ESLint rule in `rules/` | typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state<br>typescript/libraries/xstate.md › Never chain transactions with useEffect<br>typescript/libraries/web3.md › Every write goes through the transaction manager |
| `agent/no-chained-mutation-writes` | ESLint rule in `rules/` | typescript/libraries/web3.md › Every write goes through the transaction manager |
| `agent/no-effect-on-mutation-result` | ESLint rule in `rules/` | typescript/libraries/tanstack-query.md › Handle a mutation's result in the mutation, not a `useEffect`<br>typescript/libraries/react.md › Extract non-trivial effects into named hooks (Default) |
| `agent/no-read-in-render` | ESLint rule in `rules/` | typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state<br>typescript/libraries/web3.md › Read on-chain state through wagmi hooks in components, not raw client calls |
| `agent/no-foreign-testid` | ESLint rule in `rules/` | typescript/libraries/testing.md › Test from the user's perspective |
| `testing-library/prefer-user-event` | ESLint rule of eslint-plugin-testing-library | typescript/libraries/testing.md › Test from the user's perspective |
| `testing-library/prefer-find-by` | ESLint rule of eslint-plugin-testing-library | typescript/libraries/testing.md › Test from the user's perspective |
| `agent/find-by-in-wait-for` | ESLint rule in `rules/` | typescript/libraries/testing.md › Test from the user's perspective |
| `agent/test-file-name` | ESLint rule in `rules/` | typescript/automated-rules.md › Checked on changed lines: Testing |
| `@typescript-eslint/naming-convention` | ESLint rule of typescript-eslint | typescript/README.md › Naming conventions |
| `@typescript-eslint/ban-ts-comment` | ESLint rule of typescript-eslint | typescript/automated-rules.md › suppression-with-reason<br>typescript/README.md › Type-safety: strict and no holes |
| `@typescript-eslint/no-deprecated` | ESLint rule of typescript-eslint | typescript/libraries/web3.md › Read on-chain state through wagmi hooks in components, not raw client calls |
| `agent/no-vague-names` | ESLint rule in `rules/` | typescript/README.md › Naming conventions<br>core.md › Descriptive, intention-revealing naming |
| `@eslint-react/no-leaked-conditional-rendering` | ESLint rule of @eslint-react/eslint-plugin | core.md › Explicit over implicit |
| `agent/no-leaked-branded-number` | ESLint rule in `rules/` | core.md › Explicit over implicit |
| `agent/match-state-variants` | ESLint rule in `rules/` | typescript/README.md › Explicit data flow and branching |
| `@tanstack/query/prefer-query-options` | ESLint rule of @tanstack/eslint-plugin-query | typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state |
| `agent/result-query-fn-wrapper` | ESLint rule in `rules/` | typescript/libraries/tanstack-query.md › Wrap fallible query functions so the Result is unwrapped at the boundary |
| `agent/no-wrapper-query-hook` | ESLint rule in `rules/` | typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state |
| `agent/client-query-options` | ESLint rule in `rules/` | typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state |
| `agent/independent-query-errors` | ESLint rule in `rules/` | typescript/libraries/tanstack-query.md › Handle each query's loading and error states independently |
| `agent/route-error-recovery` | ESLint rule in `rules/` | typescript/libraries/react.md › Use route-level error boundaries; they complement Result, not replace it (Default) |
| `agent/must-use-result` | ESLint rule in `rules/` | core.md › Errors as values<br>typescript/README.md › Errors as values: neverthrow |
| `agent/exported-plain-return-type` | ESLint rule in `rules/` | typescript/README.md › Type-safety: strict and no holes |
| `agent/tagged-error-channel` | ESLint rule in `rules/` | typescript/libraries/neverthrow.md › Specific error classes built from TaggedError |
| `agent/no-number-on-bigint` | ESLint rule in `rules/` | typescript/libraries/web3.md › Use BigInt for every blockchain numeric value |
| `agent/query-key-params-object` | ESLint rule in `rules/` | typescript/libraries/tanstack-query.md › Build query keys with the object-param key factory |
| `agent/icon-size-classes` | ESLint rule in `rules/` | typescript/libraries/styling.md › Icon sizing through size utilities |
| `agent/no-arbitrary-tailwind` | ESLint rule in `rules/` | typescript/libraries/styling.md › Design tokens over arbitrary values |
| `agent/shared-schema-types` | ESLint rule in `rules/` | typescript/libraries/valibot.md › Carry a schema-derived union onto Drizzle columns with .$type |
| `agent/tables-through-registry` | ESLint rule in `rules/` | typescript/libraries/drizzle.md › Reference tables through the typed `TABLE` registry or the `schema` namespace |
| `text/no-a11y-suppression` | Text check in `src/text.ts` | typescript/libraries/react.md › Build accessible, semantic, keyboard-operable UI (Default) |
| `text/eslint-disable-reason` | Text check in `src/text.ts` | typescript/automated-rules.md › suppression-with-reason |
| `text/specific-suppression-reason` | Text check in `src/text.ts` | typescript/automated-rules.md › suppression-with-reason<br>typescript/README.md › Type-safety: strict and no holes<br>core.md › Severity tiers |
| `text/no-emoji-in-comments` | Text check in `src/text.ts` | typescript/README.md › No emojis in code, comments or logs |
| `tsc/noUncheckedIndexedAccess` | Compiler flag | typescript/README.md › Type-safety: strict and no holes |
| `tsc/strict` | Compiler flag | typescript/README.md › Type-safety: strict and no holes |
| `tsc/noImplicitAny` | Compiler flag | typescript/README.md › Type-safety: strict and no holes |
| `tsc/strictNullChecks` | Compiler flag | typescript/README.md › Type-safety: strict and no holes |
| `tsc/strictFunctionTypes` | Compiler flag | typescript/README.md › Type-safety: strict and no holes |
| `tsc/strictBindCallApply` | Compiler flag | typescript/README.md › Type-safety: strict and no holes |
| `tsc/strictPropertyInitialization` | Compiler flag | typescript/README.md › Type-safety: strict and no holes |
| `tsc/noImplicitThis` | Compiler flag | typescript/README.md › Type-safety: strict and no holes |
| `tsc/useUnknownInCatchVariables` | Compiler flag | typescript/README.md › Type-safety: strict and no holes |
| `tsc/alwaysStrict` | Compiler flag | typescript/README.md › Type-safety: strict and no holes |
| `tsc/strictBuiltinIteratorReturn` | Compiler flag | typescript/README.md › Type-safety: strict and no holes |
<!-- agent-lint:rules:end -->

## Known limits

- The compiler stage: a tsconfig change alone that switches strict mode or one of its options off is not reported; changed code that compiles only with it off is.
- The tool's ESLint rules: on the lines below a `/* eslint-disable */` that names no rule, up to an `/* eslint-enable */` if one follows, none of them gives a finding, whatever the change adds there; Biome's rules and plugins, the text checks and the compiler stage still report on those lines, and the comment itself is reported only when the change adds it without a specific reason after `--`.
- `plugin/no-ensjs-wallet-sends`: a re-export, a dynamic `import()`, a computed key on the namespace and a destructured namespace are not read; a parameter or local that shadows a namespace import of a wallet entry point is taken for the namespace.
- `plugin/no-raw-wallet-sends`: a method in a variable, a computed key, a spread, and a JSON-RPC body sent by another function are not read; nor is a request object with a cast or `satisfies` on it (`request({ method: 'eth_sendTransaction' } as never)`), or a sending method outside the rule's six, such as `eth_sendBundle` or `eth_sendRawTransactionConditional`.
- `plugin/long-and-then-chain`: a chain counts toward the flow only where a step's callback returns it directly; a chain returned from an `if` or ternary branch, or kept in a `const` and returned, is not counted.
- `lint/style/noRestrictedImports` (batch support): only imports of a capabilities read are reported; a read through a client's own method (`walletClient.getCapabilities()`) or a raw `wallet_getCapabilities` request is not.
- `lint/style/noRestrictedImports` (one class helper): only imports of `clsx`, `tailwind-merge`, `cx` from `class-variance-authority` and `classnames`, and of their subpaths, are reported; a helper re-exported from a file that defines `cn`, and a hand-written joining function, pass. A type namespace import (`import type * as Clsx from 'clsx'`) is reported, since the ban allows types only by name; import the types by name instead.
- `agent/no-escaping-rejection` (wagmi actions, `Response.json()`, the clipboard): these are reported only where the promise is dropped (an HTML element's `on…` handler, `void`, `forEach`); a dropped call in a handler given to a component of ours (`<Button onClick>`), and a rejection handed on to a caller, are not reported.
- `agent/safe-client-accessor-inferred`: a getter imported under another name, an inferred return that mixes a Result with another type (`Result | undefined`), and a getter's client given to `ok` or `okAsync` with no error path are not reported.
- `agent/safe-client-accessor-inferred` and `plugin/safe-client-accessor`: a getter awaited bare in an `async` Result flow also gets `agent/no-escaping-rejection` on the function's line; lifting the getter with `fromPromise` clears both.
- `agent/no-chained-mutation-writes`: only an awaited `mutateAsync` of a mutation the rule can follow, then a write in a later statement of the same block, is seen; a chain written with `.then`, two writes in one `case`, and a write reached through a helper call or a hook's renamed field (`{ submit }`) are not.
- `agent/route-error-recovery`: an error screen passes wherever the rule cannot be sure it offers nothing: a component that is not ours, a prop that could carry an action or a link, a value that is not text, or a way out behind a condition inside a shared component.
- `agent/no-read-in-render` and `agent/no-effect-helper-io` (a chain read known by its type): a read reached through a helper counts only by the names the rules list, a read in an event handler is left to review, and a read through a contract instance (`getContract(…).read.x()`) is not reported.
- `plugin/from-sync-for-one-shot-lift`: a wrapper called on the spot with no error mapper (`fromThrowable(() => decode(value))().isOk()`) is not reported, nor one whose `fromThrowable` is imported under another name or through a namespace.
- Test support folders: a file counts as test support only under a folder named exactly `__mocks__`, `__tests__` or `.storybook`; `plugin/no-bare-error-value`, `plugin/no-json-parse-in-try`, `agent/no-silent-fallback` and `agent/no-arbitrary-tailwind`, which leave out only some test kinds, still run there and warn.
- `plugin/error-class-from-tagged-error`: only a class that extends `Error`, `TypeError`, `RangeError` or `globalThis.Error` itself is reported; a subclass of another error class or of `Error` under another name, and a class in a package that cannot import TaggedError, are not.
- `plugin/constants-upper-snake` (computed numbers): a value computed through a call other than `BigInt(…)`, a member read or a lower-case name (`Math.floor(10 / 3)`, `LIMITS.max * 2`, `days * secondsInDay`) is not reported.
- `agent/match-state-variants` (two variants): reported only in a ternary, in a package whose `package.json` lists `ts-pattern`, on a value named `status`, `state`, `kind`, `step`, `phase` or `_tag` or typed by a union whose name ends in `Status`, `State`, `Kind` or `Step`; a lone `&&`, a JSX child ternary with a `null`, `undefined` or `false` branch, a pair a library declares, a state narrowed out of a string, a ternary in a template literal or in `cn(…)`, and a plain value inline in a JSX attribute pass.
- `agent/match-state-variants`: a `match` ended by `.otherwise(...)` passes, though only `.exhaustive()` makes the compiler ask for a variant added later.
- `agent/no-vague-names` (abbreviations): compound names (`signInBtn`, `msgId`) and import aliases are not read; a parameter passes where the callee's declared type names it so, in a file without types, and in a callback to an untyped module.
- `agent/no-effect-on-mutation-result`: a result a hook repackages into its own hand-written type, and a value derived from the result before the effect, are not seen; an effect whose only work is the mutation's own `reset()` passes.
- `agent/exported-plain-return-type`: only a wide plain value (a boolean, string, number, bigint or nothing, also beside literals) is reported. A union of literals alone, a value that comes out of a generic call (`use(context)`, `array.find(…)`, `.unwrapOr(…)`, also through a const or a property), an `export { name }` list, a default-exported arrow and a function no tsconfig covers are not.
- `agent/max-component-props`: a component the base already reported in the same file may take more props; a second component of that name in a nested scope of the file passes with it, and a props type imported whole is not counted; where the props type has several parts (an `extends`, an intersection, a `Pick` or `Omit` beside a type literal), a computed key whose name the file itself does not hold (a name imported from another file, a `Symbol()`, an enum member with no written value) is not counted, so such a prop can take a component past ten unreported.
- `agent/no-foreign-testid`: a test id on the file's own mock stub passes where its element has no role, also when the same id is set in the component under test or on an element the file renders outside the mock, and when the stub's element is a component (`<Button>`); a component element, an attribute the rule cannot read, or a spread that could give a role counts as no role.
- `agent/one-exported-component`: in a change, a file may keep as many exported components as its base had, so a renamed export, or one swapped for a new component, is not reported.
- `agent/no-shared-mutation`: a write into the object a React ref holds passes whatever that object is, and so does a write to a parameter typed by a browser type the function was handed (`url.hash = ''`).
- `agent/no-effect-on-mutation-result` and `plugin/no-effect-on-mutation-state`: an effect that only moves focus is still reported when the node is held in a plain variable, reached through `querySelector` or a helper, or given another method than `focus` or `scrollIntoView`; the plugin also reports a reading call beside the focus.
- `plugin/no-hand-written-page-links`: a fixed path to an extensionless file in an app's `public/` folder is reported like a path to a page, unless its first segment is one the rule knows is not a page: a same-origin endpoint (`/api`, `/rpc`, `/bundler`, `/paymaster`, `/orchestrator`), a file the host serves (`/.well-known`, `/cdn-cgi`, `/assets`, `/icons`, `/client`) or the server-only image route (`/og`). These ways to write a fixed path pass: an assignment to `window.location` itself or to its `pathname`; `location` without `window.`, bare or through `globalThis`, `self` or `document`; an `href`, or a value given to `window.location`, that chooses between two fixed paths; and a path whose last segment has a dot (`/rose.bush`), which is taken for a file.
- `agent/no-callback-for-html`: only a `useCallback` bound to a `const` name is read, and it is reported at that name, so a change that removes a callback's other use reports it only where the change also touches the declaration's line; a tag with a dash (a custom element) and a value passed through a spread, a ternary or an arrow pass; files in `components/ui` pass.
- `agent/no-escaping-rejection`: an `await` in an object member typed by another workspace package's interface, whose member returns a plain `Promise`, passes; the tool does not check that the declaring package lifts that promise where it calls the member.
- `plugin/readonly-members`: in a file where no top-level statement parses, its inline object fields and private class fields are not judged, and where code before the first statement does not parse, a field may be reported twice; such a file fails the tool's Biome stage with its parse errors whatever this rule reports.
- `plugin/cn-for-class-lists` and `lint/style/useTemplate`: a `className` joined with `+` is also reported by `useTemplate`, whose advice (a template literal) this rule rejects too; follow this rule's message and pass the parts to `cn(...)`, which settles both. `plugin/cn-for-class-lists` reads only the outermost expression of `className`, so a list joined by hand inside a ternary, `&&`, `||`, `??` or parentheses passes.
- `plugin/machine-file-name`: a machine exported from `x.machine.tsx`, or from a file named just `machine.ts`, is reported, since neither is `<name>.machine.ts`. A machine counts only where its `createMachine` or `setup` is imported from `xstate`, so one built from a setup another file of ours exports is not reported; neither is a machine exported through a local `export { x }` clause, nor a `.machine.ts` file renamed to a plain `.ts` with its content unchanged, nor a machine followed by `.provide(…)`, a cast or `satisfies`, or built from `setup(…).extend(…)`.
- `agent/ensjs-error-cause`: an ENSjs call behind a helper or `Promise.all` is not read; nor is an error class that is exported, used other than in `new`, or that also wraps a failure whose type the rule cannot see (a local helper, a catch variable), and a cause built from the rejection (a string, a helper's result) passes.
- `agent/test-file-name`: a file is judged only when the change adds it or gives it a new name, so a suite added to an existing file of another name is not reported; a suite reached through a namespace import (`vitest.describe(…)`), behind a condition, or under a name the file declares itself is not seen; a suite in a file with `.test.` anywhere in its name (`flow.test.helpers.ts`), or in an `.mts` or `.cts` file, passes.
- `agent/query-key-params-object`: a type parameter that stands for a primitive (`T extends string`), a branded primitive, an object intersected with a primitive, and a `createQueryKey` reached through a namespace import or a re-export pass.
- `agent/tables-through-registry`: by default a table imported by name from the schema's index, or re-exported through another module, passes; the option `registryTablesFromAnyModule` reports those too.
