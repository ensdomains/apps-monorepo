---
name: verify-chain
description: Start, check, and stop a private Sepolia fork and bigname indexer for a local app verification run. Use through the app launcher.
---

# Run a private test chain

Use [verify-manager](../verify-manager/SKILL.md) with `launch --stack`. The launcher owns the slot. Each run gets its own Compose project, network, and volumes. The helper changes the Compose configuration in memory and mounts the checkout's scripts read-only.

Use a local Docker context with Compose and the test images already present. A fresh fork needs the test stack's Sepolia RPC. Startup never pulls or builds an image.

If the launcher reports a missing image, get approval for the download first. Then run the `docker pull` command from the message or, for the bigname image, the build.

```sh
.agents/skills/verify-chain/scripts/build-bigname-image.mjs
```

Manager and Explorer share the same image tag. The launcher and builder accept a cached image only if its full commit label matches the pinned revision and it has no other `verify-explorer.bigname-*` labels.

The builder checks the pinned revision before compiling bigname. Before tagging the image, it checks that bigname rejects a late Sepolia start by default and accepts the override. Only the run's indexer gets the override.

Use a checkout with the December 2026 Sepolia deployment and its matching dependencies. Before starting any containers, the launcher checks that the fork includes the resolver switch and that Manager, config, smart-account and e2e use the registry and registrar bigname indexes. An older deployment can register a name on the fork while leaving the owner's list empty.

The fork runs the Foundry image pinned in the checkout's `e2e/infra/docker-compose.yml`.

## Launcher interface

1. Claim the Manager slot and create its instance directory. Run `verify-chain up INSTANCE_DIR RPC_PORT API_PORT` with the next two ports after the app port.
2. Check `verify-chain status INSTANCE_DIR` before a wallet test. The command checks the run's containers and whether bigname has indexed the chain head.
3. Run `verify-chain down INSTANCE_DIR` before you release the slot, including after an interrupted start. If cleanup fails, keep the slot and retry with the same Docker engine.

Use the first two Anvil accounts only on the private chain. The first account receives test USDC and DAI. Create names in this run: the indexer starts just below the December deployment (`BIGNAME_START=ensv2`) and skips earlier history. Limit a rewind to 32 blocks.
