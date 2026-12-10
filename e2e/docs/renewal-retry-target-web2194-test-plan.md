# WEB-2194: A retried renewal counts as landed only at the paid target, QA test plan and report

PR: [#1847 fix(manager): count a retried renewal as landed only once the expiry reached the paid target](https://github.com/ensdomains/apps-monorepo/pull/1847)
App: **manager** (`apps/manager`, `:3000`)
Spec: `e2e/projects/manager/tests/profile.spec.ts` (`Renewal retry counts a renewal as landed only at the paid target (WEB-2194)`)

---

## 1. Change surface

**The bug.** After a failed renewal, **Try Again** re-reads the name's expiry
to tell whether the failed attempt landed after all, so it doesn't charge
twice. It counted *any* increase over the starting expiry as "landed". If the
expiry moved for another reason, such as an earlier, shorter renewal landing
late or someone else renewing the name, a single renewal showed
**Renewal Complete!** without renewing anything, and a bulk retry dropped the
name.

**How a user reaches it:** start a 1-year renewal on `/renew/<name>`, have it
fail (the orchestrator refuses the intent, or the wait errors). Meanwhile a
shorter renewal of the same name lands. Click **Try Again**: before the fix
the page reports success, the user has paid nothing, and the name is extended
only by the other renewal.

| File | Role | Change |
|---|---|---|
| `features/renew/utils/renewalTarget.ts` | Validator (new) | `hasReachedRenewalTarget`: `expiry >= currentExpiry + duration` |
| `features/renew/state/renewalUi.machine.ts` | Reader | the `alreadyRenewed` guard of `checkingRenewed` uses it with the submission's `duration` |
| `features/bulk-renew/hooks/useBulkRenewSubmit.ts` | Reader | `findAlreadyRenewed` (used by `recordLandedRenewals` on a bulk retry) uses it with each item's `duration` |
| `features/bulk-renew/types.ts` | Docs | `RenewItem.currentExpiry` comment |
| `renewalTarget.test.ts`, `renewalUi.machine.test.ts`, `useBulkRenewSubmit.test.ts` | PR tests | the boundary table, and one wiring test per path with mocked expiry reads |

**Expiry sources.** Single renewal: the starting expiry (route loader) and the
re-read both come from `profileExpiryQuery(name, protocol)`, so V1 and V2 each
compare like with like. Bulk: the starting expiry is the index's
`domain.expiryDate` (seconds), and the re-read is the chain (`getExpiry(…, 'v2')`).

---

## 2. Automated coverage

### What the PR's own tests don't reach

The PR's tests mock the expiry read and the submit actors. They don't run the
renewal page, the orchestrator round trip or a real registry. These tests run
the real machine against the fork: the orchestrator refuses the app's intent
(`POST /orchestrator/intent-operations` → 500) until the page shows
**Renewal Failed**, and a third party (`user2`) renews the name straight on the
`ETHRegistrar` while the page waits.

**Oracles:** the registry's `getExpiry`; the duration the app paid for,
decoded from the refused intent's own `renew((string,uint64,bytes32),address)`
calldata (31,557,600 s for the default "1 year"), not assumed; and the number of
intent submissions after **Try Again**.

### e2e (real browser, real chain, bigname mocked)

| # | Test | What it proves | Pre-fix | PR |
|---|---|---|---|---|
| 1 | `Try again renews when the expiry moved, but only by a shorter renewal` **@smoke** | The report repro. After the refused intent the expiry is unchanged; a 28-day third-party renewal lands; Try Again sends one new intent and the expiry ends at start + 28 days + the paid duration | FAIL on the expiry assertion: the page showed "Renewal Complete!", expected `1833114484`, received `1801556884` (start + 28 days only, nothing paid) | pass, ~15 s |
| 2 | `Try again does not pay twice when the expiry reached the paid target (guard)` | Positive control for the "landed after all" path the check exists for: a third party renews by exactly the paid duration (the failed attempt landing), Try Again shows "Renewal Complete!" with **no** new intent, and the expiry is start + paid duration, once | pass (guard: unchanged behaviour) | pass, ~12 s |

Test 1 fails on the assertion that encodes the bug, not on a timeout or setup
step. Test 2 is a guard and is expected to pass on both builds: it pins that
the fix didn't turn "landed" into "pay again" at the exact `>=` boundary.

### Unit (vitest)

The PR's own tests cover the boundary table (`renewalTarget.test.ts`: unchanged,
target − 1 s, target, past target, no expiry) and one wiring test per path. No
unit tests were added. Run: `src/features/renew` and `src/features/bulk-renew`,
28 files, 266 tests, all pass.

### Not covered by e2e

- **Bulk renewal retry.** The dashboard's bulk renewal needs the real bigname
  index to list names, so its specs skip in CI (`bulk-renew.spec.ts`,
  `migration-time.spec.ts` B9/B10). The PR's `useBulkRenewSubmit` wiring test
  covers it; the manual plan below covers it by hand.
- **V1 renewal (`/renew-v1`).** Same machine and guard; the expiry source is
  the V1 registrar on both sides.

---

## 3. Results

Run 2026-12-08 against the local fork (pinned block 12125900, `E2E_MOCK_BIGNAME=true`,
smart-account signer), PR #1847 merged onto `origin/main` `43d095cac`.

| Check | Result |
|---|---|
| `pnpm typecheck` (manager, e2e) | pass |
| vitest `src/features/renew src/features/bulk-renew` | 266/266 pass |
| biome on touched files | 1 warning, pre-existing (`submit` complexity 16 in `useBulkRenewSubmit.ts`, a function the PR doesn't change) |
| WEB-2194 tests, PR build | 2/2 pass |
| WEB-2194 tests, pre-fix (machine, bulk hook and types reverted to `origin/main`) | test 1 FAIL on the bug assertion, test 2 pass (guard) |

---

## 4. Manual plan

### Setup

```sh
# stack: anvil (pinned), alto, paymaster, mockestrator
SEPOLIA_FORK_BLOCK=$(cat e2e/infra/fork-block) docker compose -f e2e/infra/docker-compose.yml up -d --no-deps anvil
docker compose -f e2e/infra/docker-compose.yml up -d --no-deps alto paymaster mockestrator
bash e2e/infra/scripts/fund-account.sh 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
pnpm --filter manager dev -- --port 3000
```

Seed a V2 name owned by the connected wallet (or register one in the manager):

```sh
OWNER=user STATE=active pnpm --filter @ens-apps/e2e seed:name
```

To make the renewal fail once, block `*/orchestrator/intent-operations` in the
browser devtools (Network → right-click → Block request URL), and unblock it
before Try Again.

### Single renewal

1. Open `/renew/<name>`, keep **1 year**, note the "expiring on" date.
   **Pass:** the date is one year past the current expiry.
2. With intent submission blocked, **Continue to payment** → USDC → **Renew name**.
   **Pass:** "Renewal Failed" with **Try Again** and **Back to Quote**; the
   name's expiry on chain is unchanged.
3. From another wallet (or the Explorer as a third party), renew the same name
   for **28 days**. **Pass:** the expiry moved by exactly 28 days.
4. Unblock, click **Try Again**. **Pass:** a new intent is sent and signed,
   "Renewal Complete!" shows, and the expiry on chain is the original expiry
   + 28 days + 1 year. *Pre-fix:* "Renewal Complete!" with no intent, expiry
   at +28 days only.
5. Repeat 1–2 on a fresh name; in step 3 renew it for exactly the app's
   1-year duration (31,557,600 s). Click **Try Again**. **Pass:** "Renewal
   Complete!" with no new intent and no charge; the expiry moved by one year,
   not two.

### Bulk renewal (needs the real bigname index)

6. On the dashboard, select two V2 names → **Renew** → 1 year → USDC →
   **Confirm**, with intent submission blocked. **Pass:** the dialog shows the
   failure with **Try again**; neither expiry moved.
7. Renew one of the two for 28 days from another wallet. Unblock, **Try again**.
   **Pass:** both names are renewed by the dialog (each ends at its own start
   + 1 year, the 28-day one also + 28 days). *Pre-fix:* the 28-day one is
   skipped as "already renewed".

---

## 5. Findings

| # | Severity | Finding |
|---|---|---|
| 1 | none | No defect found in the change. The regression test fails pre-fix and passes with the PR; the "landed after all" path still avoids a second charge at the exact target. |
| 2 | low–medium, pre-existing, not this PR (reproduced) | Bulk retry compares the chain's expiry with the **index's** starting expiry (`bulkRenewSelection.ts` `domain.expiryDate`). When the index lags a renewal of at least the bulk duration that landed before the dialog opened, Try again skips the name: the retry intent renews only the other names, and the dialog still says "Renewal Complete" and lists the skipped name with dates and a subtotal. Its expiry does not move and it is not charged. Reproduced with the bigname mock holding the pre-renewal expiry (3-year earlier renewal, bulk 1 year = 31,622,400 s): moved 0 s on both `origin/main` and the PR build. The PR narrows the trigger from "any increase" to "an increase of at least the paid duration". |
