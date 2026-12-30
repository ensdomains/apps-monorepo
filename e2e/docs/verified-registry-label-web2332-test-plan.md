# WEB-2332: Registry "Verified" label needs the factory, QA test plan and report

PR: [#1882 fix(portal): only label a registry verified when the user-registry factory vouches for it](https://github.com/ensdomains/apps-monorepo/pull/1882)
App: **portal / explorer** (`apps/portal`, `:3001`)
Spec: `e2e/projects/portal/tests/registry-upgrade.spec.ts` (the `WEB-2332` describe), with `addRegistry` in `e2e/helpers/mock-bigname.ts`

---

## 1. Change surface

**The bug.** The registry contract page (`/registry/<address>`) read
"Verified ENS V2 permissioned registry", with a check badge, for any registry
not on the untrusted-implementation list. That list is mainnet-only, so on
Sepolia every registry read "Verified". On mainnet the label also covered
registries on an outdated implementation, registries the user-registry factory
never deployed, and contracts that only copy a real proxy's code.

**How a user reaches it:** open any registry's page from a name's Registry tab,
a link, or the address bar. The Type row is the first thing on the page.

**The fix.**

| File | Role | Change |
|---|---|---|
| `registry/utils/verifiedRegistry.ts` | Reader | `isVerifiedUserRegistry` asks `ensUserRegistryFactory.verifyContract(address)`. It is a yes only when the factory returns the approved `ensUserRegistryImpl`. A revert is a no, and a failed read rejects. `settledVerification` hides `data` while a refetch is in flight or has failed |
| `registry/hooks/useIsVerifiedRegistry.ts` | Query | `staleTime: 0`, no refetch on window focus |
| `registry/describeRegistryContract.ts` | Label | "Verified" needs `isVerified === true`. Untrusted still wins. `.eth` and the root keep "Official" (badge when not untrusted). Everything else reads "ENSv2 permissioned registry", with no badge. Copy: "ENS V2" becomes "ENSv2" |
| `routes/registry/$address/index.tsx` | UI | Wires the query in |
| `routes/resolver/$address/index.tsx` | UI | Copy only: "Verified ENSv2 owned resolver" |

**What must still work:** a registry the factory deployed on the current
implementation still reads "Verified", with the badge. `.eth` still reads
"Official".

**What the PR's own tests don't reach:** the unit tests stub the RPC. Nothing
runs the real factory against real proxies, the route wiring, or a failed read
in the browser.

---

## 2. Automated coverage

Setup is on chain. The `owner` participant deploys `UserRegistry` proxies
through the real Sepolia `ensUserRegistryFactory` on the fork. Each test first
checks the factory's own answer (`verifyContract`): the approved implementation,
another implementation, or a revert. CI has no indexer, so the bigname mock
serves the page's registry header (`/v1/registries/{chain}/{address}`) through
the new `mockBigname.addRegistry`. The describe forces the mock on
(`mockBignameEnabled`), because the local bigname wouldn't index a
fixture-deployed proxy that no name points at. The label itself comes only from
the chain.

A plain label is also what a pending check shows. So each page read waits for
the implementation-slot read to answer, for every `/rpc` request to finish, and
for two animation frames, and only then asserts. The label is matched as
`ENS ?[Vv]2` so the pre-fix run fails on "Verified", not on the copy change.

| # | Test | What it proves | Pre-fix | PR |
|---|---|---|---|---|
| 1 | a byte-for-byte copy of a verified registry at another address is not called verified `@smoke` | The impostor case. A current-implementation proxy, and its exact runtime code placed at another address (`anvil_setCode`). The factory returns the approved implementation for the original and reverts for the copy. **Positive control:** the original reads "Verified" with the badge. The copy reads the plain label, with no badge | FAIL on the copy: received `Verified ENS V2 permissioned registry` | pass |
| 2 | a registry the factory deployed on an outdated implementation is not called verified | `UserRegistry` v1 (Sepolia's outdated implementation, in the pending-upgrade list), deployed through the factory. The factory vouches for it, but for v1, not the approved implementation. Plain label, no badge | FAIL: received `Verified ENS V2 permissioned registry` | pass |
| 3 | a failed factory read leaves a genuine registry unverified until a read succeeds | Fail-closed. A genuine registry. Every `/rpc` request that calls the factory about it gets a 503. The label is plain, with no badge, and the page did ask the factory. After the route is removed, a reload reads "Verified" with the badge | FAIL: received `Verified ENS V2 permissioned registry` | pass |
| 4 | the .eth registry keeps its Official label and badge | **Guard.** `.eth` reads "Official ENS(v/ V)2 .eth registry", with the badge | pass (guard) | pass |

Tests 1 to 3 fail on the label assertion that encodes the bug, not on a timeout
or setup step. Test 4 is a guard and passes on both builds.

**Not covered by e2e:**

- **Untrusted implementation.** The untrusted list is mainnet-only, so
  "Untrusted ENSv2 permissioned registry" can't show on the Sepolia fork. The
  `describeRegistryContract` unit test covers it, as does manual step M4.
- **Root registry label.** Unchanged apart from the copy. Covered by the unit
  test.
- **Resolver page copy.** "Verified ENSv2 owned resolver" is a copy change only.
- **Refetch in flight.** `settledVerification` is unit-tested. In the browser,
  the pending state is the same plain label test 3 asserts.

---

## 3. Results

Run on the PR merged onto `origin/main` (`bc0f7c1e6`) in a worktree. The stack
was the local Sepolia fork (anvil, alto, paymaster, mockestrator), with
`E2E_MOCK_BIGNAME=true`.

| Check | PR build | Pre-fix (app files reverted to `origin/main`) |
|---|---|---|
| `WEB-2332` describe (4 tests) | 4 passed (22s) | 3 failed (tests 1 to 3, on the label), 1 passed (guard) |
| Portal unit tests, `src/features/registry` and `src/features/resolver/utils` | 52 files, 514 passed | not applicable |
| `pnpm typecheck` (portal, e2e) | clean | not applicable |
| biome on the PR's files | clean | not applicable |
| Portal smoke (`test:portal-smoke`) | 51 passed, 4 skipped, 1 failed. The failure was `registration.spec.ts` "switching to a different name mid-flow…", a timeout waiting for SendTransaction, in a flow this PR doesn't touch. It passed when re-run alone (21s). The new `@smoke` test passed | not applicable |
| Whole `registry-upgrade.spec.ts` | 22 passed, 1 failed. The failure was Case B "v2, 8 subnames", with `NonceTooLowError` in setup: another session's e2e run was sending from the shared anvil account at the same time. It passed when re-run alone (24s) | not applicable |

---

## 4. Manual plan

**Setup.**

```sh
docker compose -f e2e/infra/docker-compose.yml up -d anvil alto paymaster mockestrator
bash e2e/infra/scripts/fund-account.sh 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
pnpm --filter portal dev -- --port 3001
OWNER=user STATE=active pnpm --filter @ens-apps/e2e seed:name
```

On a fork without a bigname indexer, `/registry/<address>` shows "Registry not
found". Run M1 to M3 against Sepolia or mainnet (`edge` or a preview deploy).

| # | Steps | Pass |
|---|---|---|
| M1 | Register a V2 name, open its Registry tab, deploy a registry, then open that registry's page | Type reads "Verified ENSv2 permissioned registry", with the badge |
| M2 | Open the page of a registry on an outdated implementation (one with "Upgrade required" on its name's Registry tab) | Type reads "ENSv2 permissioned registry", with no badge. The upgrade notice still shows |
| M3 | Open `/registry/<.eth registry>` | "Official ENSv2 .eth registry", with the badge |
| M4 | Mainnet: open a registry on an implementation from the untrusted list, e.g. one under `0xFAA23592ACA10A6d8875b18eA86954e8EB6d8d72` | "Untrusted ENSv2 permissioned registry", with no badge, and the warning |
| M5 | DevTools, Network: block requests to the RPC URL, then reload a registry from M1 | The plain label and no badge, never "Verified". Unblock, then reload: "Verified" is back |
| M6 | Open a registry from M1, switch to another tab, then come back | The label doesn't flicker on focus |

---

## 5. Findings

None. The PR does what its description says on every path tested.

| # | Severity | Finding |
|---|---|---|
| I1 | Info | The PR description says "Not checked in the browser". Tests 1 to 3 now check it in the browser on the fork |
| I2 | Info | While the factory read is pending, a genuine registry reads plain for a moment, then "Verified". That is by design (fail-closed), not a defect |
