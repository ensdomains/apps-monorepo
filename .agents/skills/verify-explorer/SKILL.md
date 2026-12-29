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

## Search input

```sh
pnpm verify check <session> search
```

This checks that the landing search accepts `example.eth` on desktop and mobile. External requests are blocked. Check results and navigation separately.

## Feature checks

Read the [feature map](features/README.md) and the relevant guide. Follow the user path and assert the resulting state. Leave analytics consent declined or pending.

- [Browser scenarios](reference.md#drive-pages): write a script outside the skill, then run it at both viewports.
- [Worker probes](reference.md#probe-worker-routes): check status, headers and body in preview mode.
- [Wallet flows](reference.md#stack-mode): use `--wallet` only on a private fork. Approve expected requests and verify writes in the UI, Anvil and bigname.

```sh
node .agents/skills/verify-explorer/scripts/drive.mjs --run "$RUN_DIR" --script <scenario.mjs>
```

## Finish

```sh
pnpm verify stop <session>
```

Stop even after failures. Report the steps checked, any failures, and [evidence](reference.md#evidence) paths. Keep logs and traces private. Review screenshots and recordings before sharing.
