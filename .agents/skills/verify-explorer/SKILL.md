---
name: verify-explorer
description: Launch, drive and prove the ENS Explorer (apps/portal) on Sepolia. Drives its pages in headless Chromium with a script the agent writes for its own change, keeping a video and a GIF of every browser run, screenshots and ARIA snapshots, and probes its Cloudflare Worker routes (link preview images and the meta tags injected into page HTML). Its stack mode starts a run's own copy of the e2e stack (Anvil forking Sepolia, and bigname) and drives the wallet-gated pages with the browser tests' headless wallet. Use for a runtime check of an apps/portal change, or when asked to run, screenshot or verify the Explorer.
---

# Verify the Explorer (apps/portal)

You write the browser script for the change you are checking, every time. The skill has no ready-made scenario to run or copy: it launches the app, checks its health, runs your script with video, GIF, screenshots and logs, and cleans up.

Scripts live in `.agents/skills/verify-explorer/scripts/` (`.claude/skills/verify-explorer` links to the same folder). Run them from the repository root. Every run gets its own run folder; its `evidence/` folder survives cleanup. The feature map in `features/` says where each feature lives, how to reach it, its stable handles and what proof looks like.

## Shared-machine rules

- Every port this skill picks is inside `VERIFY_EXPLORER_PORTS` (default `26600-26649`): one port per dev or preview run, three per stack run (the app, Anvil, the bigname API). The other listeners of a preview take OS-picked loopback ports. Start servers only with `launch.sh`.
- Runs are isolated: each has its own port, its own slot (Vite cache, HOME, XDG folders, build output, Worker root) and no persisted Worker state. A stack run also has its own Compose project, network and volumes. Several runs of any mode can run at once from one checkout.
- Docker only in stack mode, on the current Docker engine, whose name launch prints. Start, stop, change or remove only containers, volumes and networks of the run's own Compose project, and only through `launch.sh`, `stack.sh` and `cleanup.sh`, or the `docker restart` of the run's runner that the doctor names. Never prune, never remove by a pattern, never remove an image, never change an engine setting. The shared e2e stack (`pnpm e2e:infra:up`) and every other container on the engine stay untouched.
- Write only inside the checkout and the system temp folder. Run state goes to `VERIFY_EXPLORER_HOME` (default `/tmp/verify-explorer`). Never install packages or browsers or download tools. Use ffmpeg only if it is already on the PATH.
- If images are missing, stop. Only the Docker engine owner runs the launcher's `docker pull` commands for shared images. Explain the [bigname build](#the-bigname-image) downloads, time and disk use before running the builder, and run it only at the owner's explicit request. Retry launch after setup.
- Stop servers only with `cleanup.sh`. Never kill by process name. Before any manual kill, print `ps -o pid,ppid,command -p <pid>` and kill only a pid recorded in a run's `run.json`.
- Never delete a directory tree. Evidence and slot scratch stay. The exceptions are a stack run's copy of `e2e/infra`, which `cleanup.sh` removes file by file, and the bigname clone of `build-bigname-image.sh`, which it removes the same way when it ends.
- A stack run's copy of `e2e/infra` holds the stack's default upstream address, which carries a key. Never print it or copy it into evidence; the scripts filter it from everything they keep, and cleanup counts what reached the evidence.
- Never print environment variables. Never read untracked `.env` files or the build's `dist/portal_app/.dev.vars`.
- Never click `Yes, happy to help` on the analytics consent banner. `No thanks` is allowed when the banner covers a control.
- Drive only a run this skill launched, and only after its doctor passed.
- Send ad hoc requests only to this run's loopback listeners.

## Which mode to use

| | `dev` | `preview` | `stack` |
|---|---|---|---|
| Server | `vite` dev server | production build, served by the Worker in workerd (`vite preview` with the Cloudflare plugin) | `vite` dev server |
| Data | live Sepolia | live Sepolia | the run's own Anvil (a fork of Sepolia) and its own bigname |
| Pages | yes, with hot reload | yes | yes, with hot reload |
| Wallet-gated pages | no | no | yes, with `drive.mjs --wallet` |
| Worker routes (`/og/*.png`, injected meta tags, CSP header and meta tag) | no: `/og/*.png` returns the app HTML | yes | no |
| After a code change | reload the page | relaunch: the doctor reports `STALE` | reload the page |
| Launch to ready | seconds | seconds | about 5 minutes (measured 2026-12-15 on `origin/main`'s stack) |
| Instances per checkout | several, one port each | several, one port each | several, three ports and one Compose project each |

- Use `dev` for page changes.
- Use `preview` for changes to `apps/portal/src/worker.ts`, `apps/portal/src/worker/`, page titles, routes the Worker parses, the CSP, and for a final check that must match production.
- Use `stack` for pages that need a wallet or write to the chain, and for names a check creates itself.
- `dev` and `preview` use Sepolia (from the tracked `apps/portal/.env`) with live data from the public Sepolia RPC and `https://sepolia.api.bigname.sh`. Network access is required. `stack` reads Sepolia only through the copy's upstream for state at the fork block and the blocks bigname backfills.

## Launch

```bash
.agents/skills/verify-explorer/scripts/launch.sh dev
.agents/skills/verify-explorer/scripts/launch.sh preview
.agents/skills/verify-explorer/scripts/launch.sh stack
.agents/skills/verify-explorer/scripts/launch.sh stack --no-app
```

- Exit 0 means the doctor passed. Launch sends its progress and the doctor's report to stderr.
- With an app server, launch waits for a 200 on `/`, runs the full doctor (including a browser check), then prints `RUN_DIR=<path>` and `URL=http://localhost:<port>` on stdout. In stack mode the stack must be ready first.
- Use `stack --no-app` to check the chain and indexer with `stack.sh`. Launch still checks that Chromium is available. The doctor runs checks 1 and 9 to 14 without an app server or browser smoke test. Launch prints `RUN_DIR=`, `ANVIL=` and `BIGNAME=` on stdout. The run counts as live while the chain answers.
- Exit 1: the server, the stack or the doctor failed. Launch has already run `cleanup.sh` on its own run; stderr names `server.log`, `build.log`, the doctor log or the stack step that failed.
- Exit 2 means bad usage, no free port in `VERIFY_EXPLORER_PORTS` or a failed prerequisite check. Stack mode requires a running Docker engine, Compose 2.24.4 or newer, all required images and matching bigname labels. Nothing was started.
- To capture the run folder, use the assignment below. If launch fails, the assignment returns its exit status. The doctor's output still goes to the terminal. Add `2>launch.err` after `dev` to keep it in a file.

  ```sh
  RUN_DIR=$(
    launch_output=$(.agents/skills/verify-explorer/scripts/launch.sh dev) || exit "$?"
    printf '%s\n' "$launch_output" | sed -n 's/^RUN_DIR=//p'
  )
  ```
- On macOS `/tmp` is a link to `/private/tmp`, so with the default `VERIFY_EXPLORER_HOME` every printed path starts with `/private/tmp/verify-explorer/`. Both forms name the same folder.
- The server is detached into its own session and outlives the shell that launched it.
- To stop a launch before it is ready, send it SIGTERM: it then cleans its run up. A launch started in the background (`&`) from a script ignores SIGINT, as bash does for background jobs; measured on 2026-12-15.

For runs with an app server, launch follows these steps. [Stack mode](#stack-mode) adds the chain and indexer before the server starts.

1. Claims the first port inside `VERIFY_EXPLORER_PORTS` that has no listener and no live run, and the slot `slots/<P>/` that goes with it.
2. Records git HEAD, a fingerprint of the working tree and `git status --short` in the run folder.
3. Preview only: under a build lock, runs `vite build --outDir <slot>/dist --emptyOutDir`, then puts `apps/portal/.wrangler/` back as it was (the build always writes `.wrangler/deploy/config.json` there), then writes `<slot>/root/.wrangler/deploy/config.json` pointing at the slot's build. Parallel preview launches wait for each other's build only (about 4 to 6 s each).
4. Starts `./node_modules/.bin/vite` from `apps/portal` with `--config scripts/vite.verify.config.mjs`, bound to `127.0.0.1`, with `--strictPort`. The wrapper config sets the run's own Vite `cacheDir` (`<slot>/vite-cache`) for dev, build and preview; for build and preview, where the app config adds the Cloudflare plugin, it replaces it with one that has the inspector off and no persisted Worker state.
5. The build and the server run with `HOME=<slot>/home`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_DATA_HOME` and `XDG_STATE_HOME` in `<slot>/xdg/`, `WRANGLER_LOG_PATH=<run>/wrangler-logs`, `WRANGLER_SEND_METRICS=false` and an empty `MINIFLARE_REGISTRY_PATH` (no dev registry). `doctor.sh` and `drive.mjs` keep the real HOME.
6. Waits for a 200 on `/`, then runs the doctor.

Launch-to-ready, measured on 2026-12-09 from `run.json` (`serverReadyMs`, `readyMs`, `buildMs`), one launch at a time:

| Mode | Slot | Server answers `/` | Ready (doctor passed) | Build (part of the total) |
|---|---|---|---|---|
| dev | new slot (empty Vite cache) | 2.5 s | 7.7 s | none |
| dev | reused slot (warm Vite cache) | 1.9 s | 6.0 to 6.1 s | none |
| preview | new or reused slot | 5.9 to 6.5 s | 9.1 to 9.7 s | 3.7 to 4.3 s |

Two dev runs (one new slot, one reused) and one preview launched at the same moment: dev new slot 4.8 s and 10.4 s, dev reused slot 1.9 s and 6.7 s, preview 8.4 s and 11.8 s (build 4.6 s). A new slot costs about 1.6 s more on the first page load in dev, while Vite pre-bundles dependencies into `<slot>/vite-cache`.

A dev launch on a reused slot took "9.1 seconds" to become ready while other work ran on the host. Check `readyMs` in the run's `run.json` for the actual time.

The browser smoke takes about 4 to 5 s of the ready time. Launch waits up to 120 s for the server; each doctor HTTP check times out after 30 s.

Listeners per mode (`P` is the run's port; `E` is an OS-picked port at or above the OS ephemeral range start, 49152 on macOS):

| Mode | Process | Address | Role |
|---|---|---|---|
| dev | node (vite) | `127.0.0.1:P` | HTTP and HMR |
| preview | node (vite preview) | `127.0.0.1:P` | HTTP |
| preview | node (vite preview) | `127.0.0.1:E` | miniflare loopback |
| preview | workerd (child of vite) | `127.0.0.1:E` | workerd entry socket |

No inspector port (9229) and no dev registry sockets are opened.

Layout under `VERIFY_EXPLORER_HOME`:

```
runs/<UTC time>-<mode>-<P>-<launcher pid>/   readable by its owner only (umask 077)
  run.json                 mode, port, claims, slot, pid, workerdPids, head, fingerprint, coldViteCache, status, timings; stack.* in stack mode
  server.log  build.log    server output; build output (preview)
  wrangler-logs/           wrangler logs (preview)
  git-status-launch.txt    git-status-cleanup.txt  git-status-diff.txt
  stack/infra/             stack: the run's copy of e2e/infra (holds the upstream address; removed by cleanup, never evidence)
  stack/compose.override.yaml   stack: ports, network name and labels of the run
  evidence/                doctor reports, drives/, probes/; in stack mode also stack/ and chain/
slots/<P>/                 one per port, reused by the next run on that port
  claim                    the run holding the port (removed by cleanup)
  vite-cache/              Vite cacheDir (pre-bundled dependencies of dev)
  home/                    HOME of the build and the server
  xdg/                     XDG config, cache, data and state of the build and the server
  dist/                    preview build output, emptied by the next build in this slot
  root/.wrangler/deploy/config.json
```

Environment variables read by the scripts: `VERIFY_EXPLORER_PORTS` (`<low>-<high>`), `VERIFY_EXPLORER_HOME`. Stack mode also: `VERIFY_EXPLORER_STACK_TIMEOUT` (seconds bigname may take to reach the head, default 900), `VERIFY_EXPLORER_BIGNAME_SOURCE` (where `build-bigname-image.sh` takes bigname from), `SEPOLIA_FORK_URL` and `BIGNAME_UPSTREAM_RPC_URL` (the copy's upstreams, as in the shared stack).

## Stack mode

`launch.sh stack` starts a copy of the e2e stack for the run alone, then the dev server pointed at it. The shared stack (`e2e/infra`, `pnpm e2e:infra:up`) is not used and not changed.

What launch does, in order (progress lines on stderr, at least every 20 s while waiting):

1. Prints the Docker engine (`docker context <name>` or `DOCKER_HOST`), checks the Compose version and verifies the required images before claiming ports. For missing images, launch prints the owner's pull commands for shared images or the build command for bigname and exits. If the bigname labels conflict, ask the owner to check the tag.
2. Claims three ports of `VERIFY_EXPLORER_PORTS`: the app, Anvil and the bigname API.
3. Copies the tracked files of `e2e/infra` (as they are in the working tree; untracked files such as a local `.env` stay behind) to `stack/infra/` in the run folder, and changes two values there and nowhere else: Anvil's `--slots-in-an-epoch` from `1024` to `32` in `docker-compose.yml`, and the blocks mined at the start from `FINALITY_DEPTH=2048` to `64` in `scripts/start-local-env.sh`. When either line is not there exactly once, launch fails with a sentence that says the shared stack has moved on. The runner's own `ANVIL_SLOTS_IN_AN_EPOCH=1024` stays: with 32 its start would lie above the contracts of the 2026-12-07 Sepolia redeploy. `evidence/stack/copy-changes.diff` shows the two lines.
4. Names the Compose project `verify-explorer-<run id in lower case>` and writes `stack/compose.override.yaml`. Only Anvil and the bigname API publish ports, both on `127.0.0.1`. The network is `<project>_e2e` (the cache init joins `<project>_default`). Every service and project volume, including `<project>_anvil-fork-cache`, carries the label `verify-explorer.run=<run id>`. Launch rechecks the images in the rendered configuration (`evidence/stack/compose-summary.txt`). A missing image here triggers cleanup and exit 1. Filtered Compose output goes to `evidence/stack/compose-up.log`.
5. Starts `upstream-cache`, `anvil-cache-init` and `anvil` (Anvil forks through the cache, as `start-local-env.sh` does), waits until Anvil is healthy, then mines the copy's 64 blocks one second apart up to now.
6. Prepares the wallet's accounts as the browser tests' wallet fixture does: Anvil accounts 0 to 3 become plain accounts with 10,000 ETH each, and account 0 gets 10,000 USDC and DAI (`evidence/stack/wallet-accounts.txt`).
7. Starts `bigname-postgres`, `bigname-init`, `bigname-roles`, `bigname-rpc`, `bigname-runner` and `bigname-api`. Ready means bigname's `/v1/status` reports an `indexed_block` at the chain's head, within `VERIFY_EXPLORER_STACK_TIMEOUT`. Its `status` may read `degraded` while caught up; launch does not wait on it.
8. Unless you passed `--no-app`, starts the dev server with `VITE_RPC_URL` and `VITE_BIGNAME_API_URL` set to the run's Anvil and bigname, and the proxies pointed at the run's Anvil or a closed port. Runs the doctor in either mode.

Measured on 2026-12-15 with `origin/main`'s stack and these two values: Anvil healthy in about 20 s, the 64 blocks in 88 s, bigname at the head 4 min 44 s after the first `up`.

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
- Names from before the copy's starting point (the fork block, with bigname starting 2,064 blocks below it) are missing or incomplete in bigname. A run creates its own names.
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

Read-only except for its report, `evidence/doctor-<time>.txt` (a `-2` suffix when two checks start in the same second); its last stdout line is `DOCTOR_LOG=<path>`. Exit 0 only when every check passes. Run it first whenever anything looks off. Checks:

1. `run.json` exists and records this checkout.
2. The recorded pid is alive and its command line is the run's `vite` (`preview` for preview runs) with `--port P`.
3. The listener on `P` is that pid.
4. Every TCP listener of the pid and its descendants is bound to loopback; the only one inside `VERIFY_EXPLORER_PORTS` is `P`; every other one is at or above the OS ephemeral range start (`sysctl -n net.inet.ip.portrange.first` on macOS, the first field of `/proc/sys/net/ipv4/ip_local_port_range` on Linux). Anything else, such as an inspector on 9229, fails.
5. HEAD and the tree fingerprint match launch. Preview: a mismatch is a `FAIL` line starting `STALE`; relaunch. Dev: reported as an `INFO` line only.
6. `GET /` is 200 and contains `<title>ENS Explorer App</title>`.
7. Preview only: `GET /og/default.png` is 200 `image/png`, and the HTML of `/` carries `<meta property="og:image"`.
8. Browser smoke: the doctor's own check, `scripts/doctor-smoke.mjs`, run through `drive.mjs` at desktop with video and no GIF: `/` shows the combobox named `Search for a name, wallet, or contract` and no uncaught page error. It is part of the doctor, not a check of any change. `--quick` skips it.

Stack mode adds, before the smoke (a check on another engine than the run's fails and skips the rest):

9. Every long-running service (`upstream-cache`, `anvil`, `bigname-postgres`, `bigname-rpc`, `bigname-runner`, `bigname-api`) has one container with the run's label, running and healthy where it has a health check; the one-shot services exited 0.
10. The project publishes exactly two ports: Anvil and the bigname API, on `127.0.0.1`, at the run's ports.
11. The project's networks hold only the project's containers.
12. Anvil answers chain id `0xaa36a7`, forked at the run's block, with `finalized` 64 blocks below the head (the copy's 32 slots per epoch).
13. bigname's `indexed_block` is at the head (10 s of grace).
14. `bigname-runner` warned that `BIGNAME_DEV_ALLOW_SEPOLIA_START` is on, and has no terminal error in its log (the stop after a deep rewind; the failure names the `docker restart` command).

When the doctor runs the browser check, it adds a `<time>-doctor-smoke-desktop` folder with its `video.webm` to `evidence/drives/`. Count those apart from the drives you asked for.

## Drive (pages)

You write the script for the change you are checking, every time: one script, written for that change from the feature map and from what the page shows. The skill ships no scenario to run or copy.

1. Launch a run and keep `RUN_DIR` (see Launch).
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
node .agents/skills/verify-explorer/scripts/drive.mjs --run "$RUN_DIR" --script <path> [--viewport desktop|mobile|both] [--path /url/path] [--label text] [--trace] [--allow-third-party] [--no-gif] [--wallet]
```

- `--script` accepts an absolute path or one relative to the current folder. The evidence folder takes the script's base name. Inside the skill folder, only `scripts/snapshot.mjs` and the doctor's `scripts/doctor-smoke.mjs` are allowed.
- `--path /tld/eth` reaches the script as `path` in its argument (`null` without it). `snapshot.mjs` needs it.
- `--wallet` requires a stack run with an app server. On dev and preview it exits 2. It injects `@ensdomains/headless-web3-provider` before each viewport's first navigation, using the [browser tests' wallet](../../../e2e/fixtures/playwright.portal.fixture.ts) with Anvil accounts 0 to 3. Connect `Headless Web3 Provider` in the app and approve each request in your script. The wallet signs only on the run's own Anvil.
- `--viewport` defaults to `both`: desktop 1280x800, then mobile 390x844 with touch. Each viewport gets a fresh Chromium context with locale `en-US` and timezone UTC.
- Third-party analytics and support hosts are blocked by default: `edge.ens.domains` (PostHog), `posthog.com`, `pulse.walletconnect.org`, `intercom.io`, `intercomcdn.com`, `intercomassets.com`, `intercom-attachments.com`, subdomains included. An unblocked home page load on 2026-12-09, before any consent, made one GET to `edge.ens.domains` under `/array/<project key>/` (PostHog remote config), one GET of the Intercom widget script from `widget.intercom.io`, and one POST to `pulse.walletconnect.org/e`. Runs with the block on also logged a blocked POST to `edge.ens.domains/flags/`. Each blocked request is logged in `network.jsonl` with `"blocked":true`. `--allow-third-party` turns the block off. The consent banner still appears with the block on.
- `--trace` also writes a Playwright `trace.zip`.
- `--no-gif` makes no GIF. The doctor passes it for its own check.
- `--label` and `--path` are recorded in `result.json` and `SUMMARY.md`; neither changes the folder name.
- For a `stack --no-app` run, relaunch without `--no-app` before driving pages. The driver checks the run status and requires a live server process that owns port `P`.
- Drives of different runs can run at the same time. The browser keeps the real HOME and the shared Playwright browser install; each drive gets its own Chromium context and evidence folder.
- Exit 0: the script passed at every viewport. Exit 1: it failed at a viewport. Exit 2: harness or run-health error.
- Prints `RESULT=pass|fail <script> <viewport>`, `ERROR=<first line>` on failure, a `GIF=` line, and `EVIDENCE=<folder>` per viewport.

Per viewport it writes `evidence/drives/<UTC time>-<script>-<viewport>/`:

| File | Content |
|---|---|
| `video.webm` | video of the whole context, sized to the viewport |
| `video.gif` | GIF of the video when ffmpeg can encode it and `--no-gif` is absent (see GIF below) |
| `wallet.jsonl` | with `--wallet`, each approval's time, request kind and outcome |
| `NN-<step>.png`, `NN-<step>.aria.yml` | screenshot and ARIA snapshot after each step |
| `NN-<step>-failure.png`, `NN-<step>-failure.aria.yml` | the same at the moment a step threw |
| `console.jsonl` | console messages and uncaught page errors (`"type":"pageerror"`) |
| `network.jsonl` | method, URL, status, resource type, failure text, blocked requests. Here and in `console.jsonl`, key-like values in URLs, and a user and key before the host (`user:key@`), are cut to `<key>`; addresses, hashes and names stay |
| `result.json` | script, feature, viewport, pass or fail, error, steps with artifact paths, notes, final URL, run mode, HEAD, video, GIF outcome |
| `script.mjs` | copy of the script that ran |
| `trace.zip` | with `--trace` only |
| `SUMMARY.md` | the result, the video and GIF, and the list of artifacts |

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
- On a stack run: `stack` (`{ rpcUrl, bignameUrl, chainId, project }`; `null` otherwise). With `--wallet`: `wallet` (the provider backend), `accounts` (the four addresses, account 0 first), `Web3RequestKind`, `connectWallet()` (the app's `Connect` button, `Headless Web3 Provider`, then the permission and account requests approved), `switchAccount(index)` (makes account `index` the wallet's first; call it after the first page load, before `connectWallet()`) and `approve(kind, timeoutMs)` (approves the next wallet request of that kind and waits until the wallet has sent it; default a transaction within 60 s; throws when none is sent in time, or with the reason when the transaction fails). Without `--wallet` these are `null`, `[]`, and functions that throw.

`features/registration.md` and `features/edit-records.md` (stack runs, `--wallet`) are recipes like the other feature files: for each run you write your own script from the recipe, outside the skill folder.

What each helper does:

- `step(label, fn)` awaits `fn`, then saves `NN-<label>.png` and `NN-<label>.aria.yml` and returns what `fn` returned. When `fn` throws, it saves `NN-<label>-failure.png` and `-failure.aria.yml` and throws on. The run is then a fail, even when your script catches the error.
- Each screenshot captures only the current viewport. `toBeVisible()` can pass for a control below the fold, especially on mobile. Before the step ends, call `await target.scrollIntoViewIfNeeded()` and then `await expect(target).toBeInViewport()` on the control you want in the screenshot.
- `note(text)` records an observed value under the current step in `result.json` and `SUMMARY.md`.
- `meta.title` and `meta.feature` (a feature file name without `.md`) are copied into `result.json`.

What makes a run pass: the default export resolves without throwing at that viewport, it ran at least one step, no step failed, no promise it left without `await` was rejected, no check, step, request or timer of it was still running when it returned, no listener or timer of it threw, and, when `meta.failOnPageError` is true, the page raised no uncaught error. Anything thrown fails the viewport: a failed `expect`, a locator timeout, an error of your own. A run without a video is a fail. The GIF never changes the verdict.

How to write it:

- Put `await` before every `expect`, `step`, page call and helper. The runner fails a check left running and an `expect` on a promise. A page call without `await`, such as a last click, is caught only if it fails. The runner cannot see a promise used as a condition, such as `if (locator.isVisible())`.
- Never close the page or its context: the last screenshots and the trace need them.
- One `step` per user action, each ending in an `expect` on the resulting state (URL, heading, row, message), not only on a page having loaded.
- Reach the change the way a user does (see Evidence).
- Locate by role and accessible name first, then visible English text. The app has no `data-testid` attributes.
- Scope a locator to its region when the same accessible name appears more than once: the main content (`page.getByRole('main')`) or a named dialog, such as the mobile sidebar sheet (`page.getByRole('dialog', { name: 'Sidebar' })`). The desktop sidebar has no landmark role; scoping to `main` leaves it out. The sidebar and the page often repeat link names: on `/tld/eth` at desktop, `eth` is a sidebar link (to `/tld/eth`) and a link in the history list (to `/eth`), so `page.getByRole('link', { name: 'eth', exact: true })` fails in strict mode.
- When Playwright reports that another element intercepts pointer events, the control is covered for a user too. Report it as a finding with the step's `-failure.png`. Never click through with `force: true` or `dispatchEvent`; drive the visible control a user would click instead. Observed on 2026-12-09: on `/tld/eth` the owner's `Wallet Address` icon link is covered at both viewports and the truncated address link next to it takes the click; on a name page the `Parent` chip did not take the click in a cold run.
- The script belongs to this check. It is not kept in the skill; a new page worth mapping gets a feature file (see `features/README.md`, Feature entry contract).

### GIF

- After each drive whose video was written, `drive.mjs` makes `video.gif` beside `video.webm` when the first `ffmpeg` on the PATH has a GIF encoder. The ffmpeg that comes with Playwright cannot write a GIF.
- About 8 pictures a second, at most 960 px wide (the 390 px mobile video keeps its width).
- GitHub takes a GIF of up to 10 MB in a pull request. A larger one is made again at 6 pictures a second and 640 px, then at 5 and 480 px; the result says it was made smaller and how large the first one was. A GIF still over 10 MB after the last attempt is kept, marked `over-limit`.
- With no such ffmpeg it makes none and says so: `GIF=none none: no ffmpeg with a GIF encoder on PATH ...`. Name the missing tool in your report; never install it.
- Measured on 2026-12-10 in a dev run, a four-step script of about 10 s per viewport: 0.9 MB GIFs, made in 0.5 s (desktop, 960x600) and 0.3 s (mobile, 390x844).
- The conversion has a time limit of 120 s across its attempts. Past it, `drive.mjs` ends the one ffmpeg it started and reports `timeout`.
- The outcome is in the `GIF=` line, in `result.json` under `gif` (`status`: `made`, `over-limit`, `none`, `timeout`, `failed` or `skipped`; `bytes`, `fps`, `width`, `reason`, and each attempt) and in `SUMMARY.md`.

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

- Cite the evidence folder of every drive and probe in the report, with the `video.webm` path of every browser run and its `video.gif` when one was made (the GIF is the one to add to a pull request). Every browser run keeps its video, passing or failing. Your script stays in `evidence/scripts/` when you wrote it there, and a copy of it is in each drive folder as `script.mjs`.
- Before attaching a GIF to a pull request, watch it and leave it out if it shows anything private.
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

- `--all` handles every run of this checkout that is not marked stopped and whose server and launcher are gone; a live or starting run is left alone and named, a `--no-app` stack whose chain still answers with its age and the command that removes it. Stop a run you launched with `cleanup.sh RUN_DIR`. `--all` then lists stacks on the engine that carry the label `verify-explorer.run` but have no run folder under `VERIFY_EXPLORER_HOME`: one whose chain still answers as running (another `VERIFY_EXPLORER_HOME`, most likely), without a command; any other with its age and the exact `docker rm`, `docker volume rm` and `docker network rm` commands. It removes none of them. A run it refuses does not stop it from handling the others.
- Stops only the recorded pids (the vite node process and, in preview, its workerd child), each after printing `ps -o pid,ppid,command -p <pid>` and checking its command line; TERM, then KILL after 10 s.
- Prints one outcome per recorded pid: `vite pid N: stopped`, and for workerd usually `workerd pid N: already exited`, since workerd ends with its vite parent. `killed` means KILL was needed.
- Checks that the recorded pids have no listener left and `P` has no listener, releases the port and its slot, marks `run.json` `stopped`, puts `apps/portal/.wrangler/` back if a preview build was interrupted, and compares `git status --short` with launch (`git-status-diff.txt`).
- Prints the evidence folder and its file list. It never deletes evidence and never deletes a directory tree.
- The slot scratch (`slots/<P>/vite-cache`, `home`, `xdg`, `dist`, `root`) stays and is reused by the next launch on that port, which then starts with a warm Vite cache.
- Exit 0 when every pid stopped and the port is free.
- Run it after every failed attempt too. A failed launch runs it on its own run.

A stack run, after the server has stopped:

1. Builds the project's name from the run's id and checks it against `run.json` and the run folder's name, checks that the current Docker engine is the run's, and that every container, volume and network of the project carries the label `verify-explorer.run=<run id>`. On any mismatch it stops and removes nothing.
2. Keeps the last 3,000 lines of each service's log, filtered, in `evidence/stack/logs/`.
3. Takes the project down by its exact name, with its volumes and network: `docker compose -p <project> --profile bigname down --volumes --remove-orphans --timeout 30`, on the run's copy and override. Anything still carrying both the project's label and the run's label is then removed one by one, by id. Anonymous volumes of the run's containers (the postgres image's `VOLUME`), which carry no label, are noted before the down and removed by name if it left them.
4. Prints `left with labels com.docker.compose.project=<project> and verify-explorer.run=<run id>: containers 0, volumes 0, networks 0`.
5. Removes the run's copy of `e2e/infra` and its override, file by file, once nothing of the run is left, prints `files in the run folder holding an upstream address: 0` (a count over the whole run folder, never the matches), and releases the Anvil and API ports.
6. Images stay. Nothing is pruned or removed by a pattern.

When anything is left, the run is marked `cleanup-failed`, keeps its copy and its port claims, and `cleanup.sh --all` tries it again.

## Helpers

| Script | Invocation | Purpose |
|---|---|---|
| `scripts/launch.sh` | `launch.sh dev\|preview\|stack` | claim ports and a slot, start a run (and its stack), wait for the doctor |
| `scripts/doctor.sh` | `doctor.sh RUN_DIR [--quick]` | health check of a run and its stack |
| `scripts/drive.mjs` | `node drive.mjs --run RUN_DIR --script PATH [--viewport desktop\|mobile\|both] [--path /url/path] [--label text] [--trace] [--allow-third-party] [--no-gif] [--wallet]` | runs the script you wrote, with video and GIF, with the headless wallet on a stack run |
| `scripts/snapshot.mjs` | `drive.mjs --script .agents/skills/verify-explorer/scripts/snapshot.mjs --path /url/path` | screenshot and ARIA snapshot of any one page, to find handles; proves nothing |
| `scripts/doctor-smoke.mjs` | run by `doctor.sh` only | the doctor's browser check of the home page |
| `scripts/probe.sh` | `probe.sh RUN_DIR /path [--label text] [--accept html\|any] [--expect-status N] [--expect-type type]` | HTTP evidence of Worker routes |
| `scripts/stack.sh` | `stack.sh RUN_DIR status\|cast ...\|api /path` | the run's chain and bigname: reads, writes and evidence |
| `scripts/build-bigname-image.sh` | `build-bigname-image.sh` | build the missing bigname image only at the engine owner's explicit request after explaining the costs |
| `scripts/cleanup.sh` | `cleanup.sh RUN_DIR` or `cleanup.sh --all` | stop runs and their stacks, keep evidence |
| `scripts/lib.sh` | sourced by the shell scripts; never run | shared functions |
| `scripts/stack-lib.sh` | sourced by the stack mode scripts; never run | the copy, its two changes, the override, compose on the run's project, the address filter; the bigname commit |
| `scripts/vite.verify.config.mjs` | passed by `launch.sh` as `--config` to `vite`, `vite build` and `vite preview`, with `VERIFY_EXPLORER_CACHE_DIR=<slot>/vite-cache`; never run | the app config with the run's own `cacheDir`; when the app config adds the Cloudflare plugin (build, preview), `cloudflare({ inspectorPort: false, persistState: false })` in its place |

Playwright 1.58.2 and its Chromium come from the `e2e` workspace: `drive.mjs` loads `@playwright/test` with `createRequire` on `e2e/package.json`. A missing browser is a harness error (exit 2); report it instead of installing.
`VERIFY_EXPLORER_CHROMIUM=<path to a Chromium executable>` makes every drive (the doctor's smoke included) use that browser instead, such as another installed build under `~/Library/Caches/ms-playwright/`; `result.json` records its version. Launch starts and closes the browser before anything else; without one it stops in about a second with the installed builds and the line to set.

## Feature map

Read `features/README.md` before writing a script. It holds the baseline preconditions, the driving conventions, the Sepolia names in use, and one file per feature with its sub-features, entry points, stable handles, expected results, known defects and gotchas. The map points at no script. Keep it in step with the app: when a handle or a Sepolia name changes, update the feature file.
