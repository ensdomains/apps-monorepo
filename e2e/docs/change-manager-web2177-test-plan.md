# WEB-2177: change a V1 name's manager, show wrapped status — QA test plan and report

PR: [#1788 Change a v1 name's manager, show wrapped status](https://github.com/ensdomains/apps-monorepo/pull/1788)
App: **portal** (`apps/portal`, `:3001`), plus `packages/indexer`
Spec: `e2e/projects/portal/tests/ownership.spec.ts` (`Change a V1 name’s manager, show wrapped status (WEB-2177)`)

---

## 1. Change surface

Before the PR, the manager of an unwrapped `.eth` 2LD (its legacy-registry
owner) could only be taken back by the registrant, with "Reclaim manager". A
wallet that only managed the name had no way to hand the role on, and the
registrant could not hand it to anyone but themselves. The Explorer's names
list showed a wrapped name as Owner **and** Manager, because bigname reports
the NameWrapper owner in both fields. The profile never said whether a name
was wrapped.

| File | Role | Change |
|---|---|---|
| `routes/$name/ownership/change-manager.tsx` | route | New page. Refuses a non-normalized name, asks a disconnected visitor to connect |
| `ownership/components/ChangeManager.tsx` | UI + writer call | Form with address/name input. Rejects the zero address and the current manager. Shows a refusal card when the gate fails |
| `ownership/components/ManagerActions.tsx` | UI | Replaces `ReclaimManagerButton`: Reclaim (registrant who doesn't manage) and a Change manager link (registrant or manager). A finished reclaim keeps its modal until Done |
| `ownership/hooks/useChangeManagerMutation.ts` | writer | Renamed from `useReclaimManagerMutation`. `registrant` → `BaseRegistrar.reclaim(id, manager)`, `controller` → `ENSRegistry.setOwner(node, manager)`. The name is normalised before hashing |
| `transfer/v1/rules.ts` | gate | `getV1ManagerChangeGate` (active `v1-registrar` subject, account is registrant or controller), `getV1ManagerCandidateIssue`. `canReclaimV1Manager` now reuses the gate |
| `profile/components/V1WrapperRow.tsx`, `routes/$name/index.tsx` | reader | "Name Wrapper: Wrapped / Unwrapped" row on ENSv1 profiles, from the V1 state the Owner row already reads |
| `indexer/bigname/namesForAddress.ts`, `reads/namesForAddress.types.ts` | reader | `NameSummary.isWrapped` from `ens_v1.wrapper_state` ∈ {`wrapped`, `emancipated`, `locked`} |
| `utils/names/addressNames.ts` | reader | Drops `manager` from a wrapped row's relations, so the badges and the client-side ENSv1 Manager filter agree |
| `UpgradeBanner.tsx`, `SendNameForm.tsx` | UI | Banner breakpoint; `RecipientPreview` exported for reuse |

Hosted Sepolia bigname confirms the reader's premise: every ENSv1 row on
`/v1/addresses/{a}/names` carries `ens_v1.wrapper_state`, a wrapped `.eth` 2LD
reads `emancipated`, a wrapped subname `wrapped`, and both report
`relations: ['owner', 'manager']`.

---

## 2. Automated coverage

### Test-side changes

- `helpers/mock-bigname.ts`: `MockDomain.wrapperState`, served as
  `ens_v1.wrapper_state` like hosted bigname. Omitted, the row has none, as before.
- `helpers/v1-names.ts`: `serveV1Names` passes the state for each name's
  `type` to the shared mock (the states `mockV1Names` already served on the
  detail record). No existing spec asserts a Manager badge on a wrapped V1 row.

### e2e (real browser, real fork)

Oracle for the writes: `BaseRegistrar.ownerOf` (owner) and `ENSRegistry.owner`
(manager), read from the chain.

| # | Test | What it proves | Pre-fix | PR |
|---|---|---|---|---|
| 1 | the registrant hands the manager role to another wallet and stays the owner (`@smoke`) | Ownership → Change manager link → form → one transaction. The manager moves to the chosen wallet, the owner does not, and Done returns to Ownership | FAIL: no Change manager link on Ownership | pass |
| 2 | a wallet that only manages the name hands it on, then loses the control | The manager-only wallet sees Change manager but not Reclaim, is warned it can't take the role back, and its change lands (`reclaim` from it would revert, so this is `setOwner`). Afterwards the page refuses it and Ownership hides the link | FAIL: no Change manager link for the manager-only wallet | pass |
| 3 | the form refuses the zero address and the current manager, and accepts another wallet | Both candidate errors show and disable the button. Positive control: another wallet enables it | FAIL: no form (the route doesn't exist) | pass |
| 4 | refuses a non-normalized spelling and asks a disconnected visitor to connect | `CM-GUARD-….ETH` renders no form (the `$name` layout refuses it first, see F2). Disconnected: "Wallet not connected", no form | FAIL: no "Wallet not connected" (no route). The uppercase half passes on both builds (a **guard**) | pass |
| 5 | offers no manager change for a wrapped name, a registry subname or a stranger | Each is refused at the page URL and shows no link on Ownership (reached in-app, so the gate is already decided). Positive control: the same wallet's unwrapped 2LD shows the link. The negatives are **guards** | FAIL: no refusal at the page URL (no route) | pass |
| 6 | offers no manager change for a name in its grace period | `makeGraceV1Name` (moves the clock about 90 s). The page refuses it. A **guard** | FAIL: no refusal (no route) | pass |
| 7 | a dismissed change followed by Reclaim opens exactly one modal | Change opened and closed, Back, Reclaim: one dialog, the reclaim's | FAIL: no Change manager link to open | pass |
| 8 | a finished reclaim keeps its modal until Done | The reclaim lands, the refetch hides Reclaim, and Done is still on screen. After Done, Change manager stays (the registrant keeps the gate) | FAIL: the reclaim lands, then the modal closes by itself and Done is never visible | pass |
| 9 | the profile says whether an ENSv1 name is wrapped | "Name Wrapper / Unwrapped" and "/ Wrapped". An ENSv2 name has no row (after its Protocol row renders) | FAIL: no "Name Wrapper" row | pass |
| 10 | the names list gives a wrapped name only the Owner badge, and the Manager filter agrees | Wrapped row: Owner only. Control: the unwrapped row shows Owner and Manager. Filtering on ENSv1 Manager keeps the unwrapped row and drops the wrapped one | FAIL: the wrapped row shows a Manager badge | pass |

#### The manager's powers follow the role

On an unwrapped `.eth` 2LD the manager (registry owner) edits records, changes
the resolver and creates subnames; the registrant can't until they reclaim.
Tests 1–10 prove the registry slot moves. These prove the powers move with it.
Each write is checked on chain: the record via the resolver the registry names
(`text(node, key)`), the subname via `ENSRegistry.owner(subnode)`, the resolver
via `ENSRegistry.resolver(node)`. Each refusal is checked twice:
- the action link is absent, in the same page session as the write that moved
  the role, reached through the sidebar;
- the route refuses when opened by URL ("Permission Denied", "Only its owner
  can create subnames").

| # | Test | What it proves | Pre-fix | PR |
|---|---|---|---|---|
| 11 | after the registrant hands the role on, the new manager edits records, the resolver and subnames, and the registrant cannot | Registrant hands to account 2 in the app. Without a reload, the registrant keeps Reclaim but loses Edit records, Change resolver and Create subname, and each route refuses them. The wallet switches to account 2 (no reload), which is offered all three and lands all three writes | FAIL: no Change manager link | pass |
| 12 | a manager-only wallet that hands the role on loses records, resolver and subnames | Positive control: while managing, account 1 is offered all three. After its handover, in the same session, it is offered none and each route refuses it | FAIL: no Change manager link | pass |
| 13 | after a reclaim the registrant edits records, the resolver and subnames, and the former manager cannot | Control: the registrant without the role is offered none. After Reclaim, in the same session, it is offered all three. Account 2 (the former manager) is then offered none and is refused by URL. The registrant then lands all three writes | not run. Reclaim exists before the PR, so this is a **guard** | pass |

These guard against a stale cache, not the pre-fix build: before the PR the
same handover could be made with a direct `setOwner`, and these gates didn't
change. To show they catch stale data, the refresh after a change or reclaim
(`useChangeManagerMutation`'s `onSuccess` invalidation and indexer poll) was
removed. All three fail on their first in-session check:

| Mutation: no refresh after the write | Result |
|---|---|
| 11 | FAIL: the registrant's Ownership page still shows them as manager, so Reclaim never appears |
| 12 | FAIL: the former manager is still offered Edit records |
| 13 | FAIL: the registrant isn't offered Edit records after reclaiming |

### Unit (vitest, `apps/portal`)

`prepareChangeManagerTransaction` (the writer) had no test. New
`ownership/hooks/useChangeManagerMutation.test.ts`, one `it.each` per authority
over `alice.eth` and `Alice.eth`: `registrant` decodes to
`reclaim(labelhash('alice'), manager)` on the BaseRegistrar, `controller` to
`setOwner(namehash('alice.eth'), manager)` on the legacy registry.

| Mutation | Result |
|---|---|
| drop `normalize(name)` | 2/4 fail (the `Alice.eth` cases) |
| swap the authority branch | 4/4 fail |
| none (PR) | 4/4 pass |

---

## 3. Results

On the PR build merged onto `origin/main` (`9d3561c4e`), with F1's two
fixture lines added:

- The 10 e2e tests pass in one run (5.5 min, one worker). The `@smoke` test
  takes about 13 s on its own. Tests 11–13 pass in one run (2.5 min).
- Unit: portal `features/ownership`, `features/transfer/v1`,
  `features/profile/components`, `routes/$name/ownership`, `utils/names`:
  172/172. Indexer `bigname/namesForAddress`, `reads/paging`: 19/19. Manager
  `features/dashboard`, `features/profile/service`: 731/731.
- `pnpm typecheck` is clean in `apps/portal`, `apps/manager`,
  `packages/indexer` and `e2e`. Without F1's lines, `apps/manager` fails.
- `biome check` on the PR's files: one complexity warning in
  `routes/$name/index.tsx`, identical on `main`.

With the PR's 15 app files under `apps/portal/src` and `packages/indexer`
reverted to `origin/main` (and the files it added removed), all 10 e2e
tests fail, each on an assertion rather than a setup step or timeout.
Tests 3–7 fail because the route or link doesn't exist, so they say nothing
about the gate beyond "the page exists". Their negatives are guards.
Tests 1, 2, 8, 9 and 10 fail on the behaviour itself.

---

## 4. Manual test plan

### Setup

```sh
docker compose -f e2e/infra/docker-compose.yml up -d anvil alto paymaster mockestrator
bash e2e/infra/scripts/fund-account.sh 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
cp apps/portal/.env.ci apps/portal/.env
pnpm --filter portal dev -- --port 3001
```

Seed the names from a scratch spec or a REPL with the e2e fixtures (no
`seed:name` state makes a V1 name):

- unwrapped: `createMakeV1Name({ userAccount })({ label: 'qa-cm', type: 'unwrapped' })`
- wrapped: the same with `type: 'wrapped'`
- manager-only: on an unwrapped name, `cast send <ensLegacyRegistry> "setOwner(bytes32,address)" $(cast namehash <name>) <account 1> --private-key <account 0 key>`

Accounts: 0 = `0xf39F…2266` (registrant), 1 = `0x7099…79C8`, 2 = `0x3C44…93BC`.

### Steps

| # | Steps | Pass |
|---|---|---|
| M1 | Account 0, unwrapped name → Ownership | **Change manager** next to Transfer. No Reclaim (account 0 is also the manager) |
| M2 | Change manager → enter account 2 → Change manager → confirm | Neutral note "You stay the owner…". One transaction. Back on Ownership, Manager row = account 2, Owner = account 0. `cast call <ensLegacyRegistry> "owner(bytes32)" <node>` = account 2 |
| M3 | Same page: enter `0x000…000`, then account 2 again | "The manager can’t be the zero address." / "This address already manages this name." Button disabled each time |
| M4 | Account 0 on the M2 name → Ownership | **Reclaim manager** and **Change manager**. Reclaim → confirm → the modal stays on Done after Reclaim disappears; Done closes it |
| M5 | Manager-only name, connect account 1 → Ownership | Change manager, no Reclaim. The page shows the warning "Once you hand the role on…". Hand to account 2: Manager = account 2, registrant still account 0. Account 1 reopening the page sees "You can’t change this name’s manager" |
| M6 | Wrapped name, a registry subname, and account 2 on account 0's name | No Change manager on Ownership; `/…/ownership/change-manager` shows the refusal card |
| M7 | Change manager, confirm, close the modal, Back, Reclaim | One modal, titled "Reclaim manager role" |
| M8 | Profile of the wrapped and unwrapped names, and of an ENSv2 name | "Name Wrapper: Wrapped" / "Unwrapped"; no row on ENSv2 |
| M9 | `/addr/<account 0>/names`, search both names, then Filters → Roles → Manager | Wrapped row: Owner only. Unwrapped: Owner, Manager. The filter keeps only the unwrapped one |
| M10 | Disconnected, open a change-manager URL; and `/<NAME>.ETH/ownership/change-manager` | "Wallet not connected"; the uppercase URL shows "This name is not valid in ENS" and no form |
| M11 | **Sepolia**, a real wrapped name you hold, `/addr/<you>/names` | Owner only (hosted bigname sends `emancipated`) |
| M12 | After M2, without reloading: Records, Resolver, Subnames as account 0. Then switch the wallet to account 2 | Account 0: no Edit records, Change resolver or Create subname. Account 2: all three. Account 2 saves a text record, creates a subname and changes the resolver; each lands (`cast call` the registry's `resolver`/`owner`, and the resolver's `text`) |
| M13 | After M4's reclaim, without reloading: the same three pages as account 0, then as account 2 | Account 0 is offered all three and its writes land. Account 2 is offered none, and each URL refuses it |

---

## 5. Findings

| # | Severity | Finding |
|---|---|---|
| F1 | High (merge blocker) | Merged onto current `main`, `apps/manager` typecheck fails: `heldRoles.test.ts` and `getDashboardRoles.test.ts` (added by #1871, merged 2026-12-09) build a `NameSummary` without the new required `isWrapped`. Test fixtures only; each needs `isWrapped: false`. The PR branch needs a rebase. The verify worktree adds the two lines so the run could proceed |
| F2 | Info | The page's own non-normalized guard ("This name’s manager can’t be changed") can't be reached in the app: the `$name` layout already refuses a non-canonical name with "This name is not valid in ENS". Harmless defence in depth; test 4 asserts what the visitor sees |
| F3 | Low (description) | The PR body cites `ManagerActions.test.tsx` ("opens two dialogs on the first commit and one after the fix"), but commit `21d56cc25` deleted it. `ManagerActions` has no unit test; e2e tests 7 and 8 cover its two behaviours |
