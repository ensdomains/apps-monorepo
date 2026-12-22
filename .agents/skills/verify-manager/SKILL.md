---
name: verify-manager
description: Launch and drive the ENS Manager web app (apps/manager, a TanStack Start app on a Cloudflare Worker, served by vite dev) in an isolated local instance, and prove its behavior in a real headless browser, through a script the agent writes for its change, with screenshots, an ARIA snapshot, a trace, a video and a GIF. Use when a change touches apps/manager, when asked to run the Manager, or to check name search, registration, renewal, profiles or the dashboard end to end.
---

# Verify the Manager

Start `apps/manager` with `vite dev` in development mode. Use the default Sepolia connection for visitor checks. For wallet checks, start a private Sepolia fork with `launch --stack` and use the test wallet with `drive --wallet`.

The skill ships no ready-made browser scripts. Every time, you write the drive script for the change you are checking, from the feature map and the contract under Drive, and run it with `drive`.

Use Node 24, lsof, ps, git, and the dependencies installed at the repository root and in `e2e/`. Playwright needs Chromium and ffmpeg in its default browser cache (`~/Library/Caches/ms-playwright` on macOS, `~/.cache/ms-playwright` on Linux). A full ffmpeg on `PATH` adds a GIF. The default launch needs HTTPS access to Sepolia. Only `--stack` needs Docker. See [Run a private test chain](../verify-chain/SKILL.md) for its images and fork source.

Paths below start at the repository root. The script works from any directory. The skill has only been verified on macOS. Linux checks still need to cover `ps -A -o`, `lsof -g`, the `/proc` port range, the browser cache path, and the TanStack Router temp folder.

Read `.agents/skills/verify-manager/features/README.md` before writing your script. Each feature file there maps one feature: routes, stable handles, expected behaviour, known defects and what proof looks like.

Terms:

- Instance: one running dev server with its own slot, cache and state.
- Slot: a block of five ports, numbered 0 to 9.
- The [launcher](scripts/verify-manager) stores state in `$TMPDIR/verify-manager/`, falling back to `$HOME/.local/state/verify-manager/` when `TMPDIR` is unset or empty. `VERIFY_MANAGER_STATE_ROOT` overrides both. The folder holds `slots/<k>/`, `instances/<id>/` (`meta.json`, `server.log`) and `cache/<worktree-key>/slot-<k>/`.
- SSR marker: the text `placeholder=".eth"` in the server-rendered HTML of `/` (the landing input).
- Drive script: the `.mjs` file you write for the change you are checking; `drive` runs it in the browser.
- Evidence folder: `.verify/manager/` in the worktree.

## Launch

```
.agents/skills/verify-manager/scripts/verify-manager launch [--slot 0-9] [--mode development] [--stack]
```

- `launch` claims a port slot, starts `vite dev` in its own process group, waits until `GET /` returns 200 with the SSR marker, then, as an internal part of launch, loads `/` once in headless Chromium and waits for the landing input to be visible, enabled and hydrated. Ready means this warm-up passed. Its video and report are in `.verify/manager/logs/<instance-id>-warmup/`. It proves only that the app came up, never your change.
- Output: instance id, slot, URL (`http://127.0.0.1:<port>`), process group id, evidence folder, and the exact doctor, drive and stop commands. Keep the instance id; `drive` and `stop` require `--instance <id>`.
- Allow up to 240 seconds for HTTP readiness, 180 seconds for warm-up, and 60 seconds to finish. A private fork starts before these checks. With `--stack`, a start took about 5 minutes in one measured run and can take up to about 36 minutes before it fails. Run it in the background. If the launch was killed, run `list`, then `stop --instance <id>`.
- If launch fails, it checks server ownership as `stop` does before sending a signal. It stops the server and removes the fork before releasing the slot. If cleanup fails, retry the printed `stop` command with the same instance.
- Only `--mode development` is supported. The first launch of a slot runs longer; later launches reuse the slot's cache.
- Before starting, launch compares the `cloudflare(...)` call in `apps/manager/vite.config.ts` with the options the wrapper config reproduces and stops with a message when they differ.

### Private fork

Use `--stack` for a plain test wallet (EOA). The instance gets its own Anvil fork and bigname indexer. Anvil reads upstream Sepolia state. Manager uses the local RPC and indexer. The browser can reach only those services and the local app. It loads no web fonts, so icons show as words such as "dashboard" in screenshots and recordings; this is not a defect of the app. The stack omits backend sign-in, smart accounts, cross-chain payments, the bundler, the paymaster, and the orchestrator.

If the pinned bigname image is missing, launch stops. Ask before running the [image builder](../verify-chain/scripts/build-bigname-image.mjs). It can download source and build dependencies. Retry launch after the build finishes.

### Port slots

Slot k (0 to 9) owns ports `26550 + 5k` to `26554 + 5k`. Every port the skill picks is in 26550 to 26599.

| Port | Use |
| --- | --- |
| `26550 + 5k` | Vite HTTP and HMR: the app, `http://127.0.0.1:<port>` |
| `+1` | Anvil RPC with `--stack` |
| `+2` | bigname API with `--stack` |
| `+3` and `+4` | reserved |

- The slot lock is the folder `<state root>/slots/<k>` with an `owner` file naming the process and instance. Launch skips busy ports and reclaims a stale lock under `slots/<k>.reclaim`. A slot with a chain manifest stays locked until `stop` removes the fork.
- Each dev server opens three loopback sockets on OS-picked ports (one node socket, two workerd sockets, all `127.0.0.1`, in the OS ephemeral range). Doctor lists them as `os-picked`. The range comes from `sysctl net.inet.ip.portrange.first` and `.last` on macOS (49152 to 65535) and from `/proc/sys/net/ipv4/ip_local_port_range` on Linux (unverified on Linux).
- Several instances run at once, in this worktree and in others. Each has its own slot, Vite cache, `HOME`, Wrangler and Miniflare caches, Miniflare dev registry, persisted Wrangler state, Node compile cache and TanStack Router temp folder (`.verify/manager/tsr-tmp/slot-<k>/`).

### State

- Caches are reused by the next launch on the same slot and are never deleted by the skill.
- The server inherits only `PATH`, `TMPDIR`, user, shell and locale settings, and proxy and certificate settings. Launch sets `HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME` and `XDG_DATA_HOME` inside the slot cache. It also sets `TZ=UTC`, `BROWSER=none`, `DO_NOT_TRACK=1`, `WRANGLER_*`, `MINIFLARE_*`, `NODE_COMPILE_CACHE`, `TSR_TMP_DIR` and `VERIFY_MANAGER_*`. For `--stack`, [the launcher](scripts/util.mjs) also sets the local endpoints, network and wallet options.
- The server runs as `<node> apps/manager/node_modules/vite/bin/vite.js dev --config scripts/vite.verify.config.mjs --configLoader native --port <port> --strictPort --host 127.0.0.1 --mode development`.
- The Vite config `scripts/vite.verify.config.mjs` calls the base `apps/manager/vite.config.ts`, replaces the Cloudflare plugin in its original position with one that has the inspector off and persisted state inside the cache, and sets the cache directory. `--configLoader native` writes no bundled copy. The wrapper imports `@cloudflare/vite-plugin` by its path under `apps/manager/node_modules`.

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

You write the drive script for your own change, every time. The skill has no script to run or to copy. Read the feature file for what your change touches, write the script, then run it.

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

## Helpers

| File | Use |
| --- | --- |
| `scripts/verify-manager` | the CLI: `launch`, `doctor`, `drive`, `stop`, `list`, `help` |
| `scripts/drive.mjs` | Playwright runner behind `drive` and the launch warm-up; makes the GIF |
| `scripts/stack.mjs` | Checks the private fork, restricts browser requests, and connects the test wallet |
| `scripts/wallet-guards.mjs` | Refuses raw transactions and requires one pending transaction before approval |
| `scripts/warmup.mjs` | the warm-up page load inside `launch` (not a drive script; do not drive it) |
| `scripts/vite.verify.config.mjs` | Vite config used by `launch` (do not run directly) |
| `scripts/util.mjs` | node helpers the CLI calls (JSON, detached spawn, group signal, HTTP check, config drift check) |
| `features/` | feature map: one file per feature |

Constraints that bite:

- Never add a drive script to the skill folder; it holds the map and the harness only.
- After changing a script of this skill or of verify-chain, run `node --test .agents/skills/verify-manager/scripts/*.test.mjs .agents/skills/verify-chain/scripts/*.test.mjs` from the repository root. Several cases start headless Chromium.
- Call tools by path; do not run `pnpm`, `npx` or `playwright install` for this skill. Vite loads env files itself; do not source an `.env` file into a shell.
- Never use port 3000, 9229 or any fixed port. Never start a second dev server on a slot's app port.
- Vite's dev server can rewrite `apps/manager/src/routeTree.gen.ts`. Check `git --no-optional-locks status` after a run.
- Dev pages log a React hydration mismatch error and TanStack Router warnings to `console.log`; they are not failures. The ARIA snapshot includes the dev-only "Open TanStack Router Devtools" button.
- Use a connected test wallet for `/dashboard` and transactions. Never connect a personal wallet.
- A running instance does not pick up a change to `apps/manager/vite.config.ts`, and `doctor` does not notice it. Stop it and launch again.
- If `apps/manager/vite.config.ts` changes its `cloudflare(...)` call, update `scripts/vite.verify.config.mjs` and `EXPECTED_CLOUDFLARE_OPTIONS` in `scripts/util.mjs`.
