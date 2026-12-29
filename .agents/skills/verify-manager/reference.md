# Manager browser reference

Use Node 24, lsof, ps, git and the installed Playwright Chromium. A system ffmpeg enables GIFs. The launcher isolates each server and its caches in a port slot. Run `pnpm verify manager start --fork` for wallet checks.

### Private fork

Use `--stack` for a plain test wallet (EOA). The instance gets its own Anvil fork and bigname indexer. Anvil reads upstream Sepolia state. Manager uses the local RPC and indexer. The browser can reach only those services and the local app. It loads no web fonts, so icons show as words such as "dashboard" in screenshots and recordings; this is not a defect of the app. The stack omits backend sign-in, smart accounts, cross-chain payments, the bundler, the paymaster, and the orchestrator.

If the pinned bigname image is missing, launch stops. Ask before running the [image builder](../../../e2e/infra/runtime/build-bigname-image.ts). It can download source and build dependencies. Retry launch after the build finishes.

## Doctor

```
.agents/skills/verify-manager/scripts/verify-manager doctor [--instance <id>]
```

`doctor` prints `PASS`, `FAIL` and `INFO` lines without changing the instance. It exits 1 on any `FAIL` and 2 if it finds no instance. Omit `--instance` only when exactly one instance belongs to this worktree. Run it first whenever anything looks off.

- `meta.json` present and the app port equals the slot's port.
- The process group is alive and its leader is this worktree's wrapper-configured `vite` on that port.
- The app port listens on `127.0.0.1` and belongs to the group.
- Every TCP listener of the group (`lsof -nP -a -g <pgid> -iTCP -sTCP:LISTEN`): the app port, or `127.0.0.1` in the OS ephemeral range owned by `workerd` or `node`. A fixed port (such as 9229), a non-loopback address or another owner fails.
- `GET /` returns 200 with the SSR marker.
- For `--stack`, the instance still owns its slot, the fork and indexer are running, and bigname has indexed the chain head.
- `doctor` compares Git HEAD at launch with the current HEAD and counts changed or untracked files. A failed Git read produces a `FAIL`. `launch` and `drive` also require a readable HEAD.
- `doctor` reports the mode and network. For a visitor instance it reads only `VITE_ENS_NETWORK` in `.env`, `.env.local`, `.env.development` and `.env.development.local` of `apps/manager`, where the last value wins, and prints only a plain network name.

## Drive

```
.agents/skills/verify-manager/scripts/verify-manager drive <path to your script.mjs> --instance <id> [--wallet] [--viewport desktop|mobile] [--label <text>] [--consent pending] [--timeout <seconds>]
```

- Where the script lives: in the evidence folder, for example `.verify/manager/scripts/<feature-id>-<what it checks>.mjs`, or in a temporary folder. Never in the skill folder; `drive` refuses a path inside it. `drive` copies the script into the run folder as `script.mjs`.
- `--instance` (or `VERIFY_MANAGER_INSTANCE`) is required and must name an instance of this worktree.
- Run one drive at a time on an instance. When two registration or renewal pages load at once, the dev server can answer one with a 500. For two drives at once, launch a second instance.
- Viewports: `desktop` 1440x900; `mobile` 390x844 with touch and mobile emulation. Time zone UTC, locale en-US.
- The cookie `ens_analytics_consent=0` is set for the app origin and hides the analytics banner. `--consent pending` leaves it unset and shows the banner (role `region` named "Analytics consent", buttons "Yes, happy to help" and "No thanks").
- The browser is headless Chromium from `@playwright/test` 1.58.2, resolved from `e2e/package.json`, with video recording always on.
- `--timeout` bounds the whole run (default 300 s). On timeout, SIGINT or SIGTERM the runner still stops the trace into `trace.zip`, closes the context, moves the video to `video.webm` and writes the reports.
- Verdicts in `report.json`: `pass`, `fail` (a step or the script failed, the script ran no step, a promise it did not await was rejected, a check, step, request or timer of it was still running when it returned, or a listener or timer threw), `timeout`, `interrupted`, `error` (harness error, or no video). A run without a non-empty `video.webm` is never a pass.
- Exit codes: 0 pass; 1 script failed or timed out; 2 harness or usage error (unknown option, script missing or inside the skill folder, instance not running, video missing) and interruption by a signal.

### The script contract

Signature:

```
export default async ({ page, context, baseURL, step, expect, log, hydrated, accounts, connectWallet, switchAccount, pendingTransaction, approve }) => void
```

What the script receives:

- `page`: a Playwright `Page` in a fresh browser context, nothing loaded yet. Relative URLs in `page.goto` resolve against the instance.
- `context`: the Playwright `BrowserContext` of that page, with video, trace and the consent cookie already set.
- `baseURL`: the instance URL, `http://127.0.0.1:<port>`.
- `expect`: Playwright's `expect`, with its web-first assertions that wait and retry.
- `step(name, fn, options)`: runs `fn`, then saves a screenshot as `steps/NN-<name>.png` and records the step's time and pass or fail in the report. A failing step ends the script. With `{ soft: true }` a failure is recorded with its screenshot and the script goes on.
- `log(text)`: writes one line into the run's `console.log`.
- `hydrated(locator, { timeout })`: waits until React has hydrated the element (the element carries a `__reactProps` key; default timeout 60 s). Call it before typing into any input: React discards text typed into an element it has not hydrated.

### Test wallet

Use `--wallet` only with an instance you started with `launch --stack`. Without the flag, the script receives no wallet helpers. Every drive opens a fresh browser. Drives on the same instance share on-chain state.

1. Navigate to the entry page. The [Manager fixture](../../../e2e/fixtures/playwright.manager.fixture.ts) supplies the two test addresses in `accounts`. The first account is the default. To test the second account, call `await switchAccount(1)` before connecting.
2. Call `await connectWallet()` at the header or after opening the connect dialog. The [Manager connection helpers](../../../e2e/helpers/manager-auth.ts) select Headless Web3 Provider and dismiss the backend sign-in prompt.
3. Trigger a transaction through the UI. Call `await approve()` once per expected transaction. It waits up to 60 seconds for a request and checks that the fork still belongs to the run. It fails with the reason if the transaction fails. Use `pendingTransaction()` to check whether a transaction awaits approval. Never approve an unexpected request.
4. Assert the result in the UI and read it back. Approval alone proves no state change. Report flows that need a message signature or a missing service as blocked.

### Script rules

- Import no packages; use only what it receives.
- Do every check inside a `step`, so each check has its screenshot and its line in the report.
- Assert the outcome your change promises with `expect`, and after any input assert the value it took.
- Use accessible roles and names first, then placeholders, then `href` paths as handles; never CSS structure or DOM position.
- Wait for an element or a URL, never a fixed sleep.
- Put `await` before every `expect`, `step`, page call and helper. The runner fails a check left running and an `expect` on a promise. A page call without `await`, such as a last click, is caught only if it fails. The runner cannot see a promise used as a condition, such as `if (locator.isVisible())`.
- Never close `page` or `context`: the final screenshot and the trace need them.

What makes a run pass: the script returns without throwing, it ran at least one step, no step failed (soft steps included), no promise it left without `await` was rejected, no check, step, request or timer of it was still running when it returned, no listener or timer threw, the run finished within `--timeout`, and `video.webm` was written and is not empty. Anything else is `fail`, `timeout`, `interrupted` or `error`.

### Network checks

Start `page.waitForResponse` before the action, and await both in one `Promise.all`. Match the method, path and query, then assert the status, response data and visible result in the same step. For [dashboard search](../../../e2e/projects/manager/tests/dashboard-names.spec.ts), connect the first test account, open My Names and use the name it registered on the fork as a fresh search term (`name`).

```js
await step('Search my names', async () => {
  const search = page.getByPlaceholder('Search my names')
  await hydrated(search)
  const path = `/v1/addresses/${accounts[0].toLowerCase()}/names`
  const [response] = await Promise.all([
    page.waitForResponse((reply) => {
      const url = new URL(reply.url())
      return reply.request().method() === 'GET' &&
        url.pathname.toLowerCase() === path && url.searchParams.get('q') === name
    }, { timeout: 30_000 }),
    search.fill(name),
  ])
  await expect(search).toHaveValue(name)
  expect(response.ok()).toBe(true)
  const { data } = await response.json()
  expect(data.map((row) => row.name)).toContain(name)
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible({ timeout: 30_000 })
})
```

## Evidence

Evidence goes in `.verify/manager/` in the worktree. The [launcher](scripts/verify-manager) creates `.verify/.gitignore` with `*` if the file is missing.

- `runs/<UTC timestamp>-<script name>-<viewport>[-<label>]-s<slot>/` per drive: `report.json` and `report.md` (script, instance, URL, git HEAD, viewport, steps, verdict, error, GIF), `script.mjs` (a copy of the script that ran), `steps/NN-<slug>.png`, `final.png`, `final.aria.yml` (ARIA snapshot of the body), `trace.zip` (Playwright trace with screenshots and DOM snapshots), `video.webm`, `video.gif` (see below), `console.log` (console, page errors, the script's `log` lines) and `network.jsonl` (every response with status, failed requests). `console.log` and `network.jsonl` cut query strings and long token-like path segments from http, https, ws and wss URLs.
- `scripts/` holds the drive scripts you write, if you keep them here.
- GIF: after each drive whose video was written, `drive` makes `video.gif` beside `video.webm`, at 8 pictures a second and at most 960 pixels wide. It needs a full ffmpeg on `PATH` (`command -v ffmpeg`); the ffmpeg that comes with Playwright cannot write a GIF. GitHub takes a GIF of up to 10 MB in a pull request: a larger one is made again smaller (6 pictures a second and 720 pixels, then 5 and 540). The conversion has a time limit of 120 s; when it passes, `drive` ends its own ffmpeg and makes no GIF. An interrupted run gets no GIF. `report.json` (`gif`), `report.md` and the last line of `drive`'s output say whether a GIF was made, its size, and whether it was made smaller, or why there is none. Say the same in your report. The verdict never depends on the GIF.
- Keep `trace.zip` and all logs inside the team. The [recorder](scripts/drive.mjs) saves video, GIFs and screenshots without redaction. Before sharing any of them in a public pull request, watch each recording in full and inspect each screenshot for private details. Omit sensitive files or redact a copy and review the entire copy again. Share only files you have verified are safe.
- `logs/<instance-id>.server.log` (copied at stop) and `logs/<instance-id>-warmup/`.
- Keep the run's local evidence until a pull request is open and contains the evidence for the change. After that, keeping the local copies is optional. [`stop` and launch cleanup](scripts/verify-manager) leave the evidence in place.
- Proof standards:
  - Exercise the real user path in the browser (search, click, read the page), never an internal setter or a test-only endpoint.
  - Capture the action and the resulting state, not only the final screen.
  - Assert the final URL after redirects. Use [network checks](#network-checks) for response data. The [runner](scripts/drive.mjs) records status and redacted URLs in `network.jsonl` without response bodies.
  - Use mocks only where a production boundary already isolates the external system.
  - Use `--label <sub-feature-id>-from-<entry-point>`, for example `--label profile-name-from-landing`. Use lowercase letters and digits with single hyphens between words. Stay within 60 characters so the [run folder](scripts/drive.mjs) retains the label in full.
  - Read `report.json` for the verdict and open `final.png`.
  - Report an unreachable path with the command tried and the unmet precondition.
  - Never report a skipped entry point as verified through another.
- The video of a failed, timed-out or interrupted run stays next to its report.
- The default visitor run reads Sepolia and may reach PostHog and WalletConnect services. Use a private fork for every transaction.

## Cleanup

```
.agents/skills/verify-manager/scripts/verify-manager stop --instance <id>
.agents/skills/verify-manager/scripts/verify-manager list
```

- `stop` requires `--instance` (or `VERIFY_MANAGER_INSTANCE`) and an instance of this worktree. It prints every group member's command line. A group with a live leader proceeds only when the leader is this worktree's wrapper-configured `vite` on the instance's port. A group whose leader is gone proceeds only when every member's command line contains this worktree's absolute path. It sends SIGTERM to the process group, waits up to 15 s, sends SIGKILL to the group only if members remain, confirms the group is empty and the port is free, copies `server.log` into `.verify/manager/logs/`, removes the instance's state files with `rm` and `rmdir`, and releases the slot when the slot's owner file names this instance. When the owner file names another instance, stop skips the port check and the release and says so.
- `list` prints every instance under the state root (id, slot, port, process group, alive, started, worktree). Stop only instances whose worktree is this one.
- For a private fork, `stop` removes the instance's chain and indexer before it releases the slot. Use the same worktree and state root for cleanup.
- Stop after every failed iteration. Never kill by process name; never signal a process group the skill did not start.
- Cleanup never deletes anything in `.verify/` and never deletes the caches.
