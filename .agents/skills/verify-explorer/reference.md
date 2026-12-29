# Explorer browser reference

## Shared-machine rules

- Every port this skill picks is inside `VERIFY_EXPLORER_PORTS` (default `26600-26649`): one port per dev or preview run, three per stack run (the app, Anvil, the bigname API). The other listeners of a preview take OS-picked loopback ports. Start servers only with `launch.sh`.
- Runs are isolated: each has its own port, its own slot (Vite cache, HOME, XDG folders, build output, Worker root) and no persisted Worker state. A stack run also has its own Compose project, network and volumes. Several runs of any mode can run at once from one checkout.
- Use the local Docker engine for stack mode. Never prune or remove other projects, images or volumes.
- Write only inside the checkout and the system temp folder. Run state goes to `VERIFY_EXPLORER_HOME` (default `/tmp/verify-explorer`). Never install packages or browsers or download tools.
- If images are missing, stop. Ask the Docker engine owner to pull missing shared images. Explain the [bigname build](#the-bigname-image) downloads, time and disk use before running the builder, and run it only at the owner's explicit request. Retry launch after setup.
- Stop only your own sessions with `pnpm verify stop <session>`. Keep evidence and reusable caches. Never print the upstream URL or copy raw Docker output into evidence.
- Never print environment variables. Never read untracked `.env` files or the build's `dist/portal_app/.dev.vars`.
- Never click `Yes, happy to help` on the analytics consent banner. `No thanks` is allowed when the banner covers a control.
- Drive only a run this skill launched, and only after its doctor passed.
- Send ad hoc requests only to this run's loopback listeners.

## Stack mode

`pnpm verify explorer start --fork` reserves three ports: Explorer, Anvil and the bigname API. For a fork without a browser or app, use `.agents/skills/verify-explorer/scripts/launch.sh stack --no-app`.

- Both launchers use [the shared fork runtime](../../../e2e/infra/runtime/fork.ts) and `docker-compose.verify.yml` with a private project per session. The shared E2E stack stays untouched.
- On Linux the stack mounts installed `anvil` and `cast` read-only in the bigname image. Use Foundry 1.9.0. Other hosts or missing tools use the pinned Foundry image.
- Anvil mines 64 blocks. Accounts 0–3 receive 10,000 ETH each, and account 0 receives 10,000 USDC and DAI. See `evidence/stack/wallet-accounts.txt`.
- Startup waits for bigname to reach the chain head, then points the app at the session's local RPC and indexer. Allow several minutes on a cold fork.

### The bigname image

The stack sets `BIGNAME_DEV_ALLOW_SEPOLIA_START=1` so the runner can start above block zero on the Sepolia fork. If launch reports a missing bigname image, explain the costs below to the engine owner before they decide whether to build it.

Use these measurements from one machine as planning estimates. Time and disk use vary with the hardware, network and cache.

- A cold build fetches the pinned source, downloads Rust and Ubuntu base images and compiles bigname. The build took “7 min 31 s”. Starting the stack took “about 5 more minutes”.
- Docker kept a “276 MB” image and “about 5.4 GB” of build cache. The default temporary folder `/tmp/verify-explorer` held “213 MB after about 10 runs”. Cleanup keeps the run folders, evidence and reusable slots. The skill never prunes Docker images or build cache.

Run this command from the repository root only if the engine owner explicitly asks you to build the image.

```bash
.agents/skills/verify-explorer/scripts/build-bigname-image.sh
```

- The builder checks out `VE_BIGNAME_COMMIT` from [the stack library](scripts/stack-lib.sh) in a temporary clone. It reads bigname’s public GitHub repository by default. Set `VERIFY_EXPLORER_BIGNAME_SOURCE` to use another Git address or a local clone. The builder verifies the full commit before running `docker build` on the current engine. It removes its temporary clone when it finishes.
- Before tagging the image, the builder tries a Sepolia start above block zero without a network or database. The runner must refuse with `Sepolia intake must start at block zero` by default and warn `dev_sepolia_start_allowed` with the switch set to `1`. The work folder’s `switch-off.txt` records the end of each run.
- The builder prints `IMAGE=bigname:verify-explorer-<first 12 characters of the commit>` last. The builder and launcher reuse that tag only when the full commit label matches and no other bigname build labels are present.
- When updating `VE_BIGNAME_COMMIT`, check that the manifests cover the ENSv2 deployment used by `e2e/infra/fork-block` and ensjs. Verify the new image on a fresh fork.
- The shared stack takes this image too: `BIGNAME_IMAGE=<tag> bash e2e/infra/scripts/start-local-env.sh`.

### Limits

- A rewind (`evm_revert`) of more than 32 blocks stops bigname's runner while its `/v1/status` still says ready, with a frozen `indexed_block`. `doctor.sh` reports it from the runner's log and names the container; `docker restart <that container>` brings it back once the head has passed the block it had indexed. A rewind of 30 blocks was survived on 2026-12-15; the shared stack's limit is 1,024 blocks.
- Names from before the ENSv2 indexing start are missing or incomplete in bigname. A run creates its own names.
- A wait on `indexed_block >= head` returns at once after a rewind, because `indexed_block` still sits above the new head until bigname sees a new block.
- Only Anvil and bigname run. Pages that need the bundler, the paymaster, the orchestrator, the metadata service or an L2 fork are not covered.
- Memory per stack run on 2026-12-15 (peaks): Anvil about 1.6 GB, Postgres about 1.4 GB, the runner about 0.85 GB, the rest under 0.3 GB each.

### Tools for a stack run

```bash
.agents/skills/verify-explorer/scripts/stack.sh "$RUN_DIR" status
.agents/skills/verify-explorer/scripts/stack.sh "$RUN_DIR" cast <cast arguments>
.agents/skills/verify-explorer/scripts/stack.sh "$RUN_DIR" api /v1/names/<name>
```

- `status`: Anvil's head, safe and finalized blocks; bigname's `indexed_block` and status; the runner's state and its terminal errors.
- `cast`: Foundry's `cast` inside the run's Anvil container, against that Anvil (`cast call`, `cast send --unlocked --from <account>`, `cast rpc`, `cast keccak`, `cast block`).
- `api`: a GET on the run's bigname API.
- `cast` and `api` keep their output in `evidence/chain/<time>-<command>.txt` and print `STACK_EVIDENCE=<file>` last. Exit 0 when the call succeeded.
- For ad hoc requests to Anvil or bigname, use loopback and the corresponding port from `run.json` (`stack.anvilPort` or `stack.apiPort`).

## Doctor

```bash
.agents/skills/verify-explorer/scripts/doctor.sh "$RUN_DIR"
.agents/skills/verify-explorer/scripts/doctor.sh "$RUN_DIR" --quick
```

The shared Node runtime checks the run directory, claims, Vite process group, loopback listeners and home page. Preview also checks the build fingerprint and Open Graph response. Stack mode verifies Docker ownership, the Anvil and API port bindings, Sepolia and bigname catch-up. Use `stack.sh "$RUN_DIR" status` for detailed head, finality and runner diagnostics.

The default doctor runs a desktop browser smoke check. `--quick` skips the browser. Reports go to `evidence/doctor-<time>.txt`. A failed check exits nonzero.

## Drive (pages)

1. Launch a run and keep `RUN_DIR` (see [Launch](SKILL.md#launch)).
2. Read `features/README.md` and the feature file of the area you changed. For a page the map does not cover, or one your change alters, take a snapshot of it first:

   ```bash
   node .agents/skills/verify-explorer/scripts/drive.mjs --run "$RUN_DIR" --script .agents/skills/verify-explorer/scripts/snapshot.mjs --path /tld/eth --viewport both
   ```

   Each `EVIDENCE=` folder holds `01-open-<path>.png` and `01-open-<path>.aria.yml` (here `01-open-tld-eth.aria.yml`), the video, and notes in `SUMMARY.md` with the title, the `h1` and the final URL. Read both `.aria.yml` files and turn each line you need into a role and an accessible name: `- link "eth"` becomes `getByRole('link', { name: 'eth', exact: true })`. A name listed more than once needs a region scope. The mobile snapshot has no sidebar links while the sheet is closed.
3. Write your script with the run's evidence, as `$RUN_DIR/evidence/scripts/<name>.mjs` (create the folder), or in a temporary folder. Never in the skill folder: `drive.mjs` refuses a script there. Name it for what it checks; its evidence folders take that name. Follow the script contract below.
4. Drive it at both viewports:

   ```bash
   node .agents/skills/verify-explorer/scripts/drive.mjs --run "$RUN_DIR" --script "$RUN_DIR/evidence/scripts/<name>.mjs" --viewport both
   ```

5. Read each viewport's `SUMMARY.md`, any `-failure.png`, `console.jsonl` and `network.jsonl`, then report (see Evidence).

```bash
node .agents/skills/verify-explorer/scripts/drive.mjs --run "$RUN_DIR" --script <path> [--viewport desktop|mobile|both] [--path /url/path] [--label text] [--trace] [--allow-third-party] [--wallet]
```

- `--script` accepts an absolute path or one relative to the current folder. The evidence folder takes the script's base name. Inside the skill folder, only `scripts/snapshot.mjs` and the doctor's `scripts/doctor-smoke.mjs` are allowed.
- `--path /tld/eth` reaches the script as `path` in its argument (`null` without it). `snapshot.mjs` needs it.
- `--wallet` requires a stack run with an app server. On dev and preview it exits 2. It injects `@ensdomains/headless-web3-provider` before each viewport's first navigation, using the [browser tests' wallet](../../../e2e/fixtures/playwright.portal.fixture.ts) with Anvil accounts 0 to 3. Connect `Headless Web3 Provider` in the app and approve each request in your script. The wallet signs only on the run's own Anvil.
- `--viewport` defaults to `both`: desktop 1280x800, then mobile 390x844 with touch. Each viewport gets a fresh Chromium context with locale `en-US` and timezone UTC.
- Third-party analytics and support hosts are blocked by default: `edge.ens.domains` (PostHog), `posthog.com`, `pulse.walletconnect.org`, `intercom.io`, `intercomcdn.com`, `intercomassets.com`, `intercom-attachments.com`, subdomains included. An unblocked home page load on 2026-12-09, before any consent, made one GET to `edge.ens.domains` under `/array/<project key>/` (PostHog remote config), one GET of the Intercom widget script from `widget.intercom.io`, and one POST to `pulse.walletconnect.org/e`. Runs with the block on also logged a blocked POST to `edge.ens.domains/flags/`. Each blocked request is logged in `network.jsonl` with `"blocked":true`. `--allow-third-party` turns the block off. The consent banner still appears with the block on.
- `--trace` also writes a Playwright `trace.zip`.
- `--label` and `--path` are recorded in `result.json` and `SUMMARY.md`; neither changes the folder name.
- For a `stack --no-app` run, relaunch without `--no-app` before driving pages. The driver checks the run status and requires a live server process that owns port `P`.
- Drives of different runs can run at the same time. The browser keeps the real HOME and the shared Playwright browser install; each drive gets its own Chromium context and evidence folder.
- Exit 0: the script passed at every viewport. Exit 1: it failed at a viewport. Exit 2: harness or run-health error.
- Prints `RESULT=pass|fail <script> <viewport>`, `ERROR=<first line>` on failure, and `EVIDENCE=<folder>` per viewport.

Per viewport it writes `evidence/drives/<UTC time>-<script>-<viewport>/`:

| File | Content |
|---|---|
| `video.webm` | video of the whole context, sized to the viewport |
| `wallet.jsonl` | with `--wallet`, each approval's time, request kind and outcome |
| `NN-<step>.png`, `NN-<step>.aria.yml` | screenshot and ARIA snapshot after each step |
| `NN-<step>-failure.png`, `NN-<step>-failure.aria.yml` | the same at the moment a step threw |
| `console.jsonl` | console messages and uncaught page errors (`"type":"pageerror"`) |
| `network.jsonl` | method, URL, status, resource type, failure text, blocked requests |
| `result.json` | script, feature, viewport, pass or fail, error, steps with artifact paths, notes, final URL, run mode, HEAD, video |
| `script.mjs` | copy of the script that ran |
| `trace.zip` | with `--trace` only |
| `SUMMARY.md` | the result, the video, and the list of artifacts |

### Script contract

Your script is an ES module with a `meta` export and a default export function:

```ts
export const meta: { title: string; feature?: string; failOnPageError?: boolean }
export default async function (context: {
  page: Page; expect: Expect; step: Step; note: Note
  baseURL: string; viewport: 'desktop' | 'mobile'; path: string | null
}): Promise<void>
// Step: (label: string, fn: () => Promise<T>) => Promise<T>    Note: (text: string) => void
```

What it receives:

- `page`: a Playwright page in a fresh browser context for this viewport, locale `en-US`, timezone UTC, action timeout 30 s, navigation timeout 60 s, third-party hosts blocked (see below).
- `expect`: `@playwright/test` `expect` with a 30 s timeout.
- `baseURL`: `http://localhost:<P>` of the run. Build every URL from it.
- `viewport`: `desktop` or `mobile`. The same script runs once per viewport; branch on it where the two render differently.
- `path`: the `--path` value, or `null`.
- On a stack run: `stack` (`{ rpcUrl, bignameUrl, chainId, project }`; `null` otherwise). With `--wallet`: `wallet` (the provider backend), `accounts` (the four addresses, account 0 first), `Web3RequestKind`, `connectWallet()` (the app's `Connect` button, `Headless Web3 Provider`, then the permission and account requests approved), `switchAccount(index)` (makes account `index` the wallet's first; call it after the first page load, before `connectWallet()`) and `approve(kind, timeoutMs)` (approves the next wallet request of that kind and waits until the wallet has sent it; default a transaction within 60 s; throws when none is sent in time). Without `--wallet` these are `null`, `[]`, and functions that throw.

`features/registration.md` and `features/edit-records.md` (stack runs, `--wallet`) are recipes like the other feature files: for each run you write your own script from the recipe, outside the skill folder.

What each helper does:

- `step(label, fn)` awaits `fn`, then saves `NN-<label>.png` and `NN-<label>.aria.yml` and returns what `fn` returned. When `fn` throws, it saves `NN-<label>-failure.png` and `-failure.aria.yml` and throws on, which ends the script as failed.
- Each screenshot captures only the current viewport. `toBeVisible()` can pass for a control below the fold, especially on mobile. Before the step ends, call `await target.scrollIntoViewIfNeeded()` and then `await expect(target).toBeInViewport()` on the control you want in the screenshot.
- `note(text)` records an observed value under the current step in `result.json` and `SUMMARY.md`.
- `meta.title` and `meta.feature` (a feature file name without `.md`) are copied into `result.json`.

The scenario passes when its default export resolves and, if `meta.failOnPageError` is true, the page raised no uncaught error. A failed assertion, locator timeout or other thrown error fails that viewport.

How to write it:

- One `step` per user action, each ending in an `expect` on the resulting state (URL, heading, row, message), not only on a page having loaded.
- Reach the change the way a user does (see Evidence).
- Locate by role and accessible name first, then visible English text. The app has no `data-testid` attributes.
- Scope a locator to its region when the same accessible name appears more than once: the main content (`page.getByRole('main')`) or a named dialog, such as the mobile sidebar sheet (`page.getByRole('dialog', { name: 'Sidebar' })`). The desktop sidebar has no landmark role; scoping to `main` leaves it out. The sidebar and the page often repeat link names: on `/tld/eth` at desktop, `eth` is a sidebar link (to `/tld/eth`) and a link in the history list (to `/eth`), so `page.getByRole('link', { name: 'eth', exact: true })` fails in strict mode.
- When Playwright reports that another element intercepts pointer events, the control is covered for a user too. Report it as a finding with the step's `-failure.png`. Never click through with `force: true` or `dispatchEvent`; drive the visible control a user would click instead. Observed on 2026-12-09: on `/tld/eth` the owner's `Wallet Address` icon link is covered at both viewports and the truncated address link next to it takes the click; on a name page the `Parent` chip did not take the click in a cold run.
- The script belongs to this check. It is not kept in the skill; a new page worth mapping gets a feature file (see `features/README.md`, Feature entry contract).

## Probe (Worker routes)

```bash
.agents/skills/verify-explorer/scripts/probe.sh "$RUN_DIR" <path> [--label text] [--accept html|any] [--expect-status N] [--expect-type type]
```

- Use a preview run. In a dev run every path returns the app HTML.
- Requests `http://localhost:P<path>`. `--accept html` sends a browser `Accept` header; `any` (the default) sends `*/*`.
- Writes `evidence/probes/<UTC time>-<label>/`: `request.txt`, `status.txt`, `response-headers.txt`, `body.<ext>` (`png`, `html`, `json`, `txt`, ... from the content type) and `summary.txt`. The label defaults to the path.
- The summary reports status, type, bytes, time and `cache-control`. For PNGs it adds dimensions (`file`). For HTML it adds `<title>`, `og:title`, `og:image`, `og:image:alt` and `og:description`.
- Exit 0: every expectation held. Exit 1: an expectation failed. Exit 2: bad usage, the run is not alive, or its port is outside `VERIFY_EXPLORER_PORTS` or not held by the run.
- `--expect-type image/png` matches a prefix of the content type.

## Evidence

- Cite the evidence folder and `video.webm` for each run. Review recordings for private information before sharing.
- Exercise the real user path: search, links, buttons and the sidebar, the way a user reaches the feature. No internal setters, test-only endpoints or storage edits. On a stack run, setting up the chain with `stack.sh cast` (a balance, a mined block) is allowed around a drive, never in place of the user action the feature is about.
- On a stack run, check a write on the chain (`stack.sh cast call`) and in bigname (`stack.sh api`) as well as on the page, and cite the `evidence/chain/` files.
- Capture the action and the resulting state: a step per user action, each with its screenshot and ARIA snapshot. Assert the end state (URL, heading, row, message), not only that a page loaded.
- Verify side effects alongside what is visible: for the Worker, the response headers and body files; for pages, `network.jsonl` and `console.jsonl`.
- Mocks only where a production boundary already isolates the external system. The default third-party block is the only one here; say so when a proof depends on analytics, Intercom or WalletConnect events and rerun with `--allow-third-party`.
- A failed step is a finding. Report the step, the error line and the failure screenshot. Never loosen the script to make it pass.
- Report which entry points of the feature map were driven and which were not.
- Once the pull request is open and contains the evidence for the change, you no longer need to keep the run's local evidence.

## Cleanup

```bash
.agents/skills/verify-explorer/scripts/cleanup.sh "$RUN_DIR"
.agents/skills/verify-explorer/scripts/cleanup.sh --all
```

- Stop the session you started. `pnpm verify stop <session>` and `cleanup.sh "$RUN_DIR"` use the same runtime.
- Cleanup verifies Vite ownership before signaling the process group. For forks it checks the recorded engine and run labels before removing Docker resources. A failure keeps the port claims for a retry.
- `--all` handles abandoned sessions from this checkout. It leaves live launchers, running servers and stack-only sessions alone.
- The run folder retains evidence and logs. Slot caches remain available for reuse.
