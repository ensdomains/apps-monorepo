---
name: verify-explorer
description: Check ENS Explorer changes on Sepolia in desktop and mobile Chromium. Use for apps/portal pages, Worker responses and wallet flows.
---

# Verify Explorer

Run commands from the repository root with Node 24. Use only a session you started in this worktree.

## Launch

```sh
pnpm verify explorer start
```

Save `Session` and `RUN_DIR`. Choose one mode:

- Default: pages using live Sepolia data.
- `--preview`: production Worker, Open Graph images, metadata and CSP. Restart after code changes.
- `--fork`: wallet flows using a private Sepolia fork and bigname. Ask before downloading or building missing images.

## Built-in Playwright checks

```sh
pnpm verify check <session> --list
pnpm verify check <session> search name-overview
pnpm verify check <session> name-overview --viewport desktop
```

Omit the check name for `search`, which checks the landing input with external requests blocked. [Name overview](features/name-overview.md) reads live Sepolia in dev or preview. Both viewports run by default. Forks with an app support `search` only. Failure screenshots go to the printed results directory.

## Feature checks

Read the [feature map](features/README.md) and the relevant guide. Follow the user path and assert the resulting state. Leave analytics consent declined or pending.

- [Browser scenarios](reference.md#drive-pages): write a script outside the skill, then run it at both viewports.
- [Worker probes](reference.md#probe-worker-routes): check status, headers and body in preview mode.
- [Wallet flows](reference.md#stack-mode): use `--wallet` only on a private fork. Approve expected requests and verify writes in the UI, Anvil and bigname.

```sh
pnpm verify drive <session> <scenario.mjs>
```

## Finish

```sh
pnpm verify stop <session>
```

Stop even after failures. Report the steps checked, any failures, and [evidence](reference.md#evidence) paths. Keep logs and traces private. Review screenshots and recordings before sharing.
