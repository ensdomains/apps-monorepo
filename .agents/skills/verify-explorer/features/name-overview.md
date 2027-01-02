# Explorer name overview

Run `pnpm verify check <session> name-overview` on a live Sepolia dev or preview session. Add `--viewport mobile` or `--viewport desktop` to run one size.

The [Playwright checks](../../../../e2e/verification/explorer/name-overview.spec.ts) cover ENSv1 metadata, counter links and recent history on `gregskril.eth`, the ENSv2 subregistry and roles on `jooooe.eth`, a missing subname and an available name with a registration link. A separate case forces an RPC error during the owner lookup and checks that it shows a loading error.

## Live data and exploration

Owners and counts can change. If a redeploy removes `jooooe.eth`, confirm another name shows `Protocol` → `ENSv2` before updating the example. Check the live registration state if a missing or available name starts resolving.

Use `drive` to inspect the owner badge on hover or tap, follow counter links, or capture counts and screenshots. Wait for owner and history data to finish loading. Grace period, DNS sync and upgrade banners need names in the relevant state; some also require a connected owner on a private fork.
