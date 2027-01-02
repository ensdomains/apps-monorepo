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
pnpm verify check <session> search-results name-overview
pnpm verify check <session> address records subnames --viewport mobile
pnpm verify check <preview-session> link-previews
```

Omit the name for `search`, the landing input check with external requests blocked. Forks with an app support only this check. The other page checks read live Sepolia in dev or preview. Desktop and mobile run in parallel unless you choose `--viewport desktop` or `--viewport mobile`. [Link previews](features/link-previews.md) run once against the preview Worker. Find failure screenshots in the printed results directory.

## Feature checks

Read the [feature map](features/README.md) and the relevant guide. Follow the user path and assert the resulting state. Leave analytics consent declined or pending.

- [Browser scenarios](reference.md#drive-pages): for checks beyond the built-ins, the agent writes and runs a scenario in `$RUN_DIR/evidence/scripts/` based on the change and the feature guide.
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
