# WEB-2373: Upload by wallets that can set the image record, QA test plan and report

PR: [ens-avatar-worker#38 Let wallets that can set the image record upload it](https://github.com/ensdomains/ens-avatar-worker/pull/38) (merged as `767a6b0`; pre-fix build is its parent `eb11861`)
Service: **avatar upload worker** (euc.li), run locally as the `avatar-worker` compose service (`:8788`)
Spec: `e2e/projects/avatar-worker/tests/record-permission.spec.ts`

---

## 1. Change surface

**The bug.** The worker authorised an upload by ownership only: the owner, the
owner's certified HCA, or the parent owner of an unregistered subname. A wallet
the name's resolver lets write the `avatar`/`header` text record was refused
with `403 Address … is not the owner of …`. This covers a V2 `ROLE_SET_TEXT`
holder and a V1 PublicResolver operator or delegate. The Manager offered those
wallets the editor and then looped on publishing (WEB-2355).

**The fix.** Only where the owner check used to return 403, the worker:

1. finds the name's resolver with `UniversalResolver.findResolver`, following
   the V1 forwarder to `resolver(node)` in the V1 registry for unmigrated names;
2. trusts it only if it is a PermissionedResolver proxy the VerifiableFactory
   verifies, or a known V1 PublicResolver set on the name itself;
3. dry-runs `setText` for that exact key with `eth_call`, as the signer and then
   as the signer's certified standalone HCA.

Anything else keeps the old refusal. RPC failures refuse with a "could not be
checked" message.

| File (ens-avatar-worker) | Role | Change |
|---|---|---|
| `src/utils/record-permission.ts` | Validator | New. Resolver discovery, trust rules, `setText` dry run, refusal text |
| `src/utils/hca.ts` | Reader | `getSupportedHca(owner)`: predicts the owner's HCA and returns it only if the factory certifies it |
| `src/routes/avatar.ts`, `src/routes/header.ts` | Gate | Call the check where they returned 403 |

**What the PR's own tests don't reach.** Every chain read in the worker's suite
is mocked: `findResolver`'s shape, the forwarder address, `verifyContract`
reverting for non-proxies, the HCA prediction, and the resolvers' real
authorisation. This spec runs the worker against the Sepolia fork pinned at the
2026-12-07 redeploy (`e2e/infra/fork-block`), the same deployment the worker
hardcodes.

## 2. Automated coverage

Every case signs the upload exactly as the Manager does (EIP-712 `Upload`,
sha256 without `0x`). It first asserts on chain whether the signer, or its
HCA, can `setText` that key. An allowed upload must return 200 and a following
`GET` must serve the same bytes. A refusal must match the exact text.

| Test | What it proves | Pre-fix | PR |
|---|---|---|---|
| V2: a role scoped to one key allows that image only | `ROLE_SET_TEXT` granted for `avatar` lets that wallet upload the avatar and not the header, and the reverse for `header`. The refusal names the resolver | **FAIL**: 403 `is not the owner` on the avatar upload | pass |
| V2: a role held by the signer's HCA allows the signer | The EOA can't `setText`, its freshly deployed standalone HCA can. The worker predicts and certifies the HCA and lets the EOA upload | **FAIL**: 403 `is not the owner` | pass |
| V2: owner still uploads; a wallet without the role is refused | Owner path unchanged (positive control). A stranger gets the new "cannot set its avatar record on resolver 0x…" text | **FAIL** on the refusal text only (owner upload passes on both) | pass |
| V1: operator and delegate may upload; stranger refused | Through the real V1 forwarder: `setApprovalForAll` operator uploads the avatar, per-name delegate uploads the header, stranger refused naming the PublicResolver | **FAIL**: 403 `is not the owner` on the operator upload | pass |
| V1: a name without its own resolver keeps the owner-only refusal | Guard. With nothing to ask, the refusal text is unchanged | pass | pass |

## 3. Results

Run 2026-12-14 on the fork at block 12287880:

- **PR build (`767a6b0`):** 5/5 pass, twice in a row (29 s and 45 s).
- **Pre-fix build (`eb11861`):** 4 fail, 1 pass. Each regression test fails on
  the assertion that encodes the bug. The guard stays green.
- `pnpm typecheck`, Biome on the new files and `check:addresses` pass.

The fixture log confirms that the fork's V1 compatibility resolver is the
worker's hardcoded `v1ForwardingResolver`.

## 4. Manual plan

Setup:

```bash
export SEPOLIA_FORK_BLOCK=$(tr -d '[:space:]' < e2e/infra/fork-block)
docker compose -f e2e/infra/docker-compose.yml --profile avatar-worker up -d --build anvil avatar-worker
```

To check the Manager end to end, point it at the local worker in
`apps/manager/.env` (`VITE_AVATAR_UPLOAD_URL=http://localhost:8788`) and seed a
name you own: `OWNER=user STATE=active pnpm --filter @ens-apps/e2e seed:name`.

1. As the owner, open the name's profile in the Manager and set an avatar.
   **Pass:** it publishes, and `GET http://localhost:8788/sepolia/<name>` serves it.
2. Grant a second wallet `ROLE_SET_TEXT` for `header` only, as the resolver
   admin (`RESOLVER` is the name's resolver; `ADMIN_KEY` the key of the wallet
   that holds its admin roles):
   ```bash
   # From e2e/, so node resolves viem. DNS-encodes the name the resolver keys on.
   DNS=$(node --input-type=module -e "import {packetToBytes} from 'viem/ens'; import {toHex} from 'viem'; console.log(toHex(packetToBytes(process.argv[1])))" <name>)
   SETTER=$(cast calldata 'setText(bytes,string,string)' $DNS header '')
   cast send $RESOLVER 'grantSetterRoles(bytes,address)' $SETTER <second-wallet> --private-key $ADMIN_KEY --rpc-url http://127.0.0.1:8545
   ```
   Switch the Manager to that wallet and set a header. **Pass:** the upload
   succeeds and the record points at `…/<name>/h`. Setting the avatar from the
   same wallet is refused.
3. Switch to a wallet with no role and try to set the avatar. **Pass:** the
   editor is not offered. If the worker is called directly, it returns 403
   "cannot set its avatar record on resolver …".
4. Rebuild with `AVATAR_WORKER_COMMIT=eb11861e50f81640dc85c422da755c98cf3893dd` and repeat step 2.
   **Pass (shows the bug):** the upload fails with 403 `is not the owner`.

## 5. Findings

No defects in the worker change.

Notes:

- **Not covered here:**
  - a V2 name whose resolver is inherited from a parent (`offset > 0`);
  - the "could not be checked" RPC-failure path;
  - mainnet. The PR notes that mainnet forwarder behaviour was inferred from
    Sepolia, not observed.
- **Still open from the PR:** the expired-signature replay question (expiry is
  checked after the permission reads) is unchanged and untested.
- **Manager e2e:** `.env.ci` points Manager e2e at the staging worker
  (`VITE_AVATAR_UPLOAD_URL`), which reads public Sepolia and can't see fork
  names. Pointing it at this service is a separate change.
- **Compose gotcha:** `up` on any service that depends on `anvil` re-applies
  anvil's definition. Without `SEPOLIA_FORK_BLOCK` exported it recreates anvil
  at the Sepolia tip.
