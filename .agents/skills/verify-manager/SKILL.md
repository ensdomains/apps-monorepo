---
name: verify-manager
description: Check ENS Manager changes on Sepolia in desktop and mobile Chromium. Use for apps/manager, including wallet and registration flows.
---

# Verify Manager

Run commands from the repository root with Node 24. Use only a session you started in this worktree.

## Launch

```sh
pnpm verify manager start
```

Save the `instance` ID. For wallet flows, start with `--fork` instead. This starts an isolated Sepolia fork and bigname. If an image is missing, ask before downloading or building it.

## Built-in Playwright checks

```sh
pnpm verify check <id> --list
pnpm verify check <id> search-results profile
pnpm verify check <id> registration renewal --viewport mobile
```

Omit the name for `search`, the landing input check with external requests blocked. Forks support only this built-in check. Search alone runs desktop and mobile in parallel. Selections with live Sepolia checks run the two widths sequentially and stop before connecting a wallet. Choose `--viewport desktop` or `--viewport mobile` for one. Failure screenshots go to the printed results directory.

## Drive

For wallet flows and other changes, the agent uses the [feature map](features/README.md) and [browser script API](reference.md#drive) to write and run a scenario in `.verify/manager/scripts/` or a temporary directory.

```sh
pnpm verify drive <session> <scenario.mjs> --viewport both
```

The two viewports run sequentially. Follow the user path, wait for hydration before typing, and assert the resulting state. Check relevant network responses alongside the UI.

## Test wallet

Use `--wallet` only on a private fork. Use the [test wallet](reference.md#test-wallet), approve only expected transactions and verify the resulting state. Report missing backend services as blockers.

## Finish

```sh
pnpm verify stop <id>
```

Stop even after failures. Include the steps checked, any failures, and [evidence](reference.md#evidence) paths. Keep logs and traces private. Review screenshots and recordings before sharing.
