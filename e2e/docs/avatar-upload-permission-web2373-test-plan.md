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
| V2: a subname without its own resolver follows the parent resolver's roles | `findResolver` returns the parent's PermissionedResolver at `offset > 0` (asserted). A key-role holder uploads for the subname; a stranger is refused naming the parent's resolver | **FAIL**: 403 `is not the owner` | pass |
| V2: an RPC error during the check refuses the upload instead of allowing it | Fail-closed. The container's fault proxy answers this signer's `setText` dry run with a non-revert RPC error. The wallet really holds the role on chain, yet gets 403 "could not be checked" and the stored image is unchanged. Another role holder uploads through the same proxy (control) | **FAIL** on the control upload (no check pre-fix) | pass |
| V2: an expired signature is refused even from a wallet that may set the record | The new path doesn't bypass expiry: 403 `Signature expired`, nothing stored (`GET` 404). The same wallet with a live signature uploads (control) | **FAIL** on the text: `is not the owner` comes first pre-fix | pass |

**Role coverage.** These cases go through the rest of both resolvers'
permission models. The worker must agree with the chain in each:

| Test | What it proves | Pre-fix | PR |
|---|---|---|---|
| V2: a root text role allows both images | `grantRootRoles(ROLE_SET_TEXT)` (any key) lets the wallet upload avatar and header | **FAIL**: 403 | pass |
| V2: the admin bit alone is refused | `ROLE_SET_TEXT_ADMIN` without `ROLE_SET_TEXT`: the wallet can grant the role (simulated) but can't set it, so it is refused. The worker dry-runs the setter instead of reading role bits | **FAIL** on the text only (guard) | pass |
| V2: a revoked role stops the next upload | Grant, upload 200, `revokeRoles`, refused. The worker reads live state; no cached permission | **FAIL**: 403 on the first upload | pass |
| V2: a role counts on the resolver it was granted on, for any name using it | A key role on A's resolver doesn't help on B (own resolver). After B points at A's resolver, it does. Roles are per resolver, not per name | **FAIL** on the text, then 403 | pass |
| V2: a role granted to the signer's HCA counts only once it's deployed | Role granted to the predicted, codeless HCA address: refused. After the factory deploys it: allowed | **FAIL** on the text, then 403 | pass |
| V2: registry roles allow no upload until the resolver is repointed | A wallet holding `ROLE_SET_RESOLVER` and `ROLE_SET_SUBREGISTRY` on the name can't `setText`, so it is refused. After it points the name at a resolver where it holds the text role, it uploads. The worker judges the resolver the name uses now | **FAIL** on the text, then 403 | pass |
| V2: after a transfer the old owner keeps uploading until the new owner repoints the resolver | `safeTransferFrom` to a new owner. The new owner uploads through the owner check (it can't `setText` on the old resolver). The old owner and its key-role holder still can, so they still upload. After the new owner points the name at its own resolver, both are refused | **FAIL**: 403 on the old owner's upload | pass |
| V1: a delegate is approved for one name; a revoked operator is refused | `approve(node)` covers that name only, not a sibling on the same resolver and owner. `setApprovalForAll(false)` takes effect on the next upload | **FAIL**: 403 | pass |
| V1: resolver approvals follow the owner | After `setOwner` to a new owner, the old owner's operator is refused; once the new owner approves it, it uploads again | **FAIL**: 403 | pass |
| V1: a registry operator, not approved on the resolver, is refused | `ENSRegistry.setApprovalForAll` doesn't authorise `setText` on the PublicResolver, so no upload | **FAIL** on the text only (guard) | pass |
| V1 wrapped: the wrapped owner's resolver operator may upload; a NameWrapper operator may not | The resolver checks approvals against the NameWrapper owner. An ERC-1155 operator on the wrapper can't set the record | **FAIL**: 403 | pass |

## 3. Results

Run 2026-12-14 on the fork at block 12287880:

- **PR build (`767a6b0`):** 19/19 pass (2.2 min).
- **Pre-fix build (`eb11861`):** 18 fail, 1 pass. The guard stays green.
  The refusal-only cases (no role, admin bit alone, V1 registry operator)
  fail only on the new refusal text, because the old worker also refused them.
  The RPC-fault case can only fail on its control there, because the pre-fix
  worker runs no check, so it was also run against a mutant: the PR build with
  its `catch` changed to allow the upload. It went red on the refusal (200
  `uploaded` where 403 was expected), so the test catches a fail-open worker.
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

- **Mainnet, checked once by hand (2026-12-14), not automated:** e2e has no
  mainnet fork. Read against a mainnet RPC: every address the worker trusts on
  mainnet has code; the UniversalResolver, PermissionedResolver implementation,
  VerifiableFactory and current PublicResolver match ensjs; an unmigrated name
  (`vitalik.eth`) resolves through the worker's forwarder `0x394D…` to a listed
  V1 PublicResolver; and a migrated name's resolver (`nick.eth`) verifies as
  the worker's PermissionedResolver implementation.
- **Expired signatures:** an expired signature is refused (covered above).
  Expiry is still checked after the permission reads, so a replayed expired
  signature still costs those RPC calls. That is the PR's open question about
  cost, not a bypass.
- **Resolvers the worker doesn't trust (low):** ensjs also lists
  `PublicResolverV2` and `PublicResolverSet` (Sepolia `0x744d…`, `0xBEc5…`).
  They aren't VerifiableFactory proxies, so names on them keep the owner-only
  refusal. That is safe, but delegated upload doesn't work there.
- **After a V2 transfer the previous owner can still upload (product note,
  not a worker defect):** the name keeps pointing at the old owner's resolver,
  where the old owner is still admin. So the old owner, and anyone it gave a
  text role, can still set the avatar and header on chain, and the worker
  allows their uploads. It stops when the new owner points the name at its own
  resolver. If the Manager's transfer flow doesn't prompt for that, the old
  owner keeps control of the profile images.
- **ROLE_RENEW isn't grantable per name by the owner:** a fixture name's owner
  lacks `ROLE_RENEW_ADMIN` (`EACCannotGrantRoles`), so the registry-roles case
  grants set-resolver and set-subregistry only.
- **Not covered:** a V1 PublicResolver found on an ancestor (`offset > 0`, must
  be untrusted). The worker's unit tests cover the rule; on the fork the
  worker always reads a V1 name's own resolver, so this case can't be reached
  without a V2 name pointing at a V1 resolver.
- **Manager e2e:** `.env.ci` points Manager e2e at the staging worker
  (`VITE_AVATAR_UPLOAD_URL`), which reads public Sepolia and can't see fork
  names. Pointing it at this service is a separate change.
- **Compose gotcha:** `up` on any service that depends on `anvil` re-applies
  anvil's definition. Without `SEPOLIA_FORK_BLOCK` exported it recreates anvil
  at the Sepolia tip.
