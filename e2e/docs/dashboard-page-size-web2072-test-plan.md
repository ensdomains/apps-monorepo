# WEB-2072: My Names pages of 25, page in the URL, QA test plan and report

PR: [#1841 WEB-2072: Show 25 names per page in Manager My Names](https://github.com/ensdomains/apps-monorepo/pull/1841)
App: **manager** (`apps/manager`, `:3000`)
Specs: `e2e/projects/manager/tests/dashboard-names.spec.ts` (`WEB-2072: My Names pages hold 25 names and live in the URL`), `e2e/projects/manager/tests/bulk-renew.spec.ts` (`WEB-2072: bulk renew from a later dashboard page`)
Unit (PR's own): `pagination.test.ts`, `useDashboardNames.test.tsx`, `MyNamesList.test.tsx`, `getDashboardNames.test.ts`

---

## 1. Change surface

The dashboard's My Names list showed 5 names a page, held in component state.
The PR makes it 25 names a page and, in its second commit (`e61d41d55`), moves
the page into the URL as `?page=N`. The PR description still says URL sync is
out of scope (see Findings).

| File | Role | Change |
|---|---|---|
| `service/queries/getDashboardNames.ts` | Reader | `DASHBOARD_PAGE_SIZE` 5 → 25. Bigname reads stay 50 rows |
| `pagination.ts` | Validator | `getDashboardSearch`: `page` kept only when it is a safe integer above 1 |
| `routes/dashboard.tsx` | Route | `validateSearch: getDashboardSearch` |
| `useDashboardPage.ts` (new) | Writer / reader | Reads `page` from the URL; page buttons `navigate` (push); `useResetDashboardPage` replaces to page 1 when the list key (addresses, search, version, sort) changes |
| `useDashboardNames.ts` | Reader | `loadPage` is gone: a query reads the next bigname chunk until the current page is filled, so a direct link or Back to a late page also reads ahead |
| `components/MyNamesList.tsx` | UI | Uses the URL page and the reset hook |
| `components/NamesTable.tsx` | UI | Filter chips (Owned / Favorites) reset the page with replace |

**What unit tests don't reach:** the real route and its search validation,
real browser history (push vs replace, Back/Forward, reload), the bigname
chunk read a linked page needs, and whether selection and row actions survive
a page change that is now a router navigation.

---

## 2. Automated coverage

All dashboard tests use the bigname mock (`E2E_MOCK_BIGNAME=true`) with 55
names, so page 3 sits past the first 50-row read. Each asserts the exact rows
in order and the "Showing X-Y of 55" line, which pins the total. They don't
type in the search box unless the test is about search, because the search is
component state and typing resets the page. The renewal test mints two real
ENSv2 names on the fork and lists them on page 2 behind 25 mock-only fillers.

Pre-fix was run in two states: **main** (5 a page, state paging), and
**25/no URL** (main with only `DASHBOARD_PAGE_SIZE = 25`), which isolates the
URL behaviour.

| # | Test | What it proves | Pre-fix: main | Pre-fix: 25/no URL | PR |
|---|---|---|---|---|---|
| 0 | the dashboard pages and sorts the names bigname lists `@smoke` (PR's own, updated) | 25 on page 1, the last 5 on page 3 with `?page=3`, and the expiry sort returns to page 1 | FAIL: 1-5 | FAIL: URL stays `/dashboard` | pass |
| 1 | a dashboard link to page 3 opens the last 5 names, and a reload keeps them | Direct `?page=3` reads the second bigname chunk and lists names 51-55. A reload keeps it. Positive control: `?page=2` lists 26-50 | FAIL: 1-5 | FAIL: page 1 shown, `?page=3` ignored | pass |
| 2 | Back and Forward step through the pages the buttons opened | Buttons push entries: 1 → 2 → 3, Back → 2, Back → 1 (`/dashboard`), Forward → 2, with the right rows each time | FAIL: 5 rows | FAIL: no `?page=2` | pass |
| 3 | changing the list goes back to page 1 without a history entry | From `?page=2`, the V2 chip and then typing in the search each land on `/dashboard` with rows 1-25, and `history.length` doesn't grow (replace) | FAIL: 5 rows | FAIL at the `?page=2` setup step* | pass |
| 4 | a page value that is not a later page opens page 1 and drops it from the URL | `?page=` 0, 1, -2, 2.5, abc all show 1-25 on a clean `/dashboard` | FAIL: URL keeps `?page=0` | FAIL: URL keeps `?page=0` | pass |
| 5 | Back from a row action on page 2 returns to page 2 | Page-2 row → More options → Renew name → `/renew/<name>`; Back lands on `?page=2` with rows 26-50 | FAIL | FAIL: Back lands on `/dashboard` | pass |
| 6 | names picked on different pages stay picked across paging and Back, and all go to Renew | One name picked on page 1 and one on page 2 → "2 selected"; Back to page 1 keeps both, and the row still reads Deselect; the Renew dialog lists both and not an unpicked name | FAIL | FAIL: Back leaves the dashboard and drops the selection | pass |
| 7 | select all picks every renewable name, not only the 25 on the page | From page 2, Select all → "55 selected"; page 3 keeps 55 and its rows read Deselect. **Guard**: select-all always covered every page; this catches a remount dropping the selection | FAIL | FAIL at setup (`?page=2` ignored) | pass |
| 8 | two names picked on page 2 renew once each, and nothing on page 1 is charged (`bulk-renew.spec.ts`) | Real chain. Picks the two real names on page 2, pays with USDC through the smart-account intent; each expiry moves by one year (365-366 days) and only the two page-2 labels appear in the renewal calldata, in one intent | not run | FAIL at setup: `?page=2` shows the fillers | pass, 16s |

\* Going back to page 1 only exists with URL paging, so no pre-fix state
reaches the reset step itself.

Unit (PR's own): `getDashboardSearch` table, the hook reading a linked page
across three chunks, the component's history and account-switch reset, and
the 25-name first read. 318/318 dashboard unit tests pass.

---

## 3. Results

PR build (`c42db884a` merged onto `origin/main` `a792aeacb`):

- `pnpm typecheck`: manager and e2e pass.
- `biome check`: clean on the PR's files and both specs.
- Dashboard unit tests: 30 files, 318 tests pass.
- e2e: tests 0-8 pass; test 1 took 49s, tests 2-7 took 6-13s each, and test 8
  (the real renewal) took 16s. The existing "your profile splits the names you own from the ones you
  manage" test still pages the address profile 5 at a time (11 pages).

Run with `--no-deps`: the portal checks in the `harness-manager` project
failed locally, and none of these tests depend on them.

**Stack notes:** the local mockestrator held a stale executor at
`0x8a52…C256` that has no `mockFill`, so every first-deploy smart-account
intent reverted (HTTP 500, "Renewal failed"). Recreating the mockestrator
(`docker compose -f e2e/infra/docker-compose.yml up -d --no-deps --force-recreate mockestrator`)
fixed it. Moving anvil's clock to wall time didn't change anything.

---

## 4. Manual plan

**Setup**
```sh
docker compose -f e2e/infra/docker-compose.yml up -d anvil alto paymaster mockestrator
bash e2e/infra/scripts/fund-account.sh 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
pnpm --filter manager dev
```
Use a wallet holding more than 50 names (on Sepolia a QA wallet, or locally a
real bigname with names seeded by
`OWNER=user STATE=active pnpm --filter @ens-apps/e2e seed:name`, run repeatedly).

| # | Step | Pass |
|---|---|---|
| 1 | Open `/dashboard` | 25 rows, "Showing 1-25 of N", URL has no `page` |
| 2 | Go to page 2, then page 3 | URL `?page=2`, then `?page=3`; rows change each time |
| 3 | Browser Back twice, then Forward | Page 2, page 1 (`/dashboard`), page 2; rows match each URL |
| 4 | Reload on `?page=3` | Still page 3 with the same rows |
| 5 | Paste `/dashboard?page=3` into a new tab | Opens page 3 directly (names beyond the 50th load) |
| 6 | On page 2, change the sort, type in the search, click V1/V2, click Favorites then Owned | Each lands on page 1 with no `page` in the URL; Back does not return to page 2 of the old list |
| 7 | `?page=0`, `?page=abc`, `?page=2.5` | Page 1, URL cleaned |
| 8 | On page 2, open a row's menu → Renew name, then Back | Returns to page 2 |
| 9 | Pick one name on page 1 and one on page 2, go back to page 1, open Renew | "2 selected"; the dialog lists both |
| 10 | Select all on page 2 | "N selected" (every renewable name), kept on page change |
| 11 | Renew two names picked on page 2 | Both expiries move by the chosen duration; no other name is charged |
| 12 | Switch connected account on page 2 | Back to page 1 |
| 13 | Open an address profile with more than 5 names | Still 5 a page |

---

## 5. Findings

| # | Severity | Finding |
|---|---|---|
| F1 | Medium (scope) | The PR description says page/size URL sync is excluded, but commit `e61d41d55` adds `?page=N` with history entries. Either the description is stale or the commit goes beyond the agreed scope |
| F2 | Low | An out-of-range page (`?page=99` with 55 names) shows the last page ("51-55 of 55") but keeps `page=99` in the URL, and reads the whole portfolio from bigname before showing it |
| F3 | Low (test, pre-existing) | `bulk-renew.spec.ts` B26 clicks "Confirm" in the renew dialog; the intent route now reads "Sign approval". B26 only runs against a real local bigname, so it skips everywhere and nobody notices |
