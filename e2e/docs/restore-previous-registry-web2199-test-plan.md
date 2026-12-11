# WEB-2199: Who controls the previous registry before restoring it, QA test plan and report

PR: [#1886 Show who controls the previous registry before restoring it](https://github.com/ensdomains/apps-monorepo/pull/1886)
App: **portal / explorer** (`apps/portal`, `:3001`)
Spec: `e2e/projects/portal/tests/transfer.spec.ts` (the `WEB-2199` describe), with bigname mock support in `e2e/helpers/mock-bigname.ts`

---

## 1. Change surface

**The bug.** On a detached name's Registry page, "Restore previous registry"
pointed the name back at the registry it used to point at. It said nothing
about who controls that registry, and skipped the checks a pasted registry
gets.

**How a user reaches it:** a name is transferred with "Detach the registry"
on. The new holder opens `/<name>/registry`, sees "Registry detached", and
restores. The subnames then live in a registry the previous holder still
controls. The same button also pointed a name at a registry running an
outdated implementation, which has to be upgraded before a name can use it.

**The fix.**

| File | Role | Change |
|---|---|---|
| `registry/components/v2/RestorePreviousRegistry.tsx` | UI and writer | Lists the previous registry's root role holders (bigname `/v1/permissions`), says when the connected account is not one of them, when nobody holds them, and when the list may be partial. Shows `UntrustedRegistryAlert`. Blocks the restore while the registry needs an upgrade (`getStorageAt` on the EIP-1967 slot), and while that check loads or has failed. Waits for the holder list; a failed holder read does not block. `onStart` re-checks the upgrade gate before sending |
| `registry/utils/registryRoleAccess.ts` | Reader | New `isRootRoleHolder(holders, account)` |
| `registry/BEHAVIOUR.md` | Doc | The upgrade rule for a restore |

**What must still work:** anyone with Set Subregistry on the name can still
restore a current-implementation registry, whoever controls it. The warning
informs; it doesn't block.

**What the PR's own tests don't reach:** every read is stubbed in
`RestorePreviousRegistry.test.tsx`. Nothing runs a real detach, the real role
read, the real implementation-slot read, or a restore landing on chain.

---

## 2. Automated coverage

Setup is on chain: `user` registers the name, deploys a `UserRegistry` under
it, and clears the link with `setSubregistry(label, 0)`. CI has no indexer, so
there the bigname mock serves two things:

- the name's subregistry history: a link to that registry, then a clear, both
  in the name's current registration. This is what makes the notice offer a
  restore.
- the registry's root role holders.

With `E2E_MOCK_BIGNAME` not `true`, the describe skips the mock and waits for
the local bigname to index the same writes (`waitForIndexedBlock`). Each test
checks the holder list against the registry's on-chain `roles(0, account)`. Everything else is real: the Set Subregistry role read,
the implementation slot behind the upgrade gate, and the restore transaction.
Holders are matched by the badge's `/addr/<address>` link, not by the primary
name it shows.

| # | Test | What it proves | Pre-fix | PR |
|---|---|---|---|---|
| 1 | shows the previous holder still controls the registry, then restores it on chain | The exact report: `user` detaches, then transfers the name to `user2`. **Disconnected:** the notice lists `user` as the only holder, says "Connect a wallet…", and singles out nobody. **As `user2`:** "Your connected account is not one of them…" with the name in the sentence; the button stays enabled; the restore runs; `getSubregistry` on chain is the previous registry again. The disconnected step is the control for the "not one of them" line | FAIL: `the account that controls the previous registry must be listed before the restore` (no holder list) | pass |
| 2 | restores without a warning when the connected account controls the previous registry | Manual step M2. `user` detaches a registry it deployed and is connected. `user` is listed, the restore is enabled, and only then is the absence of "not one of them" asserted. The restore lands on chain | FAIL: `the connected account must be listed as controlling the previous registry` | pass |
| 3 | keeps the restore disabled while the previous registry has to be upgraded `@smoke` | The previous registry runs `UserRegistry` v1 (Sepolia's outdated implementation). With the notice and button up, the page says "This registry has to be upgraded before a name can use it, so it can't be restored." and the button is disabled. The connected deployer is listed and isn't told they're not a holder. Tests 1 and 2 are the positive control: there, a current-implementation registry is restorable | FAIL: `a registry on an outdated implementation must not be restorable`; the pre-fix screenshot shows an enabled "Restore previous registry" | pass |

All three fail on the assertion that encodes the bug, not on a timeout or setup.

**Not covered by e2e:**

- **Untrusted implementation.** `isUntrustedRegistryImplementation` lists
  mainnet implementations only, so the "Untrusted registry" alert can't show
  on the Sepolia fork. Unit test only.
- **No holders, partial list, failed reads, gate closing while the dialog is
  open.** Each needs only a different mock answer or a failed request.
  Repeating them in e2e would only re-check the mock, so the PR's unit tests
  cover them.

---

## 3. Results

Run on the PR merged onto `origin/main` (`40f46a35e9`) in a worktree, with
bigname mocked as in CI (`E2E_MOCK_BIGNAME=true`) unless stated. Pre-fix means the PR's two
app files reverted to `origin/main`.

- New e2e tests, bigname mocked as in CI: 3/3 pass on the PR build. Pre-fix,
  all 3 fail on the assertion that encodes the bug (see the table).
- The same 3 against the **real local bigname** (`E2E_MOCK_BIGNAME=false`,
  portal on `VITE_BIGNAME_API_URL=http://127.0.0.1:5660`, no mock request
  logged): 3/3 pass on the PR build, and 3/3 fail pre-fix on the same
  assertions. bigname's own history for test 1's name shows the link, the
  clear and the restore, all in one registration.
- `transfer.spec.ts` in full on the PR build (before test 2 was added): 75 passed, 6 failed (13.9m).
  The 6 also fail on plain `origin/main`, with this PR's app files and the
  mock change both reverted: F3, F9, F14, F13 ×2 and F20 (E2E-010). See F1.
- Portal smoke (`test:portal-smoke`) on the PR build: 46 passed, 3 failed,
  4 skipped (11.8m). The new `@smoke` test passed (3.9s). The 3 failures (V2
  Extend, multi-name Extend B21, WEB-2122 subname expiry) also fail on plain
  `origin/main`. See F1.
- Unit tests: `RestorePreviousRegistry.test.tsx` and
  `registryRoleAccess.test.ts`, 46/46.
- Typecheck is clean in `apps/portal` and `e2e`. `biome check` is clean on the
  PR's files. On the e2e files it reports 4 warnings, all on lines this change
  doesn't touch.

---

## 4. Manual plan

**Setup.** Local stack per `e2e/docs/local-e2e-stack.md`, explorer on
`:3001` against real bigname (`VITE_BIGNAME_API_URL=http://127.0.0.1:5660`),
no mock wallet. Two wallets: A (the first holder) and B (the new holder).

**Seed a name for A:**

```sh
OWNER=user STATE=active pnpm --filter @ens-apps/e2e seed:name
```

### M1. New holder restores a registry the previous holder controls

1. As A, open `/<name>/registry`, Configure registry, and deploy one. Wait for
   bigname to show it.
2. As A, open `/<name>/ownership/transfer`, enter B, turn on "Detach the
   registry", and transfer.
3. Disconnect and open `/<name>/registry`. **Pass:** "Registry detached"; below
   it, "These accounts hold root roles on the previous registry, so they
   control it:" lists A (by primary name, or address if A has none); "Connect a
   wallet holding the Set Subregistry role to restore it."; no "not one of
   them" line.
4. Connect B and reload. **Pass:** the same list, plus "Your connected account
   is not one of them. If you restore it, the subnames of `<name>` will be in a
   registry you don't control."; "Restore previous registry" is enabled.
5. Restore and confirm in the wallet. **Pass:** one transaction; the page
   shows the registry under the name again; Etherscan or `cast call` shows
   `getSubregistry(label)` is the registry from step 1.

### M2. The connected account controls the previous registry

1. As A, Configure registry on a fresh name, then clear it
   (`setSubregistry(label, 0)` from the Roles flow or `cast send`).
2. Open `/<name>/registry` as A. **Pass:** A is listed; there is **no** "not
   one of them" line; the restore is enabled and works.

### M3. Outdated implementation

1. Point a detached name's previous registry at an outdated implementation
   (on the fork: deploy with `UserRegistry` v1,
   `0x9BD8a88719068D09ecee662f36C0E3856708366a`).
2. Open `/<name>/registry`. **Pass:** "This registry has to be upgraded before
   a name can use it, so it can't be restored."; the button is disabled.
3. Throttle the RPC in DevTools and reload. **Pass:** while the check loads,
   "Checking the previous registry..." with the button disabled. Block the RPC
   host: "Couldn't check whether the previous registry has to be upgraded.
   Refresh the page to try again." and the button stays disabled.

### M4. Holder list unavailable

1. Block the bigname host in DevTools and reload a detached name's Registry
   page. **Pass:** "Couldn't check who controls the previous registry. Refresh
   the page to try again."; the restore is still available to a Set
   Subregistry holder.

### M5. Mainnet: untrusted implementation

1. On mainnet, find (or make) a detached name whose previous registry runs
   `0x75FF9AdBcFcE2469B097AC68f6Ae650EaE1351Bb` or
   `0xFAA23592ACA10A6d8875b18eA86954e8EB6d8d72`. **Pass:** the "Untrusted
   registry" alert, with "Restore it only if you trust whoever can upgrade
   it.".

### M6. Phone width

Repeat M1 step 4 at 390px wide. **Pass:** the badges wrap, and nothing
overlaps the button.

---

## 5. Findings

No defect found in the PR.

| # | Severity | Finding |
|---|---|---|
| F1 | n/a (not this PR) | Nine portal e2e tests fail on plain `origin/main` against this stack. Six are in `transfer.spec.ts`. F3 and both F13 tests: the strict `heading 'Ownership'` locator now also matches "No ownership history", or "Connect your wallet" is missing. F9: "Transfer name" never enables. F14: the retry sends no request. F20: the known E2E-010. Three are smoke: the V2 Extend and B21 Extend buttons can't be clicked, and WEB-2122 has no "Expires" row. Smoke runs on every portal PR, so this is worth a separate look |
| F2 | Info | The untrusted-implementation alert can't be exercised on Sepolia: the untrusted list is mainnet-only. Covered by the unit test and manual step M5 |
| F3 | Info | Against the real local bigname, every registry's `/v1/permissions` answer is `completeness: partial` with `ens_v2_registry_operators` unlisted, even for a freshly deployed registry with one holder. So "Some roles inherited from a parent registry or granted by this registry's contract may not be listed." shows on every restore notice. That matches the registry Roles table and the PR description; it's noted because the hedge then carries no signal for the user |
