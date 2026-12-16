# WEB-1545: set a name as your primary name from the Explorer, QA test plan and report

PR: [#1884 Set a name as your primary name from its Explorer page (WEB-1545)](https://github.com/ensdomains/apps-monorepo/pull/1884)
App: **portal** (`apps/portal`, `:3001`)
Spec: `e2e/projects/portal/tests/primaryName.spec.ts` (`Set primary name from the Explorer (WEB-1545)`)

---

## 1. Change surface

Before #1884 the Explorer had no way to set a primary name. The name page and
the My names toolbar offered only Extend.

| File | Role |
|---|---|
| `reverse-resolution/helpers/primaryNamePlan.ts` | **Decides.** `getPrimaryNamePlan` returns hidden, or the ordered writes: `forward` (coin-60 `setAddr`/`setAddress`) when the name doesn't resolve to the account, then `default-reverse`, then `addr-reverse` when the account has an `addr.reverse` resolver. Hidden unless the account is the owner or can set the address, and unless every read has settled |
| `reverse-resolution/helpers/primaryNameIntents.ts` | **Writer.** Builds one intent per call: the resolver write via the existing `getForwardResolutionRequest`, then `DefaultReverseRegistrar.setName` and `ReverseRegistrar.setName` |
| `reverse-resolution/hooks/useSetPrimaryNameFlow.ts` | **Reader and orchestrator.** Live reads (primary name, coin-60 record, `addr.reverse` resolver, ownership, `ROLE_SET_ADDRESS`, resolver reach). It fixes the step layout at start, bundles with EIP-5792 when the wallet can, closes on a wallet switch, and invalidates the reads on finish |
| `reverse-resolution/components/SetPrimaryNameButton.tsx` | **UI.** The button and its modal, with a `fallbackTransactions` prop so the shared modal still serves Extend |
| `routes/$name/index.tsx` | Button beside Extend in the name header |
| `routes/addr/$addr/names.tsx` | Button beside Extend when exactly one row is selected on the connected wallet's own list. The page's renewal `TransactionModal` is replaced by the button's while it's mounted |

---

## 2. Automated coverage

### What the PR's own tests don't reach

`primaryNamePlan.test.ts` feeds the plan hand-written inputs, and both route
tests mock the hook or the button. Nothing exercised the live reads, a write
landing, a real `addr.reverse` shadow, the shared modal, or a wallet switch.

### e2e (real browser, Anvil Sepolia fork, headless wallet)

Oracles, strongest first: the UniversalResolver's forward-verified reverse
lookup (`getName` → `{ name, match: true }`), the registry and reverse-resolver
reads, then the exact set of `set-primary-name-<name>-<call>` step ids that
logged success, then the UI.

| # | Test | What it proves | Pre-fix | PR |
|---|---|---|---|---|
| 1 | an owner sets a name that does not resolve to them: ETH address, then default.reverse (`@smoke`) | Name page, owner, unset coin-60 record. The modal lists Set ETH address and Set default primary name, and no addr.reverse step. Exactly those two steps run. On chain the name resolves to the wallet and the wallet reverse-resolves to the name. Reloaded, the button is gone and Extend is still there | FAIL: no button | pass |
| 2 | replaces an existing primary name with one already pointing at the wallet in one write | Wallet already has a forward-verified primary name; the new name already resolves to it. Exactly one step (`default-reverse`) runs, and the primary name becomes the new one | FAIL: no button | pass |
| 3 | also overwrites an addr.reverse entry, which would otherwise shadow the new name | Both `default.reverse` and `addr.reverse` are set and forward-verify. The precondition asserts the UniversalResolver answers with the addr.reverse name, so the shadow is real. The modal shows Set Ethereum primary name, all three steps run, and the new name wins on chain and in the addr.reverse resolver | FAIL: no button | pass |
| 4 | is offered only to an account that can point the name at itself | No button when disconnected, for a name owned by someone else that points at the visitor, for an owned name on the shared PublicResolver the V2 owner can't write (no ETH record), or for a stranger. Positive control: the owner sees it on the same name | FAIL: positive control (no button) | pass |
| 5 | closes the open flow when the wallet switches, and sends nothing | Modal open as owner, wallet switches to a stranger: the modal closes, the button goes, and neither account has a primary name | FAIL: no button | pass |
| 6 | My names: one selected row on your own list offers it beside Extend | Own list: one row shows it beside Extend, two rows hide it, back to one shows it. Opened and closed with nothing sent, Extend's modal then shows the renewal with no primary-name steps. The full flow from the list sets the name on chain. On someone else's list with one row selected: Extend, no shortcut | FAIL: no button | pass |

Pre-fix means the PR's two route files reverted to `origin/main`. The new
feature files are then unused. Every test went red on the button being absent,
which is the feature, not a timeout or setup step.

Because pre-fix only shows the button is missing, the inner assertions were
also checked against **mutations of the PR build**, one per test, all applied
in one run:

| Mutation | Test that went red, and where | Others |
|---|---|---|
| M1: `hasAddrReverse` forced to `false` (plan ignores addr.reverse) | 3, at "Set Ethereum primary name" missing from the modal | — |
| M2: owner/role guard removed from `getPrimaryNamePlan` | 4, at the button shown for a name that only points at the visitor | — |
| M3: My names shortcut for `rowCount >= 1` instead of `=== 1` | 6, at the button still shown with 2 selected | — |
| M4: the close-on-wallet-switch effect disabled | 5, at the modal still open after the switch | — |
| (none applies) | — | 1 and 2 stayed green |

### Not reached by e2e

- **The bundled (EIP-5792) path.** The headless wallet has no
  `wallet_sendCalls`, so `useAtomicBatchSupport` is false and every run here is
  sequential. Covered only by the PR's `shouldBundlePrimaryNameCalls` unit test.
- **Expired names.** Hiding the button needs the shared fork's clock moved past
  expiry. Covered by the PR's `isExpired` unit case.
- **A `ROLE_SET_ADDRESS` holder who isn't the owner.** Covered by the PR's
  "role holder repointing a name it does not own" unit case.

### Unit

No new unit tests. The writer (`primaryNameIntents.ts`) and the plan have
round-trip and table tests in the PR. The hook is covered end to end above,
and a hook-level unit test would mostly test wagmi mocks. The PR's 80 tests
across the touched directories pass.

---

## 3. Results

PR head merged onto `origin/main` (`ce261cbda`), local Anvil Sepolia fork,
bigname route-mocked as in CI (`E2E_MOCK_BIGNAME=true`).

| Check | Result |
|---|---|
| `primaryName.spec.ts` on the PR build | 6/6 pass (about 2.7 min) |
| `primaryName.spec.ts` pre-fix | 0/6 (all red on the absent button) |
| Mutation run (M1–M4) | 4 red, each at its intended assertion; 2 controls green |
| Portal unit tests (`reverse-resolution`, both route tests) | 80/80 |
| `pnpm typecheck` (portal, e2e) | clean |
| `biome check` on PR files and the spec | no new warnings (the `$name/index.tsx` complexity warning is on main too) |
| Portal smoke (`test:portal-smoke`) | 52 pass, 4 skipped by their own guards (3 `temporaryPremium`, 1 bigname-only `v2-4ld`), including the new `@smoke` test (14.4 min) |

Each test clears the wallet's `default.reverse` and `addr.reverse` entries in
`afterEach`, so the shared fork's account 0 is left with no primary name.

### Live Sepolia, by hand (MetaMask)

The PR build ran locally against public Sepolia with a real MetaMask wallet
that owns `justtestanothername.eth`, a wrapped V1 2LD (a shape the fork
fixtures don't cover).

| Check | Result |
|---|---|
| Name page shows Set primary name beside Renew | yes |
| Planned steps match chain state | one step, Set default primary name: the name already resolved to the wallet, which had no primary name and no `addr.reverse` resolver (read directly from Sepolia) |
| My names: one row selected | shortcut beside Extend |
| Subnames resolving to the wallet | their own page offers the button. On My names they have no checkbox, so no shortcut (the PR's open reviewer question) |
| Approved transaction | `DefaultReverseRegistrar.setName("justtestanothername.eth")` to `0x4f38…dfd47`, the right registrar. Not mined: MetaMask gave it nonce `0x339` while Sepolia's pending nonce was `0x334`, so it is queued behind five transactions the network never saw. Wallet state, not the PR |

---

## 4. Manual plan

Setup, from the repo root on a branch with #1884:

```sh
docker compose -f e2e/infra/docker-compose.yml up -d anvil alto paymaster mockestrator
bash e2e/infra/scripts/fund-account.sh 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
cp apps/portal/.env.ci apps/portal/.env   # mock wallet off
pnpm --filter portal dev
OWNER=user STATE=active pnpm --filter @ens-apps/e2e seed:name    # your name
OWNER=user2 STATE=active pnpm --filter @ens-apps/e2e seed:name   # someone else's
```

Connect the headless or a real wallet as account 0 (`0xf39F…2266`).

1. **Owner, name page.** Open your seeded name. *Pass:* "Set primary name"
   shows beside Extend.
2. Click it. *Pass:* the modal lists the steps the name needs. A name not
   pointing at you lists Set ETH address, then Set default primary name.
   Approve each. *Pass:* both succeed, the modal closes, and after a reload the
   button is gone. The Address Resolution tab shows your address, and your
   wallet's page shows the name as primary.
3. **Replace.** Repeat with a second name of yours. *Pass:* it replaces the
   first. Your wallet page shows the new name.
4. **Stranger.** Open the other seeded name (owned by `user2`). *Pass:* no
   button, Extend shown.
5. **Disconnected.** Disconnect and reload your name. *Pass:* no button.
6. **My names.** Go to your address's Names page and select one row. *Pass:*
   "Set primary name" beside Extend. Select a second row. *Pass:* it hides.
7. Back to one row, open Set primary name, close it, then click Extend.
   *Pass:* the Extend modal shows the renewal only, no primary-name steps.
8. **Other list.** Open `user2`'s Names page and select a row. *Pass:* no
   shortcut.
9. **Wallet switch.** Open the modal, then switch accounts in the wallet.
   *Pass:* the modal closes and nothing is sent.
10. **Batching wallet** (not automatable here). With a wallet that supports
    EIP-5792 (for example a 7702-enabled smart account), repeat step 2.
    *Pass:* one confirmation for the whole flow, and the same on-chain result.
    Decline the upgrade prompt. *Pass:* it falls back to one step per call.

---

## 5. Findings

| # | Severity | Finding |
|---|---|---|
| 1 | Info | The PR's description says it wasn't checked in a browser with a connected wallet. On a fork with a non-batching wallet it now has been: every claimed sequential path works, and so does the addr.reverse shadow handling. The batched path is still unverified in a browser (manual step 10) |
| 2 | Info | Reviewer question on wallet switches: switching accounts with the modal open closes it and sends nothing (test 5). Switching while a transaction is pending wasn't tested |
| 3 | Info | A V2 owner whose name sits on a resolver they can't write, with no ETH record, gets no button and no hint why. This is by design (a `setAddr` there would revert or change nothing). Names registered through the Explorer get their own resolver, so this mainly affects fixture-style names |
| 4 | Info | Subnames can only be set from their own page. On My names they have no selection checkbox, so the shortcut never shows for them. The PR asks reviewers whether it should |
