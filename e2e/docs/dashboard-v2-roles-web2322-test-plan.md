# WEB-2322: ENSv2 roles instead of Manager on My Names, QA test plan and report

PR: [#1871 fix(manager): show ENSv2 roles instead of Manager on My Names (WEB-2322)](https://github.com/ensdomains/apps-monorepo/pull/1871)
App: **manager** (`apps/manager`, `:3000`), with Explorer (`apps/portal`, `:3001`) as a comparison
Spec: `e2e/projects/manager/tests/dashboard-names.spec.ts` (`WEB-2322: ENSv2 names show roles, not Manager` and `WEB-2322: ENSv2 roles from the real index`)

---

## 1. Change surface

**The bug.** My Names labelled every ENSv2 role holder "Manager", ENSv1's word
for the registry controller. bigname tags an ENSv2 owner with `owner`,
`manager` and `role_holder`, so every ENSv2 owner read **Owner + Manager**, and
a wallet holding a single role looked like it had full control.

**How a user reaches it:** connect a wallet that owns an ENSv2 name and open
`/dashboard`, or open the wallet's profile list (`/<address>`).

| File | Role | Change |
|---|---|---|
| `features/dashboard/nameRoles.ts` | Mapper (new) | `toNameRoles(relations, protocol)`: ENSv1 keeps `manager`, ENSv2 maps `manager`/`role_holder` to `roles` |
| `features/dashboard/dashboardNames.ts` | Reader | uses it; `mergeDashboardNames` takes roles only from rows of the shown row's protocol |
| `features/profile/service/buildProfileAddressNames.ts` | Reader | uses the same mapper |
| `features/dashboard/service/queries/getDashboardRoles.ts` | Reader (new) | its own query: every connected address's ENSv2 names with `include=role_summary`, 50 per page |
| `features/dashboard/heldRoles.ts` | Mapper (new) | powers → ensjs roles, combined across addresses; the count includes admin and user grants separately (Explorer's count) |
| `features/dashboard/components/RolesPill.tsx` | UI (new) | "N Roles" button with a Radix popover (hover on desktop, tap on mobile); plain "Roles" until the count arrives or when it fails |
| `features/dashboard/components/NameRow.tsx`, `MyNamesList.tsx`, `DashboardPills.tsx` | UI | wire the pill and the query into each row |
| `packages/indexer/bigname/registryRoles.ts` | Shared | moved from `apps/portal/src/lib/roles/registryPowerRoles.ts`; Explorer only changes its imports |

---

## 2. Automated coverage

### What the PR's own tests don't reach

The PR's unit tests cover the mapping, the merge and the role grouping with
fixtures, and render `NameRow` with a mocked hook. They don't reach the real
bigname request and its `role_summary` shape, the rendered row on the
dashboard and profile, the Radix popover by mouse, touch and keyboard, a role
read that never answers, the smart account's read, or a comparison with
Explorer and the chain.

**Oracles:** the owner's role bitmap on chain (one role = one 4-bit slot,
admin roles included); Explorer's "N Roles" badge for the same name; and, in
mock mode, counts computed from the powers the test serves. These are chosen
so that a sum, a per-address count or a missing read would each give a
different number.

**Mock support.** `e2e/helpers/mock-bigname.ts` gains an optional
`heldPowers` on `MockDomain`, served as a `registry`-scoped `role_summary`
grant when a read asks for `include=role_summary`. That is the shape the local
bigname indexed for a real registration (test 8).

### e2e

| # | Test | What it proves | Pre-fix | PR |
|---|---|---|---|---|
| 1 | `an ENSv2 owner reads Owner and its role count, an ENSv1 owner still Owner and Manager` **@smoke** | ENSv2 owner: Owner + "4 Roles" and no Manager; hover lists Can Transfer: Admin, Renew: User, Set Resolver: Admin, User. ENSv1 owner on the same page: Owner + Manager (positive control) | FAIL: no "4 Roles" button (the row shows Manager) | pass, ~8 s |
| 2 | `on a phone › an owner holding one role reads 1 Role, and a tap lists it` | Singular form; at 390 px with touch, a tap opens the list and it stays open | FAIL: no "1 Role" button | pass, ~8 s |
| 3 | `a role read that never answers leaves the names listed, with Roles and no count` | The `role_summary` request hangs: both names still list, the ENSv2 pill reads "Roles" and is not a button, and ENSv1 still shows Manager | FAIL: no "Roles" pill | pass, ~21 s |
| 4 | `a name held under both protocols takes roles only from its ENSv2 row` | A migrated name (ENSv1 owner + manager, ENSv2 owner) is one row with Owner, and neither Manager nor Roles | FAIL: Manager shown on the ENSv2 row | pass, ~7 s |
| 5 | `a hovered pill stays open on click, closes when the pointer leaves, and opens from the keyboard` | The click after hover doesn't toggle it shut; leaving closes it; Enter opens it and Escape closes it | FAIL: no "4 Roles" button | pass, ~7 s |
| 6 | `roles held by the wallet and its smart account count once each` | Wallet `renew` + `admin_renew`, smart account `renew` + `set_resolver`: "3 Roles" (a sum reads 4, either address alone 2) | FAIL: no "3 Roles" button | pass, ~7 s |
| 7 | `the profile list reads Roles for ENSv2 names, owned or held, and Manager for an ENSv1 one` | Owned ENSv2: Owner + Roles; ENSv1: Manager; a role-only ENSv2 name under Managed: Roles, with neither Owner nor Manager | FAIL: no "Roles" pill | pass, ~8 s |
| 8 | `WEB-2322: ENSv2 roles from the real index › an ENSv2 owner reads the role count the chain grants, as Explorer does` (local only, skips with the mock) | A name registered on the fork: My Names shows Owner + "5 Roles", the popover lists 5 grants, Explorer shows "5 Roles" for the same name, and the chain bitmap holds 5 roles | FAIL: no "5 Roles" button | pass, ~13 s |

Every test fails on the assertion that checks the bug, not on a timeout or
setup step. Test 5 was also run against the PR with `RolesPill`'s
`preventDefault` removed. It failed at the "still open after the click"
assertion, so it checks that code.

### Unit (vitest)

No unit tests added; the PR adds `nameRoles.test.ts`, `heldRoles.test.ts`,
`getDashboardRoles.test.ts` and `NameRow` cases. Run: manager
`src/features/dashboard src/features/profile` (123 files, 1324 tests) and portal
`src/lib/roles src/features/names src/features/dashboard src/routes/addr`
(28 files, 304 tests), all pass.

### Not covered by e2e

- **A role holder that doesn't own the name, on My Names.** My Names only lists
  an ENSv2 name the wallet doesn't own if it can write the name's records
  (`dashboardNameVisibility.ts`, unchanged). The mock cannot set that up; test 7
  covers the role-only label on the profile list.
- **Bulk renewal for merged rows** ("an ENSv2 row is selectable only when an
  address owns it on ENSv2"): it needs a visible ENSv2 row the wallet doesn't
  own, as above. Unit only (`dashboardNames.test.ts`).
- **A role read that fails with an error** (as opposed to never answering):
  same rendering as test 3; unit only (`heldRoles.test.ts`).

---

## 3. Results

Run 2026-12-09 against the local fork (pinned block 12125900), PR #1871
(`4c1915ed5`) merged onto `origin/main` `2a9a816ee`. Tests 1–7 with
`E2E_MOCK_BIGNAME=true`; test 8 with `E2E_MOCK_BIGNAME=false
E2E_EXPLORER_INDEXER=bigname` and both apps at `VITE_BIGNAME_API_URL=http://127.0.0.1:5660`.

| Check | Result |
|---|---|
| `pnpm typecheck` (manager, portal, indexer, e2e) | pass |
| vitest, manager dashboard + profile | 1324/1324 pass |
| vitest, portal roles, names, dashboard, addr | 304/304 pass |
| biome on touched files | 2 warnings, both already on main (`noNonNullAssertion` in `ChoosePrimaryNameDialog.test.tsx`) |
| WEB-2322 tests, PR build | 8/8 pass (tests 1–7 also 3/3 on a repeat run) |
| WEB-2322 tests, pre-fix (the PR's 7 changed manager files reverted to `origin/main`) | 8/8 FAIL on the bug assertion |

---

## 4. Manual plan

### Setup

```sh
bash e2e/infra/scripts/start-local-env.sh 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
# both apps read the local bigname
echo 'VITE_BIGNAME_API_URL=http://127.0.0.1:5660' >> apps/manager/.env
echo 'VITE_BIGNAME_API_URL=http://127.0.0.1:5660' >> apps/portal/.env
pnpm --filter manager dev -- --port 3000
pnpm --filter portal dev -- --port 3001
```

Seed an ENSv2 name owned by the connected wallet:

```sh
OWNER=user STATE=active pnpm --filter @ens-apps/e2e seed:name
```

You need an ENSv1 name on the same wallet for step 3 (register one in Explorer
through the ENSv1 flow, or use `makeV1Name` from a spec).

### Steps

1. Connect the wallet and open `/dashboard`; search for the seeded name.
   **Pass:** the row shows **Owner** and **5 Roles**, and no **Manager**.
   *Pre-fix:* Owner + Manager.
2. Hover **5 Roles**. **Pass:** a popover lists Can Transfer (Admin), Set
   Resolver (Admin, User) and Set Subregistry (Admin, User), which is 5 grants.
   Click the pill: it stays open. Move the pointer away: it closes.
3. Find the ENSv1 name. **Pass:** **ENSv1 only**, **Owner**, **Manager**, as before.
4. Open Explorer at `/addr/<wallet>/names` and search the same name.
   **Pass:** Explorer shows **5 Roles** for it, the same count as step 1.
5. Narrow the window to phone width (or use a phone). Tap **5 Roles**.
   **Pass:** the popover opens and stays open; tapping outside closes it.
6. Tab to the pill and press Enter, then Escape. **Pass:** it opens, then closes.
7. Open `/<wallet>` (the profile list). **Pass:** the ENSv2 name shows
   **Owner** + **Roles** (no count), the ENSv1 name **Owner** + **Manager**.
8. In devtools, block requests whose URL contains `role_summary` and reload
   `/dashboard`. **Pass:** the names list loads, and the ENSv2 pill reads
   **Roles** with no count and does not open.

---

## 5. Findings

| # | Severity | Finding |
|---|---|---|
| 1 | none | No defect found. Every new test fails pre-fix on the bug assertion and passes with the PR; the count matches Explorer and the chain for a real registration. |
| 2 | info, unchanged behaviour | My Names lists an ENSv2 name the wallet doesn't own only when it can write the name's records (`dashboardNameVisibility.ts`), so the description's "a wallet with a single role (Set Resolver, say)" reaches My Names only when that role includes writing records. Elsewhere such a name shows on the profile's Managed tab. |
| 3 | info, test timing | Acting on a row before the searched read lands acts on a row that is about to be replaced: a tap or hover on the unsearched list's row is lost when the searched rows replace it. Not a defect (the user would see the new list render); the specs wait for the searched response (`searchDashboard`). |
