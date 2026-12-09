# WEB-2169: The Case B registry upgrade, QA test plan and report

PRs: [#1864 offer the Case B registry upgrade, with Explorer runs per setup type](https://github.com/ensdomains/apps-monorepo/pull/1864) (WEB-2169, WEB-2193, WEB-2245) and [#1887 re-plan from the chain before retrying a failed registry upgrade step](https://github.com/ensdomains/apps-monorepo/pull/1887) (WEB-2346)
App: **portal / explorer** (`apps/portal`, `:3001`)
Spec: `e2e/projects/portal/tests/registry-upgrade.spec.ts`

---

## 1. Change surface

**#1864.** `IS_CASE_B_UPGRADE_OFFERED` is on: an account that can point a name
at a new registry, where someone else owns at least one subname, gets the
"Upgrade required" card on the name's Registry page. "Upgrade registry"
deploys a copy on the current UserRegistry implementation, copies every
subname with its owner, resolver, expiry and roles, moves child registries
that point at the old one, gives back any temporary admin roles, then switches
the name to the copy. #1864 also added 12 Explorer runs, one per mainnet setup
type (v0, v1 and v2; 1 to 22 subnames; child registries; someone else as
admin; narrow roles; Case D).

**#1887.** "Try again" after a failed step used to re-send the same calls. A
step can fail because it landed after all, for example when the wallet held a
second prompt for the same step. The retry then always reverted, and MetaMask,
which can't estimate a reverting call, gave each retry a 70M gas limit. Now
"Try again" rebuilds the plan from the chain first and sends only what is
left.

| File | Role | Change |
|---|---|---|
| `features/registry/utils/registryRepairCase.ts` | Gate | `IS_CASE_B_UPGRADE_OFFERED = true` (#1864) |
| `features/registry/state/registryUpgrade.machine.ts` | Flow | `replanning` before a retry (#1887) |
| `features/registry/components/v2/RegistryUpdateNotice.tsx` | UI | "Finishing the current step…" while re-planning (#1887) |
| `packages/migration/…/registryRepair*.ts` | Planner | Unchanged: plan, refusals, the comparison these tests use |

---

## 2. Automated coverage

#1864's own 12 runs check, for each setup type, that the upgrader sees the
Case B card and that the copy matches the original (`compareRegistryRepair`).
This branch adds 7 tests for what those runs don't reach:
- who else sees the card;
- the up-front refusal;
- whether records still resolve;
- what happens when an upgrade is interrupted part-way.

All run with bigname mocked, as in CI. The oracle is on-chain: the registry
the name points at, the copy's implementation slot, the factory's
`ProxyDeployed` events, and `compareRegistryRepair` before and after.

| # | Test | What it proves | Case B off | PR build |
|---|---|---|---|---|
| 1 | offers the Case B upgrade only to the account that can point the name at a new registry | The upgrader gets the card (positive control). A third party who owns a subname, a stranger (`user4`) and a disconnected visitor (fresh context) get no "Upgrade registry". The subname's owner gets "Contact the parent name owner" on that subname instead | FAIL: the upgrader gets no card | pass |
| 2 | refuses up front a registry whose admins together lack ROLE_REGISTRAR and ROLE_SET_PARENT | navik.eth's shape: the card shows, but "Upgrade registry" gives "Your account doesn't have all the roles on this registry needed to copy it", nothing is sent to the wallet, and the name stays on the old registry. **Guard** of the planner's existing refusal, now reachable through Case B | FAIL: no card | pass |
| 3 | every subname and the parent resolve the same records through the upgraded registry | Text and ETH address records on three subnames (the upgrader's, the manager's and the stranger's, on v0) and on the parent resolve the same through the UniversalResolver before and after | FAIL: no card | pass |
| 4 | after declining a step part-way, "Try again" finishes the same copy and switches the name | Approve the deploy and first copy step, decline the next. "Try again" finishes **the copy the first attempt deployed**, with no second deploy, and the copy matches | FAIL: no card | pass |
| 5 | after declining a step part-way, "close, then Upgrade registry" finishes the same copy and switches the name | The same, but closing the modal and starting again: the copy is found on chain | FAIL: no card | pass |
| 6 | closing the modal while a step is in flight shows "Continue upgrade" once it lands, which finishes the same copy | The documented path to "The upgrade stopped before every subname was copied. Continue…": a step that lands after the modal closed | FAIL: no card | pass |
| 7 | after a reload part-way through, upgrading again finishes the same copy and switches the name | The stopped state isn't kept across a reload; the copy's address is deterministic, so "Upgrade registry" finds and finishes it | FAIL: no card | pass |

Each test's own assertion was also checked by breaking the app on purpose:
- **Test 1:** with viewers given the card, it fails at "manager can't point the name at a new registry, so is not offered the upgrade".
- **Test 3:** with the planner copying subnames with a zero resolver, the upgrade machine refuses to switch to the lossy copy ("The upgrade stopped before every subname was copied"). So the name keeps resolving through the old registry, and records can't be lost that way.

**Not covered by e2e: #1887's stale-prompt retry.** It needs a wallet that
holds two prompts for one step and reports a reverted send. The headless
wallet never answers a send that fails gas estimation, so it was checked by
hand with MetaMask (§4). #1887's machine tests cover the logic.

---

## 3. Results

On `main` with #1864 and #1887 merged:
- **`registry-upgrade.spec.ts` in full:** 19/19 pass, #1864's 12 runs and
  these 7 (bigname mocked, as in CI).
- **On #1864's build before it merged:** all 19 passed. With
  `IS_CASE_B_UPGRADE_OFFERED` off, every Case B run fails at the card, and
  Case D passes as a guard.
- **On #1887's build:** all 19 passed. One run, "v1, 1 subname, its owner's
  child registry", failed once on a planning refusal and passed on rerun,
  also against `main`'s machine (F3). #1887's two new machine tests fail
  without its fix, and 400 registry unit tests pass.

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
```

- **MetaMask:** add a network with RPC `http://127.0.0.1:8545` and chain ID
  `11155111`, and select it. Before sending anything, check that MetaMask's
  latest block hash matches anvil's (`eth_getBlockByNumber latest` from the
  page's `window.ethereum` and from `:8545`). The chain ID is Sepolia's, so
  only the hash tells the fork apart.
- **Test registry:** build a Case B registry for the MetaMask address. It needs
  an outdated (v0) registry under a 2LD, with the address as a root admin and
  holding `ROLE_SET_SUBREGISTRY` on the 2LD, and subnames split between that
  address and two test accounts. The fixtures in
  `fixtures/legacyUserRegistry.ts` and `fixtures/makeSubname.ts` build it,
  as `setUpRegistry` in the spec does.
- **Nonce:** an account with real-Sepolia history has a higher nonce in
  MetaMask than on the fork, so its transactions queue on anvil. Use a fresh
  account, or set the fork nonce with `anvil_setNonce`.

### Steps

| # | Step | Pass |
|---|---|---|
| M1 | Open `/<name>/registry` as the upgrader | "Upgrade required" naming how many subnames others own, and "Upgrade registry" |
| M2 | Upgrade registry, Start, Open wallet. In MetaMask, **leave the copy prompt open**. Reload the page, then Upgrade registry, Start, Open wallet again | MetaMask holds two prompts for the copy step |
| M3 | Confirm the older prompt, then the newer one | The first copies every subname; the second reverts (the batch is atomic, so nothing is duplicated). The Explorer shows "Transaction Error: Batched calls … failed" and "Try again" |
| M4 | Click **Try again** | The modal becomes "Switch to the new registry" with one step. The MetaMask prompt is the switch, with a normal fee (about 43k gas), not a "likely to fail" copy with fee "Unavailable" |
| M5 | Confirm the switch | The name points at the copy the first prompt deployed. `compareRegistryRepair` (old registry vs copy) finds no difference |
| M6 | As a wallet with no roles on the registry, open the same page | No "Upgrade registry" |

#### Results of the manual runs (MetaMask, 8 subnames on v0, 5 of them others')

| Run | Second copy prompt | Try again | Then |
|---|---|---|---|
| Before #1887 (twice) | reverted, 1.2M gas | **re-sent the copy, reverted: 70M gas limit, 67.8M used, 0.10 ETH at 1.5 gwei** | Close, then Upgrade registry, re-planned to the switch only; the copy matched |
| With #1887 | reverted, 1.2M gas | **re-planned: one step, "Switch to the new registry", 42,719 gas** | Switch succeeded; 8/8 subnames, no differences |

---

## 5. Findings

| # | Severity | Finding |
|---|---|---|
| F1 | Medium, **fixed in #1887** (WEB-2346) | "Try again" re-sent a step that had already landed through another prompt. It reverted every time, and with MetaMask each retry used about 70M gas (0.10 ETH at 1.5 gwei, about 0.68 ETH at 10 gwei) |
| F2 | Needs a check against hosted bigname | After an upgrade the Registry page shows "Labels: 0", and the copy transaction's history row names no subname. Local bigname reports no labels for the copy (`/v1/registries/{chain}/{copy}/labels`), while `/v1/names/{name}/subnames` lists every subname. Seen with MetaMask's batched copy and with the e2e suite's one-call-per-transaction copy |
| F3 | Info (flake) | "v1, 1 subname, its owner's child registry" once failed at planning ("doesn't have all the roles"), then passed on rerun on #1887 and against `main`'s machine. Likely the fork's event-log reads briefly returning nothing. The refusal sends nothing |
| F4 | Info | `installLegacyRegistryImplementations` writes mainnet bytecode at two real Sepolia implementation addresses on the shared anvil, until anvil restarts. Nothing else in the repo uses those addresses |
| F5 | Info | MetaMask's "This transaction is likely to fail" appears on the first, valid copy prompt on a fork too, because it simulates against real Sepolia. On a fork the warning is not evidence by itself |
