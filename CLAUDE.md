# ENS Apps Monorepo

pnpm monorepo: apps in `apps/`, shared code in `packages/` (used by every app), workers in `workers/`.

## ENS Labs wiki
- Expected as a local clone at `~/ens/ens-labs-wiki`, where onboarding puts it. Another folder is fine where your own instructions name it.
- Check that the clone is there. If it is not, say so before anything else, then go on with the task without guessing what the wiki says. Tell the person how to fix it: clone it there, or, when it is somewhere else, run `mkdir -p ~/ens && ln -s <full path of your clone> ~/ens/ens-labs-wiki` once. Give this advice; do not create the link yourself. Onboarding is described in `operations/agent-onboarding.md` of the `ensdomains/ens-labs-wiki` repository.
- Do not load the wiki. Open only the pages that a rule, a skill or the task refers to, by their path in the clone.
- For how ENS works (the protocol, the apps, the services), look in the wiki: open `INDEX.md`, then only the pages you need, usually under `knowledge/`.

## Start a ticket
- Read skill `pr-workflow` before locating code or creating a branch.
- At session start, record `git rev-parse HEAD` as the session base unless the prompt supplies another commit; do not infer it from `origin/main`.
- If already on a ticket branch, keep it; if on `main` or detached, create `linear/<ticket-id>` before the first edit.
- Product map: Manager → `apps/manager`, Explorer/Portal → `apps/portal`, API Worker → `workers/api-worker`. The ens.domains Website or Public Website is outside this repo in `ensdomains/ensdomains-landing`. Treat the ticket's Project and labels as scope signals before searching. Explicit requested scope wins over labels; an app cited as an example does not expand the scope by itself.
- If the cited file or service is absent after one repo search, do not guess a similar feature. Report that the ticket belongs elsewhere and name the likely repository if you can verify it.
- If a ticket is marked Needs Design, lacks a desired outcome, or depends on code that is absent from the session's starting base, verify that once and stop for a decision. Do not invent the design or prerequisite, and do not change the supplied base without approval.

## Commands (run from the app or package directory)
- Typecheck: `(cd apps/<app> && pnpm typecheck)` in the app you changed or the app CI reported. The repo root has no `typecheck` script. Never run `pnpm typecheck` there, and do not probe the root first when re-checking CI. Never `npx tsc`, `pnpx tsc`, `pnpm exec tsc`, or `node_modules/.bin/tsc`.
- Tests: `pnpm exec vitest run --maxWorkers=4 <paths>`. Only the files your change affects; never the full suite.
- Changed `packages/`? Also typecheck what changed since `origin/main`, and its dependents: `pnpm --filter "...[origin/main]" --filter "!{.}" typecheck`. The root package has no `typecheck` script; the `!{.}` filter is what CI uses.

## Where logic goes (the rule most often missed)
- Business logic is a pure function: plain inputs in, a value or `Result` out. No React, IO, globals, storage or clock.
- Components render and forward events. Hooks only wire framework APIs (wagmi, TanStack Query, XState, DOM) to those functions.
- Services, actors and handlers: read, call the pure function, write. Pass clients in as parameters.
- If a test needs `vi.mock` to reach a decision, extract the decision into a pure function and test it directly.
- Touching logic tangled with IO: extract only the part you change. Don't restructure in a fix or feature PR.

## Must
In new or changed code: no `any` (use `unknown`), no `!`, no mutating data you did not create (inputs, shared or cached state), `bigint` for on-chain values, no `Result` mixed with try/catch or unwrapped by throwing, no `useEffect` for fetching or chaining transactions, no viem clients in components. Existing violations are not precedent; do not clean up untouched lines in the same PR.

## Regressions
- Existing tests are the spec. If one fails, fix the code. Add a case; do not replace or delete an existing one. Change an assertion only when the task changes that behaviour, and list it inside the PR's `## Regression check`.
- Any runtime behaviour change must add or update focused tests next to the code and run `pnpm exec vitest run --maxWorkers=4 <paths>` before committing. Read skill `writing-tests` before writing those tests. Do this even when the ticket never mentions tests.
- Styling-only class changes are the exception: do not add a class-string test. Run existing focused tests and verify the screen instead. Interaction, accessibility or conditional-rendering changes still need a test.
- Never get green by skipping, loosening or deleting tests, raising timeouts, or adding `biome-ignore`, `@ts-expect-error`, `as unknown as` or `!`.
- A bug fix starts with a test that fails on the unfixed code.
- Before changing an export, default, query key, error shape or global CSS, `git grep -n <name>` every caller. Add an option instead of changing a default.
- Read `git blame` before removing a guard, fallback or odd branch. Keep invariant comments or explain in the PR.
- Keep the diff to the task: no drive-by refactors, renames, moves or reformatting. Report other bugs instead of fixing them.
- For UI changes, check the screen in the running app at desktop and mobile width. Use the root README for local ports and network setup (dev defaults to Sepolia). Prefer screenshots under `/tmp`; if the browser tool only permits repo-local output, use ignored `.playwright-mcp/` and delete it before committing. For wallet- or auth-gated states, reuse the relevant `e2e/` fixture when practical; if the state still cannot be reached, report the exact blocker instead of guessing.
- Never rebase, reset, or rebuild the branch onto a different base to satisfy a hook. If a hook flags files you did not touch, say so and continue.

## More context, load when relevant
- Style rules: `STYLEGUIDE.md` (long; open only the section you need). Logic and hooks: Core Principles, Business Logic Extraction. Growing module: Managing Growing Complexity. Components: React Patterns, Component Composition. Errors: Error Handling with neverthrow. Queries: Data Fetching with TanStack Query. Transactions: State Management, Web3 & Blockchain Patterns. Styling: Styling with Tailwind CSS, Accessibility. Tests: Testing Strategy.
- Writing or editing tests: skill `writing-tests`.
- Opening a PR or working from a Linear ticket: skill `pr-workflow` (app scope, tests, PR body sections).
- `packages/transaction-manager/`: read its `AGENTS.md` first. Codex and pi do not load that nested file when the session started here.
- Registration intent fails simulation: skill `debug-hca-intent`.
- Checking Manager or Explorer in a browser: `verify-manager` or `verify-explorer`. Use Sepolia only, with a private fork for transactions.
- Registration or renewal pricing: `apps/manager/src/features/register-v2/workflow/pricing/BEHAVIOUR.md` and `apps/manager/src/features/renew/workflow/pricing/BEHAVIOUR.md`.
- Registry upgrade, the pending-upgrade gates on subname creation and roles, and the registry repair planner: `apps/portal/src/features/registry/BEHAVIOUR.md`.
