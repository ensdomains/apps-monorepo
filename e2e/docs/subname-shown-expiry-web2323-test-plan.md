# WEB-2323: Manager shows when a subname stops resolving, Explorer warns past the parent. QA test plan and report

PR: [#1872 Show a subname's parent expiry in Manager, warn past it in Explorer (WEB-2323)](https://github.com/ensdomains/apps-monorepo/pull/1872)
Apps: **manager** (`apps/manager`) and **portal / explorer** (`apps/portal`)
Specs:
- `e2e/projects/manager/tests/profile.spec.ts` (the `WEB-2323` describe)
- `e2e/projects/portal/tests/subnames.spec.ts` (the `WEB-2323` describe)

---

## 1. Change surface

**Before.**
- Manager showed a subname's own expiry, so it disagreed with Explorer (WEB-2122):
  - a V2 subname renewed past its parent showed its own, later date;
  - a subname with no expiry of its own showed no date in the profile header and address list, "Does not expire" on the dashboard, and "Expires —" on the primary-name card;
  - a 4LD ignored a 3LD that expires first.
- Explorer's Change expiration dialog let an owner move a subname past its parent with no warning. The Subnames tab never passed the parent's expiry to it.
- At 375px a long "Expires with {name}" badge widened the Subnames page, and the dialog with it.
- The duration picker's + and − had no accessible names.

**After.**
- Manager applies Explorer's rule:
  - a V2 subname shows the earliest of its own expiry and every name above it, up to the 2LD;
  - an undated V1 subname shows its 2LD's expiry;
  - a dated V1 subname keeps its own.
- The rule applies on four surfaces: the profile header, the address names list, dashboard "My names" and the primary-name card.
- Explorer's dialog warns once the picked date falls on a later UTC day than the first name above to expire. It warns from both entry points.
- The badge truncates, so the page and the dialog fit 375px.
- The buttons are named "Add a year" and "Remove a year".

| File | Role | Change |
|---|---|---|
| `manager/.../profile/service/profileShownExpiry.ts` | Rule | Ancestors per protocol; earliest of own and ancestors; `unread` until all are read |
| `manager/.../profile/hooks/useAncestorExpiries.ts`, `useProfileShownExpiry.ts`, `useRowShownExpiries.ts` | Reader | Read each name above once |
| `manager/.../profile/components/view/ProfileView.tsx` | UI | Header date |
| `manager/.../profile/components/view/AddressProfileNamesList.tsx` | UI | Address list rows |
| `manager/.../dashboard/components/MyNamesList.tsx`, `mergedNames.ts` | UI | Dashboard rows (`withShownExpiry`; renew and grace stay on the own expiry) |
| `manager/.../dashboard/components/PrimaryNameCard.tsx` | UI | Primary card, after the owner's protocol is read |
| `portal/.../registry/utils/subnameExpiry.ts` | Rule | `getPassedExpiresWith`, UTC-day compare |
| `portal/.../registry/components/ChangeSubnameExpiry.tsx`, `EditSubnameExpiry.tsx`, `routes/$name/subnames.tsx` | UI | Warning, wired from the Ownership tab and the Subnames tab |
| `portal/.../names/components/NameExpiry.tsx`, `SubnamesTable.tsx` | UI | Badge truncates |
| `portal/.../register/components/RegistrationDurationPicker.tsx` | UI | Button names |

**What must still work:** a subname whose own expiry is earlier than every name above shows its own date. A dated V1 subname keeps its own date even when that is later than its 2LD's. Saving a date past the parent still writes, because the warning is advice.

---

## 2. Automated coverage

The PR's unit tests cover the rule and each component with mocked reads. These e2e tests add:
- registries whose expiries are set and renewed on-chain;
- the protocol and ancestor reads against the real chain and a real index;
- a real, forward-verified primary name;
- both real dialog entry points (no route test opens it from the Subnames tab);
- a real save past the parent;
- real layout widths.

Oracles: the registry's `getExpiry` for V2 names, and the V1 BaseRegistrar's `nameExpires` for V1 2LDs. Expected days are computed from those in the browser's own zone: short month for Manager's header, long month for its lists. The dialog's day is the UTC day. The primary name is checked on chain with the UniversalResolver before the UI is read.

Seeded for manager test 2, all held by a fresh address H:
- P, a V2 2LD with a three-year term. Under it:
  - `own`, two years before P (control: shows its own date);
  - `bare`, with no expiry of its own (QA's `meow.tester-phs.eth` shape);
  - `later`, renewed a month past P;
  - `mid` (two years before P) and, under it, `leaf` with no expiry of its own.
- `prim.<V1 2LD>`, an undated V1 registry subname with a V1 PublicResolver `addr` and H's reverse record. It is H's verified primary name. Its 2LD has a 500-day term, so no two expected dates fall on the same day.
- `dated.<wrapped V1 2LD>`, a wrapped child whose own expiry is 60 days past its 2LD's registrar expiry (guard).

| # | Test | What it proves | Pre-fix | PR |
|---|---|---|---|---|
| M1 | a subname renewed past its parent shows the parent’s date in the profile header | Header shows P's date, not the subname's own later date. Runs under the CI route mock too | FAIL: "Jan 5, 2030" (own) instead of "Dec 6, 2029" (P) | pass, also under the mock |
| M2 | every surface shows when each subname stops resolving | Header, address list, dashboard list and primary card for all six names (soft assertions) | FAIL, 20 assertions: `later` shows its own date everywhere; `bare`, `leaf` and `prim` show no date in the header and address list and "Does not expire" on the dashboard; the card reads "Expires —". `own` and `dated` pass, as the control and guard should | pass |
| E1 | the Ownership tab dialog warns once the new date passes the parent’s, and still saves it `@smoke` | No warning at +1 year (inside P). Exact warning at +2 years. It goes again at −1. Save still writes, and `getExpiry` = own + 2 calendar years > P | FAIL: no warning (with the PR's picker kept); with the picker reverted too, there is no "Add a year" button | pass, also under the mock |
| E2 | on a 375px screen the Subnames tab fits a long parent, and its dialog fits and warns | The page is 375px wide with the "Expires with {long P}" badge on screen; the dialog from the Subnames tab warns; the dialog box and the page stay within 375px | FAIL: page 711px wide | pass |

M2 and E2 need a name with no expiry of its own, which the route mock can't serve. They skip in CI and run against a local bigname (`E2E_MOCK_BIGNAME=false`).

**Not covered by e2e.**
- The same-UTC-day edge of the warning (`getPassedExpiresWith`); its unit tests own it.
- Picking by date instead of by years.
- The Open questions in the PR body (badge countdown vs renew prompt, the V2 default before the protocol is read) are design questions, not behaviour to pin.

---

## 3. Results

PR head merged onto `origin/main` (`9eaf6fff7`) in a worktree, with no conflicts.

- **New e2e tests:** 4/4 pass on the PR build against a local bigname. M1 and E1 also pass under `E2E_MOCK_BIGNAME=true`.
- **Pre-fix:** the PR's non-test app files are checked out from `origin/main`, first keeping the PR's duration picker so the portal tests reach their warning and width assertions, then with the picker reverted too. All four fail on the assertion that encodes the bug (table above).
- **Full specs on the PR build:** `subnames.spec.ts` 13 passed, 1 failed. The failure is D9 ("a shared registry resolves every label identically…") timing out at the `Deploy` click, the known F3 of the WEB-2122 plan, which fails the same way on `main`. `profile.spec.ts` 10 passed, 7 failed. The same 7 fail identically with the app files reverted to `origin/main` (F2), so they are not from this PR.
- **Clock independence:** under the route mock, the parent's served expiry is counted from the wall clock, but the chain's is counted from the fork clock, which other specs move forward. E1 takes P's date from what bigname serves and places `own` before the earlier of the two. Rerun with the fork about five months ahead, it passes in both modes and still fails pre-fix under the mock.
- **Unit tests:** manager `src/features/dashboard` and `src/features/profile`, 1297/1297; portal `names`, `registry` and the duration picker, 462/462.
- **Typecheck:** clean in `apps/manager`, `apps/portal` and `e2e`.
- **Biome:** no new warnings. The `ProfileView.tsx` and `SubnamesTable.tsx` complexity warnings are on base too.

---

## 4. Manual test plan

### Setup

```sh
docker compose -f e2e/infra/docker-compose.yml up -d anvil alto paymaster mockestrator
docker compose -f e2e/infra/docker-compose.yml --profile bigname up -d   # local bigname on :5660
bash e2e/infra/scripts/fund-account.sh 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
cp apps/portal/.env.ci apps/portal/.env && echo 'VITE_BIGNAME_API_URL=http://127.0.0.1:5660' >> apps/portal/.env
cp apps/manager/.env.ci apps/manager/.env && echo 'VITE_BIGNAME_API_URL=http://127.0.0.1:5660' >> apps/manager/.env
pnpm --filter portal dev
pnpm --filter manager dev
OWNER=user STATE=active pnpm --filter @ens-apps/e2e seed:name   # a 2LD you own, P
```

ENSv2 subname creation is gated in the UI, so build subnames under P with the e2e fixture (`createMakeSubname` / `registerSubname` in `e2e/fixtures/makeSubname.ts`), as the M2 test does. Give one subname no expiry of its own (`max(uint64)`), and give another an expiry about 400 days before P.

### Manager

| # | Step | Pass |
|---|---|---|
| M1 | Open `/<bare>.<P>` | The header's Expires shows P's date (before: no Expires) |
| M2 | Open `/<later>.<P>` for a subname renewed past P | P's date, not its own later date |
| M3 | Open `/<own>.<P>` (expiry before P) | Its own date |
| M4 | Open `/<holder address>` and search each name | The same dates; no "Does not expire" for `bare` |
| M5 | Connect as the holder and open `/dashboard` | My names shows the same dates. If its primary name is a subname, the card's Expires shows the date it stops resolving, not "—" |
| M6 | A wrapped V1 child with its own expiry past its 2LD's | Keeps its own date |

### Explorer

| # | Step | Pass |
|---|---|---|
| E1 | Connected as the registry admin, open `<own>.<P>/ownership` and click Edit beside Expires | "Change expiration", 1.00 year, no warning |
| E2 | Click "Add a year" | Warning: "{own} stops resolving when {P} expires on {P's UTC day}, even with a later expiration. To keep it longer, extend {P} too." |
| E3 | Click "Remove a year" | The warning goes |
| E4 | Add a year again and Save | The transaction succeeds; `cast call <registry> "getExpiry(uint256)(uint64)" <labelhash>` is past P's |
| E5 | At 375px, open `<P>/subnames` with a long P and a subname that shows "Expires with" | No horizontal scroll; the badge truncates |
| E6 | Click the calendar icon on `own`, then "Add a year" | The same warning; the dialog fits the screen |
| E7 | With a screen reader, focus the picker's + and − | "Add a year" / "Remove a year" |

---

## 5. Findings

No defects found in the PR. Every behaviour the description claims was reproduced, and each regression test fails pre-fix on the assertion that encodes it.

| # | Severity | Finding |
|---|---|---|
| F1 | Low (test fixture, not this PR) | `makeV1RegistrySubname` with a `resolver` and an `ownerAddress` other than the parent owner reverts: it hands the node to `ownerAddress` and then calls `setResolver` as the parent owner, who no longer owns it. M2 works around it by creating the child as the parent owner, setting the resolver and `addr`, then `setOwner` to the holder |
| F2 | Medium (existing, not this PR) | Locally, against a real bigname, 7 `profile.spec.ts` tests fail on both `main` and this PR: remove records, both favourites tests, B12 (no-USDC shortfall), B2 (extend unowned), and both B3 grace renewals. B3 moves the expiry by 29 and 55 days instead of 28 (2505600s and 4752000s). That may be the local clock or a real grace-renewal regression; it needs its own look |
| F3 | Info | Pre-fix, the address names list showed no date at all for a subname with no expiry of its own (the PR body mentions "Does not expire" there; that label was on the dashboard) |
