# Explorer verification map

This directory is the maintained source for verifying the user-facing behaviour of the ENS Explorer (`apps/portal`). Read this index before driving the app, then read the matching feature file. The feature files are the map of the app: routes, stable handles, expected behaviour, known defects and what proof looks like. They hold no scripts: you write the script for the change you check, every time (`SKILL.md`, Drive).

## Baseline preconditions

- Launch with `pnpm verify explorer start` for page features, `pnpm verify explorer start --preview` for link previews and `pnpm verify explorer start --fork` for wallet features. Keep the printed session ID and `RUN_DIR`.
- Require exit 0 from `pnpm verify doctor <session>` before driving. Never drive a server this skill did not launch.
- In dev and preview the app reads live Sepolia data. No wallet is connected and nothing is written to the chain. In a stack run the app reads the run's own chain and bigname, and the wallet writes there only.
- Sepolia names in use, each seen rendering on 2026-12-09 at base `2a9a816ee`, before the app moved to the 2026-12-07 Sepolia contracts (ensjs 5.4.3 on main). The ENSv2 name `jooooe.eth` belongs to the earlier ENSv2 set: confirm it first on main and replace it if it no longer renders as ENSv2.
  - `gregskril.eth`: ENSv1, owner `0x179A862703a4adfb29896552DF9e307980D19285` (whose primary name is `gregskril.eth`), 8 records including text `avatar` = `https://gregskril.com/img/profile.jpg` and address `60` = the owner, 1 subname `testing.gregskril.eth`.
  - `0x179A862703a4adfb29896552DF9e307980D19285`: holds 21 names, 4 of them matching `gregskril`.
  - `nick.eth`: ENSv1, 1 subname `weeerewrew.nick.eth`.
  - `jooooe.eth`: ENSv2, subregistry set, 1 role holder.
  - `alice.eth`: ENSv1, no subnames.
  - `zz-verify-nonexistent-8f3a2c91.eth`: available. `0x7a3d5c19e4b8f2a6c0d1e9b3f4a5c6d7e8f9a0b1`: holds no names.
- Replace a name that stops rendering with one found through the app: the hero search, a name's `Subnames` list, or the names list of an owner address. Record the replacement in the feature file.

## Wallet-gated pages

- Reachable without a wallet and mapped here: the home page, search, the name overview, Records, Subnames and the address pages.
- Reachable without a wallet but with no feature file yet: the other name tabs in read mode (Address Resolution, Resolver, Ownership, Roles or Fuses, Registry, Token info, History), registry, resolver and TLD pages, and the register page up to its payment step.
- Not reachable without a wallet: registration past its payment step, `Edit records`, `Create subname`, change resolver, transfer, burn fuses, link a name, `Extend` and `Renew` payment, registry upgrade. A no-wallet run shows `Wallet not connected` or a permission message there.
- These pages are driven on a stack run (`pnpm verify explorer start --fork`, see `SKILL.md`, Stack mode) with `pnpm verify drive <session> <script.mjs> --wallet`: the run's own copy of the e2e stack (Anvil forking Sepolia, and bigname indexing it) and the headless wallet of the browser tests, pointed at that Anvil. Two recipes cover them: [Registration](./registration.md), which also makes the run's own name, and [Edit records](./edit-records.md), on that name, with a second account refused. The other wallet-gated pages follow the same way: the run's own name, `--wallet`, `switchAccount()` for another account, the dialog driven as in `registration.md`, a check on the chain and in bigname.
- On the run's chain, names from before the copy's starting point are missing or incomplete in bigname: a run creates its own names. A rewind of more than 32 blocks stops bigname's runner (`SKILL.md`, Stack mode, Limits).
- Report a feature that needs a service the run does not start (bundler, paymaster, orchestrator, metadata service, L2 forks) as not verified, with that reason.

## Driving conventions

- Start from the baseline. `drive.mjs` opens a fresh browser context for each viewport.
- Drive the change with your own script at both viewports (`SKILL.md`, Drive). A wallet feature adds `--wallet`.
- Prefer roles and accessible names (`getByRole('combobox', { name: 'Search for a name, wallet, or contract' })`), then visible English text. Many accessible names carry an icon name in front (`Cards Stack Records`), so match sidebar links with a regular expression anchored at the end, such as `/(^|\s)Records$/`.
- Icons are SVGs with `<title>` elements that repeat row labels (`Resolver`). Filter text locators with `.filter({ visible: true })`.
- Scope a locator to its region when the same accessible name appears more than once: the main content (`getByRole('main')`) or a named dialog, such as the mobile sidebar sheet. The desktop sidebar has no landmark role; scoping to `main` leaves it out. The sidebar and the page often repeat link names: on `/tld/eth` at desktop, `eth` is a sidebar link (to `/tld/eth`) and a link in the history list (to `/eth`).
- When Playwright reports that another element intercepts pointer events, the control is covered for a user too. Report it as a finding with the step's `-failure.png`. Never click through with `force: true` or `dispatchEvent`; drive the visible control a user would click. Observed on 2026-12-09: on `/tld/eth` the owner's `Wallet Address` icon link is covered at both viewports and the truncated address link next to it takes the click; on a name page the `Parent` chip did not take the click in a cold run.
- For a page this map does not cover, start from a snapshot of the page (`scripts/snapshot.mjs`, see `SKILL.md`, Drive).
- Branch on `viewport`. Below 768 px, click `getByRole('button', { name: 'Open navigation' })` and scope sidebar actions to `getByRole('dialog', { name: 'Sidebar' })`. Use `Close navigation` to dismiss the sheet. `Toggle Sidebar` collapses or expands the desktop sidebar.
- Below 768 px, the address page's `Names` list and the `Subnames` list use cards. `Records` keeps a horizontally scrollable table.
- Wait for the expected text with `expect` (30 s). Pages can show `Loading profile...` and `Surfacing everything you need.` in sequence. Avoid fixed sleeps. The [registration transaction loop](./registration.md) waits one second between checks only when no action is available. It stops on success or after seven minutes.
- The analytics consent banner (`region "Analytics consent"`) covers the bottom right at desktop and the bottom of the screen at mobile. Never click `Yes, happy to help`. Click `No thanks` only when it covers a control the script needs.
- In dev, the TanStack Router devtools button (`Open TanStack Router Devtools`) sits in the bottom-right corner. Production builds have none.
- Third-party analytics and support hosts are blocked by default (see `SKILL.md`, Drive).
- Treat every quoted string as literal.

## Proof and skip reporting

- Cite `result.json`, `SUMMARY.md`, `video.webm` of every drive, and `summary.txt` of every probe. For a wallet feature also `wallet.jsonl` and the `evidence/chain/` files of the checks on the chain and in bigname.
- Capture the user action and the resulting state: one step per action, each with its screenshot and ARIA snapshot.
- Name the feature, the sub-feature IDs proven, the viewport and the run mode with every artifact.
- Report a failing step with its error line and its `-failure.png`. Do not report it as verified through another entry point.
- Report an unreachable path (wallet-gated, missing data) with the attempted step and the unmet precondition.
- Page features in dev prove the app; the same script in preview also proves the production build under its CSP.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behaviour. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behaviour.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with <harness>` starts with `Preconditions:` and uses labelled bullets that pair each user action with the exact handle and the observable result. It names no script file.
4. `Gotchas` lists traps that can waste or invalidate a verification run, with the date a live behaviour was seen.

Keep implementation details out of the map. Name only user paths, stable handles, required state, the skill's commands and observable proof.

## Features

- [Search](./search.md) covers the home page hero search, the `Mod+K` dialog and the sidebar search, for names, addresses, available labels and short labels.
- [Name overview](./name-overview.md) covers the overview of ENSv1 and ENSv2 names, a missing subname and an available name.
- [Records](./records.md) covers the records table, its filter and the row details sheet.
- [Subnames](./subnames.md) covers the subnames list, its filter, opening a subname and the empty state.
- [Address page](./address.md) covers reaching an address from an owner badge, its names list and filter, and an address with no names.
- [Link previews](./link-previews.md) covers the Worker's preview images under `/og/` and the meta tags it injects into page HTML.
- [Registration](./registration.md) covers registering an available `.eth` name with the wallet on a stack run, from the search to the owner on the page, on the chain and in bigname.
- [Edit records](./edit-records.md) covers adding and changing a text record as the owner, and the refusal to another account and to no wallet.
