# agent-lint

A stricter check for the code AI agents write. Git hooks run the Biome and GritQL rules as feedback on whole files. Run `pnpm -w lint:agent:fast` for staged paths (the default) or `pnpm -w lint:agent:fast --changed --since=origin/main` for paths changed by commits. Biome reads the working-tree contents of selected paths, including unstaged edits.

The full command compares against the base and includes ESLint and TypeScript. It looks only at what a change adds: existing code that breaks a rule never blocks it.

## Running it

From any folder of the repo:

```sh
pnpm -w lint:agent
```

`-w` runs the root's script, from the root, wherever it is typed; the check still starts from the folder it was typed in.

It compares the working tree, committed or not, with the point where the branch left `origin/main`. Pass `--base <branch or commit>` to measure from somewhere else, `--repo <path>` to check another checkout, and `--json` for machine-readable output. `--repo` names a checkout you trust, because the compiler stage runs that checkout's own TypeScript. A changed file that is a symbolic link is not linted, and the report names it. A rule fails in source code and only warns in tests, end-to-end tests, their helpers and fixtures, mocks and stories; a rule the registry does not list fails there too: Biome's recommended rules, as in the repo's own gate, and the rules of Biome's test domain, which the agent settings switch on and main's gate does not run. So do the eslint-disable reason check (`text/eslint-disable-reason`), whose wiki entry holds in tests too, and the four rules that exist only for tests (`plugin/no-skipped-tests`, `agent/no-foreign-testid`, `testing-library/prefer-find-by`, `testing-library/prefer-user-event`). It exits 0 when the change adds no problems or only warnings, 1 when it adds an error, and 2 when the tool itself or one of its checkers could not run: a failure of the tool prints one line, and a check that could not finish is named in the report's first line.

A problem counts as the change's own when:

- it is on a line the change added or modified;
- it comes from a whole-file rule, such as file naming, on a file the change added or renamed;
- it is elsewhere in a changed file, but that file now has more problems of that rule than it had at the base (deleting the last use of an import leaves the import unused, on a line the change never touched).

A problem on a changed line does not count when the base version had the same problem there: Biome, ESLint and the text checks also lint the base versions of the changed files, and a problem is left out only when it matches a distinct problem in the base lines its hunk replaced, of the same rule, with the same message and the same flagged text (from the start of its line to the end of its span) once identifiers are masked; the report gives these as one count and `--json` lists them under `preExisting`. Everything less certain counts in full: a new file, a pure insertion, a base version that does not parse, a finding with no span, a problem with no distinct twin, and every compiler finding, since the compiler stage is not run on the base.

A file moved with plain `mv` and left untracked counts as moved, not as new, when git pairs it by content with the path it left, as it does for a committed or staged move: only the lines the change added there are new.

Class order (`lint/nursery/useSortedClasses`) is a finding Biome fixes by itself. The command sorts every class list in a file, so the report offers it only for files that had no class-order finding before the change, where it sorts only what the change wrote: it lists those findings together under the one command, with absolute paths so that it runs from any folder. In a file that already had unsorted classes, the new findings are listed as ordinary ones, to sort by hand. The agent settings mark that fix as safe, so the command needs only `--write`. agent-lint itself changes no file.

## What it runs

1. **Biome** with [biome/agent.jsonc](./biome/agent.jsonc): every rule the repo's own Biome configs enforce, raised to error in source code (warnings in test kinds), plus the rules below and the GritQL plugins in [biome/plugins](./biome/plugins). Biome takes every rule it can express.
2. **ESLint**, only for rules Biome cannot express because they need type information or scope analysis ([src/eslintConfig.ts](./src/eslintConfig.ts), custom rules in [rules](./rules)). It reads types with TypeScript 6.0, because typescript-eslint does not support the repo's TypeScript 7 yet. A file that no `tsconfig.json` covers (its include lists do not name it and no listed file imports it) has no types to read, and the project service rebuilds every program it holds before it gives up on such a file, so ESLint lints it in a second pass without type information: the rules that read types do not run on it, the others do (`untypedEslintConfig` in [src/eslintConfig.ts](./src/eslintConfig.ts)). The report names every changed file it linted that way, each on one line with why it had no types: no tsconfig above it, the nearest tsconfig excludes it (as `packages/transaction-manager` excludes its tests), or the nearest one does not include it (`untyped` in the `--json` output, with each file's reason).
3. **The TypeScript compiler** with stricter settings for every touched package, keeping only the errors those settings add ([src/tsc.ts](./src/tsc.ts)). It compiles with the strict flags first, and a second time with the package's own settings only when the first finds an error on a changed line. A package whose tsconfig already sets the flags is not compiled.

## Rules that skip test kinds

Most rules also run in test kinds and warn there. These do not run in test kinds at all, by their scope in [biome/agent.jsonc](./biome/agent.jsonc) and [src/eslintConfig.ts](./src/eslintConfig.ts):

- Biome settings: `noExcessiveCognitiveComplexity` (as on main), `noJsRestrictedProperties`, `useFilenamingConvention`.
- Plugins that leave out tests and specs: `no-empty-catch`, `no-throw-result-error`, `no-throwing-parse`, `no-or-grouped-query-states`, `no-literal-query-keys`, `no-client-in-function`, `effect-in-named-hook`, `no-try-catch-into-result`, `tagged-errors`, `jsonb-needs-type`, `no-raw-request-reads`, `no-getdatabase-in-routes`, `constants-upper-snake`, `no-emoji`, `address-type`, `no-bare-outline-none`, `no-arbitrary-tailwind`; `no-bare-error-value` and `no-json-parse-in-try` still run on end-to-end code and test helpers.
- ESLint: every source rule, `agent/no-throw` and `agent/button-type`; `agent/no-silent-fallback` still runs on end-to-end code and test helpers.
- The compiler stage and `text/no-emoji-in-comments`.

The rules that exist only for tests (`plugin/no-skipped-tests`, `agent/no-foreign-testid`, `testing-library/prefer-find-by`, `testing-library/prefer-user-event`) run only there, and fail.

## Fixing a finding

Rewrite the code so that it complies. Do not add a suppression comment (`biome-ignore`, `eslint-disable`, `@ts-expect-error`): the repo's instructions forbid getting green that way. Where you believe a rule is wrong for a case, do not work around it: raise it with the owner, naming the file, the line and why. agent-lint has no ignore comment of its own. A suppression comment with a reason passes this check, because the linters it runs honour it; the repository's instructions still say not to add one.

## Adding a rule

1. Prefer Biome. A stock rule goes in `biome/agent.jsonc`. A rule Biome lacks but syntax can decide becomes a GritQL plugin in `biome/plugins/<id>.grit`, with a message that starts with `[<id>]` and a fixture folder `fixtures/<id>/` whose lines carry `// expect: <id>` where the plugin must report.
2. Use ESLint only when the rule needs types or scope: a plugin rule in `src/eslintConfig.ts`, or a custom rule in `rules/` with tests in `test/rules.test.ts`. A rule that reads types also goes in `TYPED_RULES` in `src/eslintConfig.ts`, so that files outside every `tsconfig.json`, which have no types, do not run it.
3. Register it in `src/registry.ts` with the wiki page and heading that state it (the rule's own words stay in the wiki), then run `pnpm --filter @ens-apps/agent-lint run docs:rules` to refresh the table below and `pnpm --filter @ens-apps/agent-lint test:run`. The tests fail if a rule is switched on but not registered, or registered but not switched on.

## Rules

Besides Biome's recommended set, which the repo's gate already enforces. Each rule is stated once, in the company wiki (`ensdomains/ens-labs-wiki`); the table names each rule, what holds it, and the wiki page and heading it follows.

<!-- agent-lint:rules:start -->
| Rule | Held by | Wiki page › heading (under standards/engineering) |
| --- | --- | --- |
| `lint/suspicious/noExplicitAny` | Biome setting | typescript/automated-rules.md › no-any |
| `lint/style/noNonNullAssertion` | Biome setting | typescript/automated-rules.md › no-non-null-assertion |
| `lint/style/useConst` | Biome setting | typescript/README.md › Immutability constructs |
| `lint/style/noNestedTernary` | Biome setting | typescript/README.md › Explicit data flow and branching<br>typescript/libraries/react.md › Pattern-match conditional rendering; no leaky `&&` (Default) |
| `lint/style/noNegationElse` | Biome setting | typescript/automated-rules.md › no-negated-else |
| `lint/style/noUselessElse` | Biome setting | typescript/automated-rules.md › no-else-after-return |
| `lint/style/noUnusedTemplateLiteral` | Biome setting | typescript/automated-rules.md › no-plain-template-literals |
| `lint/style/useFilenamingConvention` | Biome setting | not in the wiki; STYLEGUIDE.md: File Structure & Organization › File Naming Conventions |
| `lint/style/noRestrictedImports` | Biome setting | typescript/libraries/tanstack-query.md › Wrap fallible query functions so the Result is unwrapped at the boundary<br>typescript/libraries/styling.md › Utility-first markup |
| `lint/complexity/noForEach` | Biome setting | typescript/automated-rules.md › for-of-over-foreach |
| `lint/complexity/noUselessFragments` | Biome setting | typescript/libraries/react-automated-rules.md › no-useless-fragments |
| `lint/complexity/noExcessiveCognitiveComplexity` | Biome setting | automated-rules.md › complexity-limit |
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
| `lint/nursery/noJsRestrictedProperties` | Biome setting | not in the wiki; STYLEGUIDE.md: Web3 & Blockchain Patterns › Working with ENS |
| `lint/nursery/noRestrictedDependencies` | Biome setting | typescript/automated-rules.md › no-replaceable-dependencies |
| `plugin/no-empty-catch` | Biome plugin `biome/plugins/no-empty-catch.grit` | core.md › Errors as values |
| `plugin/no-yield-await` | Biome plugin `biome/plugins/no-yield-await.grit` | typescript/libraries/neverthrow.md › Compose with ResultFn generators and yield* |
| `plugin/alias-xstate-from-promise` | Biome plugin `biome/plugins/alias-xstate-from-promise.grit` | not stated in the wiki or STYLEGUIDE.md |
| `plugin/no-throw-result-error` | Biome plugin `biome/plugins/no-throw-result-error.grit` | typescript/libraries/neverthrow.md › Compose with ResultFn generators and yield* |
| `plugin/no-try-in-resultfn` | Biome plugin `biome/plugins/no-try-in-resultfn.grit` | typescript/libraries/neverthrow.md › Never mix Result with try-catch |
| `plugin/no-bare-error-value` | Biome plugin `biome/plugins/no-bare-error-value.grit` | typescript/libraries/neverthrow.md › Specific error classes built from TaggedError |
| `plugin/no-json-parse-in-try` | Biome plugin `biome/plugins/no-json-parse-in-try.grit` | typescript/libraries/neverthrow.md › Lift throwing code in with fromSync, fromThrowable, fromPromise |
| `agent/no-silent-fallback` | ESLint rule in `rules/` | core.md › Errors as values |
| `agent/no-throw` | ESLint rule in `rules/` | core.md › Errors as values<br>typescript/README.md › Errors as values: neverthrow<br>typescript/libraries/neverthrow.md › Result for sync, ResultAsync for async |
| `plugin/no-try-catch-into-result` | Biome plugin `biome/plugins/no-try-catch-into-result.grit` | core.md › Errors as values<br>typescript/libraries/neverthrow.md › Never mix Result with try-catch |
| `plugin/tagged-errors` | Biome plugin `biome/plugins/tagged-errors.grit` | typescript/libraries/neverthrow.md › Specific error classes built from TaggedError |
| `plugin/no-effect-data-fetching` | Biome plugin `biome/plugins/no-effect-data-fetching.grit` | typescript/libraries/react.md › Never use useEffect for data fetching (Must)<br>typescript/libraries/tanstack-query.md › TanStack Query owns all server and async state |
| `plugin/effect-in-named-hook` | Biome plugin `biome/plugins/effect-in-named-hook.grit` | typescript/libraries/react.md › Extract non-trivial effects into named hooks (Default) |
| `plugin/no-effect-transactions` | Biome plugin `biome/plugins/no-effect-transactions.grit` | typescript/libraries/xstate.md › Never chain transactions with useEffect |
| `plugin/no-copied-mutation-state` | Biome plugin `biome/plugins/no-copied-mutation-state.grit` | typescript/libraries/xstate.md › Single transactions do not need a machine |
| `plugin/no-or-grouped-query-states` | Biome plugin `biome/plugins/no-or-grouped-query-states.grit` | typescript/libraries/tanstack-query.md › Handle each query's loading and error states independently |
| `plugin/no-literal-query-keys` | Biome plugin `biome/plugins/no-literal-query-keys.grit` | typescript/libraries/tanstack-query.md › Build query keys with the object-param key factory |
| `plugin/no-try-in-query-fn` | Biome plugin `biome/plugins/no-try-in-query-fn.grit` | typescript/libraries/tanstack-query.md › Wrap fallible query functions so the Result is unwrapped at the boundary |
| `plugin/no-raw-request-reads` | Biome plugin `biome/plugins/no-raw-request-reads.grit` | typescript/libraries/valibot.md › Validate inbound HTTP bodies with vValidator at the boundary |
| `plugin/no-throwing-parse` | Biome plugin `biome/plugins/no-throwing-parse.grit` | typescript/libraries/valibot.md › Lift parse failures into a Result, never let them throw at non-HTTP boundaries |
| `plugin/picklist-over-literal-union` | Biome plugin `biome/plugins/picklist-over-literal-union.grit` | typescript/libraries/valibot.md › Model closed string enums with v.picklist and derive the union from it |
| `plugin/address-type` | Biome plugin `biome/plugins/address-type.grit` | typescript/libraries/web3.md › Use the Address type and validate at the boundary with isAddress |
| `plugin/no-client-in-function` | Biome plugin `biome/plugins/no-client-in-function.grit` | typescript/libraries/web3.md › Instantiate clients once; access them through a safe accessor |
| `plugin/jsonb-needs-type` | Biome plugin `biome/plugins/jsonb-needs-type.grit` | typescript/libraries/drizzle.md › Type enum-like and JSON columns with `.$type<>()` against shared-schema unions |
| `plugin/tables-with-relations` | Biome plugin `biome/plugins/tables-with-relations.grit` | typescript/libraries/drizzle.md › Express identity and relations on the table, not in queries |
| `plugin/no-getdatabase-in-routes` | Biome plugin `biome/plugins/no-getdatabase-in-routes.grit` | typescript/libraries/drizzle.md › Inject the db through `injectDb`; read it from `c.var.db`, never ambient state |
| `plugin/no-vite-secret-env` | Biome plugin `biome/plugins/no-vite-secret-env.grit` | typescript/libraries/tanstack-start.md › Choose a server function for RPC, a server route for a fixed HTTP URL |
| `plugin/readonly-members` | Biome plugin `biome/plugins/readonly-members.grit` | typescript/README.md › Immutability constructs<br>typescript/libraries/react.md › Name and co-locate props types (Default) |
| `plugin/constants-upper-snake` | Biome plugin `biome/plugins/constants-upper-snake.grit` | typescript/README.md › Naming conventions |
| `plugin/no-bare-outline-none` | Biome plugin `biome/plugins/no-bare-outline-none.grit` | typescript/libraries/react.md › Build accessible, semantic, keyboard-operable UI (Default) |
| `plugin/no-emoji` | Biome plugin `biome/plugins/no-emoji.grit` | typescript/README.md › No emojis in code, comments or logs |
| `plugin/no-arbitrary-tailwind` | Biome plugin `biome/plugins/no-arbitrary-tailwind.grit` | typescript/libraries/styling.md › Design tokens over arbitrary values |
| `plugin/no-skipped-tests` | Biome plugin `biome/plugins/no-skipped-tests.grit` | typescript/libraries/testing.md › Agent-enforced |
| `agent/no-unchecked-cast` | ESLint rule in `rules/` | core.md › Type-safety first<br>typescript/README.md › Type-safety: strict and no holes |
| `agent/no-shared-mutation` | ESLint rule in `rules/` | core.md › Minimal mutation<br>typescript/README.md › Immutability constructs |
| `agent/hoist-pure-helpers` | ESLint rule in `rules/` | typescript/libraries/react.md › Hoist static values and pure functions out of the body (Default) |
| `agent/no-foreign-testid` | ESLint rule in `rules/` | typescript/libraries/testing.md › Test from the user's perspective |
| `testing-library/prefer-user-event` | ESLint rule of eslint-plugin-testing-library | typescript/libraries/testing.md › Test from the user's perspective |
| `@typescript-eslint/naming-convention` | ESLint rule of typescript-eslint | typescript/README.md › Naming conventions |
| `@eslint-react/no-leaked-conditional-rendering` | ESLint rule of @eslint-react/eslint-plugin | typescript/libraries/react.md › Pattern-match conditional rendering; no leaky `&&` (Default) |
| `@tanstack/query/prefer-query-options` | ESLint rule of @tanstack/eslint-plugin-query | typescript/libraries/tanstack-query.md › Define data as query-options factories, not custom hook wrappers |
| `agent/must-use-result` | ESLint rule in `rules/` | core.md › Errors as values<br>typescript/README.md › Errors as values: neverthrow<br>typescript/libraries/neverthrow.md › Always handle both ok and err |
| `agent/no-number-on-bigint` | ESLint rule in `rules/` | typescript/libraries/web3.md › Use BigInt for every blockchain numeric value |
| `agent/icon-size-classes` | ESLint rule in `rules/` | typescript/libraries/styling.md › Icon sizing through size utilities |
| `testing-library/prefer-find-by` | ESLint rule of eslint-plugin-testing-library | typescript/libraries/testing.md › Test from the user's perspective |
| `text/no-a11y-suppression` | Text check in `src/text.ts` | typescript/libraries/react.md › Build accessible, semantic, keyboard-operable UI (Default) |
| `text/eslint-disable-reason` | Text check in `src/text.ts` | typescript/automated-rules.md › suppression-with-reason |
| `text/no-emoji-in-comments` | Text check in `src/text.ts` | typescript/README.md › No emojis in code, comments or logs |
| `tsc/noUncheckedIndexedAccess` | Compiler flag | typescript/README.md › Type-safety: strict and no holes |
<!-- agent-lint:rules:end -->
