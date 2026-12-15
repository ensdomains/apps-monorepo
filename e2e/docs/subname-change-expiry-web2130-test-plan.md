# WEB-2130: Change a subname's expiration from the Subnames tab, QA test plan and report

PR: [#1823 Change a subname's expiration from the Subnames tab (WEB-2130)](https://github.com/ensdomains/apps-monorepo/pull/1823)
App: **portal / explorer** (`apps/portal`, `:3001`)
Spec: `e2e/projects/portal/tests/subnames.spec.ts` (the `WEB-2130` describe)

---

## 1. Change surface

**Before.** An ENSv2 parent's Subnames tab listed its subnames with no expiry,
and a subname's own expiry could not be moved from the app.

**After.**
- An "Expiration" column shows when each ENSv2 subname stops resolving: the
  earlier of its own date and the first name above it to expire, naming that
  name, as the other lists do since WEB-2122 (#1716).
- A button beside Delete opens "Change expiration". It shows the subname's own
  date and a duration or date picker (1 year by default), then signs the
  registry's `renew(id, expiry)`. The new date is counted from the current
  expiration's UTC day.
- The button shows only where `renew` can succeed: the subname has an
  unlapsed expiry of its own, and the account holds `ROLE_RENEW` at the
  registry root or on that subname.
- A subname with no expiry of its own gets a greyed-out hint instead. It says
  the subname stays active as long as the name above it, and to extend that
  name.

| File | Role | Change |
|---|---|---|
| `routes/$name/subnames.tsx` | Reader / gate | Root `ROLE_RENEW`, then per-row roles only for rows that could move later; parent expiry; opens the dialog |
| `features/names/components/SubnamesTable.tsx`, `NameExpiry.tsx` | UI | Expiration column, `ChangeExpirationControl`, shared `BlockedActionHint` and `DeleteControl` |
| `features/registry/components/ChangeSubnameExpiry.tsx` | UI / writer | The dialog and the transaction step |
| `features/registry/hooks/useExtendSubnameExpiryMutation.ts`, `utils/extend-subname-expiry.helpers.ts` | Writer | `renew(id, expiry)` and the refresh after it |
| `features/registry/utils/subnameExpiry.ts` | Rule | `canExtendExpiry`, `canChangeSubnameExpiration`, `getExtendedExpirySeconds`, `getChangeExpirationBlockedReason` |
| `features/profile/hooks/useSubnames.ts`, `utils/names/addressNames.ts`, `RegistryLabelsTable.tsx` | Reader / UI | Rows carry `expiryDate`; the labels table shares the expiry pieces |

**What must still work:** Delete on the same rows; ENSv1 subname tables, which
get no column and no button.

---

## 2. Automated coverage

The PR's unit tests cover the rules, the call builder and the table with
mocked reads. These e2e tests reach:
- roles granted on-chain at the registry root and on a single subname;
- the real `renew` transaction, with the registry's own `getExpiry` as the
  oracle;
- a subname deleted and registered again. Its roles live under a newer
  resource version, while each row's id is built from the labelhash
  (`resourceIdForName`).

Seed for each test: a three-year 2LD with a subregistry, where 'owner' holds
every role at the root. Under it:
- `dated`, expiring two years before the parent;
- `other`, the same;
- `bare`, with no expiry of its own.

| # | Test | What it proves | Pre-fix | PR |
|---|---|---|---|---|
| 1 | shows each subname’s expiration, and offers the change only to a renewer of a dated subname | `dated` shows its own date (UTC day); `bare` shows the parent's date with "· Expires with {parent}" and links it. The root renewer gets "Change the expiration of {name}" on `dated` and `other`, and on `bare` the exact hint "Can’t change the expiration of {name}: This subname has no expiration date of its own…". A stranger and a disconnected visitor (fresh browser context) get no change and no hint | FAIL: the row has no date | pass |
| 2 | moves a subname’s expiry on-chain from the Subnames tab | Change, Save, `tx-change-subname-expiration`. `getExpiry` moves exactly one calendar year from the expiry's UTC day, stays before the parent, and `other` is untouched. After a reload the row shows the new date | FAIL: no change button | pass |
| 3 | offers the change to an account granted ROLE_RENEW on one subname, on that row only | `grantRoles` on `dated` only: the grantee gets the button on `dated` and not on `other` | FAIL: no button | pass |
| 4 | offers the change to a ROLE_RENEW holder on a subname that was deleted and registered again | `unregister` `dated`, register it again, grant `ROLE_RENEW` on it: the grantee still gets the button. This tests the PR's own concern about labelhash-built ids. The registry resolves them to the current version, so the role read and `renew` both find it | FAIL: no button | pass |

All four skip in CI. The table's rows come from bigname, and the route mock
serves every list empty, so they run against a local bigname
(`E2E_MOCK_BIGNAME=false`). That is why there is no `@smoke` test for this PR.

Test 2's pre-fix failure is the explicit `toBeVisible` before the click,
added after the first pre-fix run timed out on the click instead.

**Not covered by e2e.** The duration or date picker's other spans (the
calendar-day count is the PR's unit-tested `getExtendedExpirySeconds`). A
subname whose own expiry has lapsed (needs time travel). ENSv1 tables
(unit-tested). Narrow-screen cards.

---

## 3. Results

PR head `c4ddcaf` (#1823 rebased onto `main` after #1716 merged as `304b725`),
checked out in a worktree (a fast-forward from `main`).

- **New e2e tests:** 4/4 pass on the PR build and fail pre-fix. Pre-fix = the
  PR's 10 non-test app files reverse-applied against `304b725`.
- **`subnames.spec.ts` in full** on the PR build against a local bigname: 12
  passed, 1 failed. The failure is D9 "a shared registry resolves every label
  identically…" at the `Deploy` click, which fails the same way on `main`.
- **Portal smoke set** (mock): 46 passed, 4 skipped.
- **Unit tests** in the touched areas: 418/418 passed. Typecheck is clean in
  `apps/portal` and `e2e`.
- **Refresh after a change:** the Subnames row showed the renewed date 0.01s
  after the transaction, with no reload. The subnames list endpoint
  (`/v1/names/{name}/subnames`) sends no `cache-control`, so WEB-2316 (stale
  name detail after a write) does not affect this tab. Test 2 still reloads
  only after 60s, so it stays correct if that header changes.

---

## 4. Manual test plan

### Setup

```sh
docker compose -f e2e/infra/docker-compose.yml up -d anvil alto paymaster mockestrator
docker compose -f e2e/infra/docker-compose.yml --profile bigname up -d   # local bigname on :5660; image build in e2e/infra/bigname/README.md
bash e2e/infra/scripts/fund-account.sh 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
cp apps/portal/.env.ci apps/portal/.env
echo 'VITE_BIGNAME_API_URL=http://127.0.0.1:5660' >> apps/portal/.env
pnpm --filter portal dev -- --port 3001
OWNER=user2 STATE=active pnpm --filter @ens-apps/e2e seed:name   # someone else's name, for M6
```

ENSv2 subname creation is gated in the UI, so build a parent with `dated`,
`other` and `bare` with the e2e fixture. Its log prints each name
(`[makeSubname] created …`):

```sh
E2E_MOCK_BIGNAME=false pnpm --filter @ens-apps/e2e test:portal -- -g "offers the change only to a renewer"
```

Use a browser wallet on the local fork holding the `user` key (the parent's
owner and registry admin).

### Steps

| # | Step | Pass |
|---|---|---|
| M1 | Open `/<parent>/subnames` | An "Expiration" column. `dated` and `other` show their own date; `bare` shows the parent's date with "· Expires with {parent}" |
| M2 | Hover the greyed control on `bare` | The tooltip says it has no expiration of its own, stays active as long as {parent}, and to extend {parent}. Clicking it opens nothing |
| M3 | Click the change control on `dated`, keep 1 year, Save, approve | The dialog shows `dated`'s own date, then the transaction step lists "New expiration". After it lands, `cast call <registry> "getExpiry(uint256)(uint64)" <labelhash>` is one calendar year later, and the row shows the new date |
| M4 | Disconnect, or switch to a wallet with no roles | No change control and no hint on any row; Delete is gone too |
| M5 | From the owner, `grantRoles` `ROLE_RENEW` on `other` only to a second wallet, then connect it | The change control on `other` only |
| M6 | Open the seeded user2 name's Subnames tab with your wallet | No change controls |

---

## 5. Findings

| # | Severity | Finding |
|---|---|---|
| F1 | Info | No `@smoke` test: the table lists rows only from bigname, which the CI route mock serves empty |
| F2 | Info | The PR's follow-up note (per-row role reads use labelhash-built ids, so a re-registered subname's roles might be missed) does not happen: test 4 passes, because the registry resolves those ids to the current version |
| F3 | Info | WEB-2316 (bigname name detail cached after a write) does not affect this tab: the subnames list endpoint sends no `cache-control` (§3) |
| F4 | Info (existing) | D9 "a shared registry resolves every label identically…" times out clicking `Deploy` on `main` as well |
