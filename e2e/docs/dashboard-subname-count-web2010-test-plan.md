# My Names subname counts (WEB-2010, #1880): test plan

## Change surface

Each My Names row shows a pill with how many names the connected accounts (the
wallet and its smart account) own below it, at any depth. Zero shows nothing,
a skeleton holds the place while the count loads, and a dashed "Subname count
unavailable" pill replaces it if the read fails.

| File | Role |
|---|---|
| `service/queries/getDashboardNames.ts` | Reader: `getDashboardOwnedNames` pages every `relation=owner` name for each address (200 a page) and drops unlisted names; `getDashboardSubnameCountsQueryOptions` keys the read by the addresses only. `owned_names` joins `DASHBOARD_NAME_ACTIONS`, so bulk renew and migration refresh it |
| `subnameCounts.ts` | `countSubnames` (dedupes names, counts by label ancestry), `getSubnameCount` (pending / unavailable / number; earlier data survives a failed refetch) |
| `components/MyNamesList.tsx` | Runs the read once and passes each row its count |
| `components/NameRow.tsx`, `DashboardPills.tsx` | Renders the pill, the skeleton (`Counting subnames`, screen-reader text) and the unavailable pill |

## Automated coverage

`e2e/projects/manager/tests/dashboard-names.spec.ts`, describe
`WEB-2010: My Names counts the subnames you own`. Every test serves names from
the bigname mock (`E2E_MOCK_BIGNAME=true`).

| Test | What it proves | Pre-feature | PR |
|---|---|---|---|
| a row counts the names you own below it at any depth, not ones you only manage or that only look alike (`@smoke`) | Parent reads 2 (child + grandchild), child reads 1; a manager-only child and `d.x<parent>` are not counted; zero rows show no pill once counts are in | fail: no pill | pass |
| a subname held by the wallet and its smart account, under both protocols, counts once | Both accounts are read (one `relation=owner` read each); one subname listed for the wallet under ENSv1 and the smart account under ENSv2, plus one more, reads 2 | fail: no pill | pass |
| the count reads past bigname's first 200 names and ignores the list's pages and version chip | 205 owned subnames read 205 (the read follows `cursor=200`) while the list shows 25 rows; the V2 chip hides every ENSv1 subname and the count stays | fail: no pill | pass |
| rows hold a skeleton while the count loads, then show it | With the count read held, every row (a leaf too) carries the skeleton and no number; released, the parent reads 1 and the leaf shows nothing | fail: no skeleton | pass |
| a failed count read marks every row unavailable, never zero, and leaves the names listed | Count read answers 500: the list still renders, and parent and leaf both show "Subname count unavailable" | fail: no pill | pass |
| on a phone: the count pill fits beside the role pills without sideways scroll | 390px: Owner, 4 Roles and "3 subnames" on one row, the pill wholly in the viewport, no horizontal scroll | fail: no pill | pass |

Mutation checks on the PR build (each restored after the run). Each went red on
the count assertion of the test named:

| Mutation | Caught by | Result |
|---|---|---|
| No dedupe in `countSubnames` | wallet + smart account | `3 subnames`, expected 2 |
| Direct children only (bigname's `subname_count` semantics) | any depth | `1 subname`, expected 2 |
| First page of 200 only | past 200 | `198 subnames`, expected 205 |
| `owner` and `manager` relations | any depth | `3 subnames`, expected 2 |
| Failed read shown as 0 | failed read | unavailable pill missing |
| Loading shown as 0 | skeleton | skeleton missing |

Not covered here:
- Favorites showing no count. Toggling a favorite needs real SIWE auth, and
  `FavoritesList` passes no count; the PR's `NameRow` unit test covers the
  missing prop.
- Counts from the real index. The local bigname stack was down for this run;
  the mock serves the same `relation=owner` query bigname answers.
- A failed refetch keeping earlier counts. Covered by the PR's
  `subnameCounts.test.ts`; there is no cheap way to force a refetch in e2e.

## Results

PR #1880 head `24710b2e7`, merged onto `origin/main` `bc0f7c1e6`:
- The six WEB-2010 tests pass; the whole `dashboard-names.spec.ts` gives 19
  passed and 1 skipped (the real-bigname roles test).
- Pre-feature build (the PR's app files reverted to main): all six fail on the
  pill or skeleton assertion, none on setup.
- Real Sepolia, read only (the PR build on public Sepolia, a MetaMask test
  wallet): `justtestanothername.eth` read "3 subnames". bigname listed exactly
  3 names the wallet owns under it, all direct children, none deeper; its leaf
  rows showed no pill. Creating subnames on Sepolia to check a grandchild and a
  child owned by someone else was attempted, but no transaction was signed, so
  those cases rest on the mock tests.
- Manager unit tests (`src/features/dashboard`, `src/features/migration/pages`):
  343 pass, 1 fails, and `pnpm typecheck` in apps/manager fails, both from the
  merge with main (see Findings).

## Manual plan

Setup:

```sh
docker compose -f e2e/infra/docker-compose.yml up -d anvil alto paymaster mockestrator
bash e2e/infra/scripts/fund-account.sh 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
pnpm --filter manager dev
```

Seed a parent with subnames on Sepolia or a fork with real bigname:
`OWNER=user STATE=active pnpm --filter @ens-apps/e2e seed:name`, then create
two subnames under it from Explorer (one under the other), and one more that
you transfer to another address.

1. Open My Names. Pass: the parent reads "2 subnames"; the first subname reads
   "1 subname"; the deepest shows no count pill.
2. Search for the deepest subname only. Pass: if the parent is still listed,
   it still reads 2.
3. Click V1, then V2. Pass: the count on any row that stays does not change.
4. Throttle the network to Slow 3G and reload. Pass: each row shows a grey
   skeleton pill, never "0 subnames", until the count appears.
5. In DevTools, block request URLs matching `relation=owner&page_size=200` and
   reload. Pass: every row shows the dashed "Subname count unavailable" pill,
   and the names are still listed.
6. At 390px width. Pass: the pills wrap inside the row, no sideways scroll.
7. Favorites tab. Pass: no count pill on any row.

## Findings

| Severity | Finding |
|---|---|
| Blocker for merge | The PR is behind main. On main, #1875 removed the `export` from `GetDashboardNamesError`, and the PR's new `getDashboardNames.test.ts` imports it. Once merged, `pnpm typecheck` in apps/manager fails (`TS2459`) and `getDashboardOwnedNames > fails when a read fails` fails (`instanceof` on `undefined`). The PR's CI passed on the old base. Fix on the PR: rebase, then assert on the error's `_tag`, or export the class again. |
