# WEB-2122: One expiry date for subnames, QA test plan and report

PR: [#1716 Pick a subname's expiry at creation (WEB-2122)](https://github.com/ensdomains/apps-monorepo/pull/1716)
App: **portal / explorer** (`apps/portal`, `:3001`)
Spec: `e2e/projects/portal/tests/subnames.spec.ts` (the `WEB-2122` describe)

---

## 1. Change surface

**Before.** A subname showed its own expiry, "Does not expire", or
"(Expires with parent)". The Ownership tab added a separate "Stops resolving"
row. A subname whose own expiry was later than its parent's showed that later
date, though it stops resolving when the parent expires. A new ENSv2 subname
was always created with a one-year expiry.

**After.**
- Every surface shows the one date a subname stops resolving: the earlier of
  its own expiry and the first name above it to expire, checking every name
  above, not only the `.eth` 2LD.
- When a name above sets that date, the row names it and links to it:
  "{date} · Expires with {name}".
- An ENSv1 subname with no expiry of its own reads "{2LD date} · Expires with
  {2LD}".
- Create subname gets a "Set expiration" option, unticked by default. Unticked,
  the subname is created with no expiry of its own (`max(uint64)`).

| File | Role | Change |
|---|---|---|
| `utils/names/addressNames.ts` | Rule | `getNamesAbove`, `ethAncestorsOf`, `getFirstToExpire`, `getResolvingExpiry` (own / parent / unread / none); sort and date filter follow the shown date |
| `features/profile/hooks/useFirstToExpire.ts` | Reader | Reads every name above and picks the first to expire |
| `features/names/components/NameExpiry.tsx` | UI | `NameExpiry` and `ExpiresWith` for the lists |
| `features/profile/components/ExpiryWithRegistrationData.tsx` | UI | One "Expires" row on the Ownership tab and name page; the "Stops resolving" row is gone |
| `features/dashboard/components/YourNames.tsx`, `NameList.tsx`, `hooks/useAddressNames.ts` | UI / reader | Home card "Expires in N days with {name}"; ancestors looked up in the same batches |
| `features/names/components/NamesTable/*`, `NameMobileCard.tsx` | UI | "Expiration" column and mobile card |
| `features/registry/components/v2/RegistryLabelsTable.tsx` | UI | Dates instead of a countdown, sorted by the shown date; shortened labelhash |
| `features/registry/components/SubnameExpiryField.tsx`, `utils/subnameExpiry.ts`, `routes/$name/create-subname.tsx` | Writer | "Set expiration" option; `getSubnameExpirySeconds` (`max(uint64)` or a calendar span from today) |

**What must still work:** a subname with its own expiry earlier than every
name above still shows its own date, with no "Expires with".

**Gated.** ENSv2 subname creation is still redirected to the Subnames tab by a
hard-coded `beforeLoad` in `routes/$name/create-subname.tsx`, with no flag. The
form can't be reached in e2e without editing app code (see §3 and F1).

---

## 2. Automated coverage

The PR's unit tests cover the rules and components with mocked reads. These
e2e tests reach what those don't: registries whose expiries are set and renewed
on-chain (including a subname renewed past its parent, and a 4LD whose 3LD
expires first), the ancestor reads against a real index, and the five surfaces
that render the rule.

Oracle: the registry's own `getExpiry` for each name, and the V1
BaseRegistrar's `nameExpires` for the ENSv1 2LD. Expected days are computed
from those values: in the browser's zone for the Ownership tab and name page,
and as the UTC day for the lists. The name a row credits is found by its link's
`href`, because the name badge's accessible name is "Name" (F2).

Seeded tree for test 2: P, three years. Under it:
- `own`, two years before P: shows its own date (the positive control);
- `bare`, no expiry of its own: shows P's date;
- `later`, renewed a month past P: shows P's date;
- `mid`, two years before P, and its child `leaf`, no expiry of its own:
  `leaf` shows `mid`'s date and names `mid`.

Every subname is held by a fresh address, so its names list and home card hold
exactly these.

| # | Test | What it proves | Pre-fix | PR |
|---|---|---|---|---|
| 1 | a subname renewed past its parent shows the parent’s date on the Ownership tab, and names it `@smoke` | The Expires row shows the parent's date, links the parent, does not show the subname's own later date, and there is no "Stops resolving" row. Runs under the bigname route mock in CI | FAIL: the row shows the subname's own later date | pass, also under the mock |
| 2 | every surface shows the date each subname stops resolving and names what sets it | The Ownership tab for all four subnames, the name page for `leaf`, the fresh holder's address names list, the registry labels table (no "Never"), and the home "Your names" card | FAIL on every surface (checked with soft assertions): `bare` has no Expires row and lists "Does not expire"; `later` shows its own later date; `leaf` credits no name; the labels table shows no dates; the home card credits no name. `own` passes, as the control should | pass |
| 3 | an ENSv1 subname with no expiry of its own lists its 2LD’s date and names it | An undated V1 registry subname, held by a fresh address, lists "{2LD date} · Expires with {2LD}" | FAIL: "November 14, 2027 (Expires with parent)" | pass |

Tests 2 and 3 need a name with no expiry of its own, which the route mock can't
serve, so they skip in CI and run against a local bigname
(`E2E_MOCK_BIGNAME=false`).

**Not covered by e2e.**
- The Create subname form (F1). Its unit tests cover it, and it was checked by
  hand in §3.
- Sorting and the "Expires with parent" status filter. The PR's unit tests own
  them. In test 2 the list did come back in shown-date order.
- Narrow-screen layouts.

---

## 3. Results

PR head `e841432` merged onto `origin/main` in a worktree (a fast-forward). #1716 merged upstream as `304b725f2`.

- **New e2e tests:** 3/3 pass on the PR build and fail pre-fix on the
  date/credit assertions. Pre-fix = the PR's 16 non-test app files
  reverse-applied against `main`. The smoke test also passes under
  `E2E_MOCK_BIGNAME=true` (about 11s).
- **`subnames.spec.ts` in full** on the PR build against a local bigname: 11
  passed, 1 failed. The failure is D9 "a shared registry resolves every label
  identically…" timing out at the `Deploy` click, which fails the same way on
  `main` (F3).
- **Portal smoke set** (`test:portal-smoke`, mock): 47 passed, 4 skipped,
  including the new test.
- **Unit tests** in the touched areas: 679/679 passed. Typecheck is clean in
  `apps/portal` and `e2e`.
- **Biome:** no new warnings beyond the `create-subname` complexity going from
  17 to 20, which the PR declares. `routes/$name/index.tsx` stays at 68, as on
  `main`.
- **Create subname, checked by hand** with the gate bypassed in the verify
  worktree only (reverted, never committed). Each result below was read from
  the registry:
  - "Set expiration" is unticked by default, and the subname stores
    `max(uint64)`.
  - Ticked, it shows the description and "For 1.00 year". The subname stores
    exactly 365 days after the moment of creation. That run had the same local
    and UTC date, so it could not show F5: in a browser where they differ, the
    day the lists show is one off from the day picked.
  - After success, the form moves on to the new name. "…is already registered"
    is not shown.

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
OWNER=user STATE=active pnpm --filter @ens-apps/e2e seed:name   # a 2LD you own, for M1
```

ENSv2 subname creation is gated in the UI, so build the subname tree with the
e2e fixture. Its log prints each name it creates (`[makeSubname] created …`):

```sh
E2E_MOCK_BIGNAME=false pnpm --filter @ens-apps/e2e test:portal -- -g "every surface shows the date"
```

### Steps

| # | Step | Pass |
|---|---|---|
| M1 | Open the seeded 2LD's Ownership tab | One "Expires" row with its own date and no "Expires with". No "Stops resolving" row |
| M2 | Open `bare.<P>/ownership` from the tree | "{P's date} · Expires with {P}", and the name links to P |
| M3 | Open `later.<P>/ownership` | P's date with "Expires with {P}", not the subname's own date a month later (`cast call <registry> "getExpiry(uint256)(uint64)" <labelhash>` shows the later one) |
| M4 | Open `leaf.mid.<P>` (overview) | `mid.<P>`'s date with "Expires with mid.<P>", not P |
| M5 | Open `own.<P>/ownership` | Its own date, two years before P, with no "Expires with" |
| M6 | Open `/addr/<holder>/names` (the holder is the owner shown on any of those pages) | Four rows, each with the same date and credited name as above, in the "Expiration" column; dates are the UTC day |
| M7 | Open `/registry/<P's registry>/labels` | An "Expiration" column with dates (no countdown, never "Never"); `bare` and `later` credit P; labelhashes are shortened, with a copy button |
| M8 | Connect a wallet holding a subname that lapses with its parent, and open `/` | The "Your names" card reads "Expires in N days with {name}" |
| M9 | Optional, gate bypassed locally only: open `/<P>/create-subname`, create one subname unticked and one with "Set expiration" at 1 year | `getExpiry` is `max(uint64)` for the first, and the same calendar day a year later for the second |

---

## 5. Findings

| # | Severity | Finding |
|---|---|---|
| F1 | Info | The Create subname form can't be reached in e2e: ENSv2 creation is redirected by a hard-coded `beforeLoad` with no flag. It was checked by hand (§3). Add an e2e test when the gate is lifted |
| F2 | Low (existing, not this PR) | The shared `EntityBadge` name link's accessible name is "Name Name", not the ENS name, so a screen reader announces "Expires with Name Name". The tests find the link by `href` instead |
| F3 | Info (existing) | D9 "a shared registry resolves every label identically…" times out clicking `Deploy` on `main` as well, and the other two D9 tests pass only on retry. Not caused by this PR |
| F4 | Info | List dates are the expiry's UTC day, while the Ownership tab and name page show local date and time, so the two can differ by a day for viewers far from UTC near midnight. This is by design in the PR |
| F5 | Medium (latent until the creation gate is lifted) | [WEB-2315](https://linear.app/enslabs/issue/WEB-2315). Raised by f1lander in review, confirmed here. Create subname counts the span in **local** calendar days from `Temporal.Now.plainDateISO()` and adds them to the current moment (`create-subname.tsx:244`), but the lists show the expiry's **UTC** day. Picking January 15, 2028, through the PR's own `getSubnameExpirySeconds`: UTC−8 at 20:00 stores 2028-01-16 04:00 UTC, so the lists read January 16; UTC+14 at 10:00 stores 2028-01-14 20:00 UTC, so January 14; at the PR test's 12:00 UTC, January 15. In a `Pacific/Kiritimati` browser, one created subname read Nov 15, 2027 on its Ownership tab and November 14, 2027 in the labels table. Fix: anchor the stored expiry to the picked day in UTC, and add a test with `mockTimeZone` and a late-evening clock. Must land before the ENSv2 creation gate is lifted. "Change expiration" (#1823, #1825) counts from the expiry's UTC day and is not affected |
| F6 | Low (dev and e2e only) | The picker takes "today" from `Temporal.Now`, while the stored expiry is counted from `Date.now()`. When only `Date` is moved (dev time-travel, or Playwright's clock synced to the fork), the two disagree: in e2e, "Pick by date" defaulted to December 2, 2027 (real clock) while the chain stored Nov 14, 2027 (fork clock, 18 days behind). Real users have one clock. Any e2e test of this form must account for it |
