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

## Search input

```sh
pnpm verify check <id> search
```

This checks that the landing input hydrates and accepts `example.eth` on desktop and mobile. External requests are blocked. Check results and navigation separately.

## Drive

For other changes, read the [feature map](features/README.md) and the [browser script API](reference.md#drive). Save a scenario in `.verify/manager/scripts/` or a temporary directory.

```sh
.agents/skills/verify-manager/scripts/verify-manager drive <scenario.mjs> --instance <id> --viewport desktop
.agents/skills/verify-manager/scripts/verify-manager drive <scenario.mjs> --instance <id> --viewport mobile
```

Run sequentially. Follow the user path, wait for hydration before typing, and assert the resulting state. Check relevant network responses alongside the UI.

## Test wallet

Use `--wallet` only on a private fork. Use the [test wallet](reference.md#test-wallet), approve only expected transactions and verify the resulting state. Report missing backend services as blockers.

## Finish

```sh
pnpm verify stop <id>
```

Stop even after failures. Include the steps checked, any failures, and [evidence](reference.md#evidence) paths. Keep logs and traces private. Review screenshots and recordings before sharing.
