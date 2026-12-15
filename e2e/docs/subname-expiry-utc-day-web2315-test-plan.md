# WEB-2315: A picked subname expiry keeps its day, QA test plan and report

PR: [#1860 fix(portal): store a picked subname expiry at midday UTC on that day](https://github.com/ensdomains/apps-monorepo/pull/1860)
App: **portal / explorer** (`apps/portal`, `:3001`)
Spec: `e2e/projects/portal/tests/subnames.spec.ts` (the `WEB-2315` describe)

---

## 1. Change surface

**The bug.** Create subname's "Set expiration" counted the picked span in the
viewer's **local** calendar days, from `Temporal.Now.plainDateISO()`, and
added them to the current moment. The lists, the home card and the registry
labels table show the expiry's **UTC** day. Wherever the local date differed
from the UTC date, the stored day was one off from the day picked.

Raised in review on #1716, and reproduced there (F5 in the
[WEB-2122 plan](./subname-expiry-dates-web2122-test-plan.md)). #1799 lifted the
ENSv2 creation gate, so on `main` users could reach it.

**How a user reaches it:** create an ENSv2 subname with "Set expiration"
ticked, in the evening west of UTC or the morning east of it.

**The fix.** `getSubnameExpirySeconds(expiry, today)` stores **12:00 UTC on the
picked day** (`today` + the span's calendar days, at least one). Create subname
passes only the picker's `today`.
`getExtendedExpirySeconds` ("Change expiration", #1823, #1825) shares the
calendar-day count (`getSpanDays`) and still adds whole days to the current
expiry, so it is unchanged.

| File | Role | Change |
|---|---|---|
| `features/registry/utils/subnameExpiry.ts` | Writer rule | Midday UTC on the picked day; `getSpanDays` shared with `getExtendedExpirySeconds` |
| `routes/$name/create-subname.tsx` | Writer | Passes only `getStartOfToday()` |
| `test-utils/mockTimeZone.ts` | Test util | Also pins `Temporal.Now.plainDateISO()` to the zone |

**What must still work:** "no expiry of its own" (unticked) still sends
`max(uint64)`; "Change expiration" still moves an expiry by whole calendar days
from its UTC day.

---

## 2. Automated coverage

The PR's unit tests pin the reviewer's examples (UTC−8 at 20:00 and UTC+14 at
10:00) with a mocked zone and clock. These e2e tests reach:
- the real form and picker in a browser whose zone puts its date off the UTC
  date;
- the `createSubname` transaction;
- the registry's `getExpiry`, compared with the date the picker showed;
- the labels table.

The page's "today" comes from `Temporal`, which Playwright's clock does not
move. So the describe picks the browser zone from the real UTC hour: UTC+14
(`Pacific/Kiritimati`) from 11:00 UTC, UTC−12 (`Etc/GMT+12`) before it. Each
test first asserts the browser's local date is not the UTC date, so it cannot
pass vacuously in a zone where the bug doesn't show.

| # | Test | What it proves | Pre-fix | PR |
|---|---|---|---|---|
| 1 | stores a picked expiry at midday UTC on the day picked, where the local date is not the UTC date `@smoke` | "Set expiration", "Pick by date" (default date), Create. `getExpiry` is exactly 12:00 UTC on the date the picker showed. Runs under the route mock in CI | FAIL: picked December 3, 2027; stored `1827786292` (December 2 UTC) instead of `1827835200` | pass (also under the mock, ~18s) |
| 2 | the lists show the day that was picked | The same create, then the registry labels table shows the picked date | FAIL: "December 2, 2027" for a picked December 3 | pass |

Test 2 needs the new subname in the index, so it skips under the route mock.

**Not covered by e2e.**
- Unticked ("no expiry of its own"): the PR's unit tests and the WEB-2122
  manual check.
- Spans chosen with "Choose length": the same `getSpanDays`, unit-tested.
- "Change expiration": unchanged, covered by the WEB-2130 and WEB-2131 tests.

---

## 3. Results

PR head merged onto `origin/main` (after #1859) in a worktree; the run was in
`Pacific/Kiritimati` (UTC+14) at about 22:00 UTC.

- **New e2e tests:** 2/2 pass on the PR build and fail pre-fix on the
  assertion that encodes the bug. Pre-fix = the PR's 2 non-test app files
  reverse-applied against `main`. The smoke test also passes under
  `E2E_MOCK_BIGNAME=true`.
- **Probe:** the browser's local date was 2026-12-03 and its UTC date
  2026-12-02. "Pick by date" offered December 3, 2027, and the registry stored
  exactly `2027-12-03T12:00:00Z`.
- **Unit tests:** the PR's registry, names and create-subname tests, 464/464.
  Typecheck is clean.
- **`subnames.spec.ts` in full** on the PR build against a local bigname: 13
  passed, 1 failed. The failure is D9 "a shared registry resolves every label
  identically…" at the `Deploy` click, which fails the same way on `main`.
- **Portal smoke set** (mock): 48 passed, 4 skipped, including the new test.

---

## 4. Manual test plan

### Setup

```sh
docker compose -f e2e/infra/docker-compose.yml up -d anvil alto paymaster mockestrator
bash e2e/infra/scripts/fund-account.sh 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
cp apps/portal/.env.ci apps/portal/.env
pnpm --filter portal dev -- --port 3001
OWNER=user STATE=active pnpm --filter @ens-apps/e2e seed:name   # a 2LD you own
```

The 2LD needs a subregistry where your wallet holds `ROLE_REGISTRAR`. The
quickest way is the e2e fixture, which builds one and logs the names
(`E2E_MOCK_BIGNAME=false pnpm --filter @ens-apps/e2e test:portal -- -g "WEB-2315"`).
Use a browser wallet on the local fork holding the `user` key.
Change the machine's (or browser's) time zone so its date differs from the
UTC date: for example `Pacific/Kiritimati` after 10:00 UTC, or
`America/Los_Angeles` after 16:00 local.

### Steps

| # | Step | Pass |
|---|---|---|
| M1 | Open `/<name>/create-subname`, type a label, tick "Set expiration", click "Pick by date", note the date shown, Create | `cast call <registry> "getExpiry(uint256)(uint64)" <labelhash>` is 12:00 UTC on the noted date |
| M2 | Open `/registry/<registry>/labels` | The new label's Expiration is the noted date |
| M3 | Repeat M1 with "Set expiration" unticked | `getExpiry` is `18446744073709551615` (`max(uint64)`) |
| M4 | Repeat M1 in a zone whose date equals the UTC date | Still 12:00 UTC on the noted date |
| M5 | On a subname with its own date, "Change expiration" from its Ownership page | The new expiry is the old one plus whole days, at the same time of day (unchanged) |

---

## 5. Findings

| # | Severity | Finding |
|---|---|---|
| F1 | Low (trade-off, stated in the PR) | Midday UTC is the next morning in UTC+12 to +14 (New Zealand in summer, Tonga, Kiribati). The lists show the picked day, but the Ownership page and name page show local date and time. In `Pacific/Kiritimati`, a subname picked for December 3, 2027 shows "Dec 4, 2027 2:00am" on its Ownership page |
| F2 | Low (edge) | In UTC−12 just before local midnight, the shortest span stores a time only minutes ahead, so a slow transaction could be refused as an expiry in the past. UTC−12 has almost no population |
| F3 | Info (resolved) | The dev and e2e clock mismatch noted on WEB-2122 (F6: the picker's "today" from `Temporal`, the expiry from `Date.now()`) is gone: the stored value now comes only from the picker's `today` |
