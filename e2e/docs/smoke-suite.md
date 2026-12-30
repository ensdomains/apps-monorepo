# The smoke suite

The subset of the e2e suite that runs on every PR, as a fast regression gate.
The full suites (every manager, portal and cross-app spec) run nightly in
`.github/workflows/e2e-nightly.yml`.

A test is in the smoke suite because it covers one of the flows the team
requires on every PR (the table below), or because it guards a fix for a
real, funds-at-risk bug.

## How to run it

```bash
pnpm e2e:smoke:portal     # portal: the harness checks, then every @smoke test
pnpm e2e:smoke:manager    # manager: the harness checks, then every non-migration @smoke test
# manager migration: the manager harness checks, then the migration @smoke flows
pnpm --filter @ens-apps/e2e exec playwright test --config=projects/manager/playwright.migration.config.ts --grep @smoke
```

A test joins the suite with an `@smoke` tag next to its other tags.
`projects/portal/playwright.smoke.config.ts` keeps the portal config's
two-project shape (`harness` gates `portal-smoke`) and sets `grep: /@smoke/`
at the top level. Playwright applies that to every project, so the harness
project shrinks to the three checks tagged `@smoke`: distinct funded
wallets, the portal pointed at this fork, and the fork itself.
`projects/manager/playwright.smoke.config.ts` has the same shape, and ignores
the migration specs, which run through the migration config instead.

`playwright.migration.config.ts` takes `--grep @smoke` on the command line, and
Playwright runs a dependency project in full whenever a test in a project that
depends on it is selected. `manager-migration-time` depends on
`manager-migration`, so a `@smoke` tag in `migration-time.spec.ts` would pull
every migration spec into the per-PR job. Keep that file untagged.

In CI (`.github/workflows/e2e.yml`), the portal job runs this config in two
shards when a PR touches the portal or shared e2e code. On manager changes the
manager job runs its smoke config in two shards, and a `manager-migration` job
runs the migration flows below through `playwright.migration.config.ts`.
Nightly runs every manager and migration spec.

## Required flows

"Explorer" is the portal, "Manager" the manager app.

| Flow | App | Version | Test | Where it runs |
|---|---|---|---|---|
| Registration | Explorer | V2 | `registration.spec.ts`: registers a name via headless wallet and stablecoin payment, and checks it resolves to that wallet (WEB-2143) | per PR |
| Registration | Manager | V2 | `registration-rhinestone.spec.ts`: registers a name via Rhinestone HCA headless wallet | per PR |
| Registration | Explorer | V1 | not applicable: new registrations are V2 only | — |
| Add 3LD (paused) | Explorer | V2 | `subnames.spec.ts`: redirects 3LD creation and disables the action on its parent | per PR |
| Add 4LD (paused) | Explorer | V2 | `subnames.spec.ts`: redirects 4LD creation and disables the action on its 3LD parent (per PR); `v2-4ld.spec.ts`: redirects native 4LD creation and disables the action (local, real bigname) | per PR |
| Add 3LD / 4LD | Explorer | V1 | **gap** | — |
| Upgrade an outdated registry (Case B) | Explorer | V2 | `registry-upgrade.spec.ts`: v2, 1 subname (per PR); the other 10 setup types (nightly) | per PR |
| Subname expiry shown | Explorer | V2 | `subnames.spec.ts`: a subname renewed past its parent shows the parent’s date on the Ownership tab, and names it (WEB-2122, about 11s; see [the test plan](./subname-expiry-dates-web2122-test-plan.md)) | per PR |
| Subname expiry picked | Explorer | V2 | `subnames.spec.ts`: stores a picked expiry at midday UTC on the day picked, where the local date is not the UTC date (WEB-2315, about 18s; see [the test plan](./subname-expiry-utc-day-web2315-test-plan.md)) | per PR |
| Change a subname's expiration | Explorer | V2 | `subnames.spec.ts`: the Ownership tab dialog warns once the new date passes the parent’s, and still saves it (WEB-2323, about 9s; see [the test plan](./subname-shown-expiry-web2323-test-plan.md)) | per PR |
| Renew | Explorer | V2 | `registration.spec.ts`: Extend approves exactly the renewal price and leaves no allowance behind | per PR |
| Renew | Explorer | V1 | `registration.spec.ts`: renewing a V1 name approves ETHRenewerV1 exactly its price | per PR |
| Renew | Manager | V2 | `profile.spec.ts`: extend owned name by 28 days | per PR |
| Renew | Manager | V1 | `migration-time.spec.ts`: renewing an unwrapped V1 name in grace moves its lease; renewing a wrapped V1 name in grace also moves its NameWrapper expiry (untagged, see above) | nightly |
| Bulk renew | Explorer | V1 + V2 | `registration.spec.ts`: two V1 and two V2 names: one approval per renewer | per PR |
| Bulk renew | Manager | V2 | `bulk-renew.spec.ts`: a wallet holding a V1 and a V2 name can bulk-renew only the V2 one | per PR |
| Set primary (name) | Manager | V2 | `primaryName.spec.ts`: Set primary name | per PR |
| Set primary (name) | Explorer | V2 | **gap** | — |
| Set primary (subname) | Explorer | V1 | cross-app `v1-4ld-observers.spec.ts`: explorer sets a V1 4LD primary name that survives migration | local, real bigname |
| Set primary (subname) | Manager | V2 | cross-app `v2-4ld-observers.spec.ts`: manager sets a native 4LD primary name visible in explorer | local, real bigname |
| Set primary (subname) | Explorer | V2 | **gap** | — |
| Edit records | Explorer | V2 | `records.spec.ts`: saves several text records in one transaction and reads them back on-chain | per PR |
| Edit records | Explorer | V1 | cross-app `v1-4ld-observers.spec.ts`: V1 4LD records edit in explorer resolves and manager requires upgrade | local, real bigname |
| Edit records | Manager | V2 | `profile.spec.ts`: add lots of records to profile | per PR |
| Add banner (header) | Manager | V2 | **gap** | — |
| CCIP read | Manager | V2 | `offchain-resolver.spec.ts`: reads an offchain name in batched gateway requests | per PR |
| CCIP read | Explorer | V2 | `offchain-resolver.spec.ts`: reads an offchain name and its wildcard subname in batches | per PR |
| Transfer | Explorer | V1 | `transfer.spec.ts`: transfers an unwrapped V1 name, moving BOTH the registrant and the controller; transfers a WRAPPED V1 name in a single ERC-1155 step; transfers a V1 REGISTRY subname via setOwner alone | per PR |
| Transfer | Explorer | V2 | `transfer.spec.ts`: transfers a name from wallet A to wallet B, and wallet B is shown as the owner; transfers a subname, moving the token in the parent subregistry | per PR |
| My Names | Manager | V1 + V2 | `dashboard-names.spec.ts`: the dashboard pages and sorts the names bigname lists; the version chips list only ENSv1 or only ENSv2 names; an ENSv2 owner reads Owner and its role count while an ENSv1 owner still reads Owner and Manager (WEB-2322, about 8s; see [the test plan](./dashboard-v2-roles-web2322-test-plan.md)) | per PR |
| My Names | Explorer | V2 | **gap** (only indirect, in cross-app `transfer-in-explorer.spec.ts`) | — |
| Change resolver | Explorer | V2 | `resolver.spec.ts`: points a name at a different resolver | per PR |
| Change registry | Explorer | V2 | **gap** (`subnames.spec.ts` only checks the deploy is offered) | — |
| Transaction history | Explorer | V2 | **gap** | — |
| Migration: unwrapped 2LD | Manager | V1→V2 | `migration.spec.ts`: an unwrapped 2LD lands in V2 with exactly the registration roles | per PR |
| Migration: emancipated 2LD | Manager | V1→V2 | `migration.spec.ts`: an emancipated 2LD is unwrapped into the Graveyard | per PR |
| Migration: wrapped, batched | Manager | V1→V2 | `migration.spec.ts`: two wrapped names move to the controller in one batched transfer | per PR |
| Migration: records replayed | Manager | V1→V2 | `migration.spec.ts`: text records and the ETH address are replayed onto the new V2 resolver | per PR |
| Migration: locked 2LD | Manager | V1→V2 | `migration-fuses.spec.ts`: a locked 2LD keeps its wrapper in the Graveyard | per PR |
| Migration: registry subname | Manager | V1→V2 | `migration-subname.spec.ts`: copies a registry-only subname into a UserRegistry under its parent | per PR |
| Migration: name in grace | Manager | V1→V2 | `migration-grace.spec.ts`: renews then upgrades a grace-period name, charging the USDC the dialog quoted | per PR |
| CCIP through migration | Manager | V1→V2 | `offchain-migration.spec.ts`: a V1 name on a CCIP-Read resolver keeps it (unwrapped, wrapped, locked) | per PR |

The gaps are new tests still to be written.

The cross-app tests are tagged `@smoke` but skip unless the explorer reads a
real bigname indexer (`E2E_MOCK_BIGNAME` unset), which CI does not run. Run
them locally against the full stack with
`pnpm --filter @ens-apps/e2e exec playwright test --config=projects/cross-app/playwright.config.ts --grep @smoke`.

## Regression guards

Each of these guards a fix for a bug that could lose a user money or a name.
They are cheap: most need one seeded name and no indexer.

| Test | File | Fix |
|---|---|---|
| switching to a different name mid-flow cancels the first registration instead of completing it | `registration.spec.ts` | #1207: the registration survived a `?name=` change and charged for the first name |
| the reported crafted link does not tell a visitor they own someone else’s name | `registration.spec.ts` | #1247 (WEB-1490), see [the test plan](./registration-banner-web1490-test-plan.md) |
| Try again after a failed approve keeps the commitment that landed on its second send | `registration.spec.ts` | #1284 (WEB-1229), see [the test plan](./stale-retry-error-web1229-test-plan.md) |
| a resolver already deployed at the wallet’s address (as manager deploys it) is reused | `registration.spec.ts` | #1310 (WEB-1572), see [the test plan](./resolver-reuse-web1572-test-plan.md) |
| a reload after register lands resumes the run and sets the ETH address once | `registration.spec.ts` | #1746 (WEB-2143) and #1784 (WEB-2163): a reload at the Set ETH address prompt left the name with no ETH address and the page on "already registered" |
| a register page whose price reads fail offers no token and no Register, then recovers on Try again | `registration.spec.ts` | #1221 (WEB-1485), see [the test plan](./zero-price-checkout-web1485-test-plan.md) |
| attaches the resolver the factory deployed, not one another contract announced first | `resolver.spec.ts` | #1832 (WEB-2200): a relayed deploy pointed the name at an address another contract announced, see [the test plan](./deployed-proxy-address-web2200-test-plan.md) |
| blocks detaching a registry with third-party subnames until the exact blast radius is acknowledged… | `transfer.spec.ts` | #1170: the registry-detach consent gate |
| shows "Registry detached" instead of "Configure registry" after a detach transfer | `transfer.spec.ts` | #1170: a detached slot let the new holder re-mint the old subnames |
| keeps the restore disabled while the previous registry has to be upgraded | `transfer.spec.ts` | #1886 (WEB-2199): a detached name could be pointed back at a registry on an outdated implementation (about 5s after the name is made), see [the test plan](./restore-previous-registry-web2199-test-plan.md) |
| a byte-for-byte copy of a verified registry at another address is not called verified | `registry-upgrade.spec.ts` | #1882 (WEB-2332): every registry not on the mainnet-only untrusted list read "Verified", copies and outdated implementations included (about 5s, no name needed), see [the test plan](./verified-registry-label-web2332-test-plan.md) |
| does not ask a wallet on another network to send, and says why | `transfer.spec.ts` | #1108 (WEB-281), see [the test plan](./chain-mismatch-web281-test-plan.md) |
| lets the user opt out of the ETH repoint when the resolver detach is not on offer | `transfer.spec.ts` | #1217 (WEB-1508), see [the test plan](./transfer-eth-addr-strand-web1508-test-plan.md) |
| offers the handover on by default for an unwrapped 2LD, warning when it is switched off | `transfer.spec.ts` | #1559, see [the test plan](./transfer-manager-handover-1559-test-plan.md) |
| registers a name after connecting from the pricing page | manager `registration.spec.ts` | the connect-from-pricing registration path |
| a duplicated tab does not free the original’s claim, and is told to wait for it | `registration-rhinestone.spec.ts` | WEB-1702, see [the test plan](./registration-tab-lock-web1702-test-plan.md) |
| Try again renews when the expiry moved, but only by a shorter renewal | `profile.spec.ts` | #1847 (WEB-2194): a retry counted any expiry increase as its own renewal and showed "Renewal Complete!" without renewing, see [the test plan](./renewal-retry-target-web2194-test-plan.md) |
| a grace-period name is offered for renewal from the dashboard and listed on /upgrade | `migration-grace.spec.ts` | WEB-424, see [the test plan](./migration-grace-web424-test-plan.md) |
| switching accounts clears active records but keeps the archive (the report repro) | `transaction-history.spec.ts` | WEB-1223, see [the test plan](./transaction-history-web1223-test-plan.md) |

## Known failures

These are marked `test.fixme()`, so they are skipped with the reason in the
report. Under the bug they hang until their timeout rather than fail an
assertion, which `test.fail()` cannot absorb. Remove the marker in the PR that
fixes the bug, and check the test passes there.

None at the moment.

## Adding or removing a test

Tag the test `@smoke` next to its existing tags, and add it to one of the
tables above with the reason. A smoke test must pass on a fresh CI stack
with bigname mocked, or skip there with a stated reason. Keep the suite
inside the CI job's 30-minute timeout per shard; the registration tests are
the slow ones, at about a minute each for the commit-reveal wait.
