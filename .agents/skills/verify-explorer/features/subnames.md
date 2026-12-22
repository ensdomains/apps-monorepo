# Subnames

The Subnames tab at `/<name>/subnames` lists the subnames under a name with their owners. The heading reads `<name> / Subnames (N)`; a search box filters the list once there is at least one subname. Desktop shows a table with `Subname` and `Owner` columns; mobile shows one card per subname. A name with no subnames shows `No subnames yet`.

## Sub-features

- `subnames-list` shows `Subnames (N)` and an entry for each subname with its owner.
- `subnames-filter` keeps a subname whose label matches the typed text.
- `subnames-empty-filter` shows `No subnames found.` for a filter that matches nothing.
- `subnames-open` opens a subname's own overview from the list.
- `subnames-none` shows `No subnames yet` for a name without subnames.

## How to get to it (user POV)

- The sidebar link `Subnames` on a name page (desktop).
- The `Subnames N` counter card on the name overview (the visible way in at mobile width while the sidebar sheet is closed).
- Direct URL `/<name>/subnames`.

## Driving it with drive.mjs

Preconditions:

- A dev or preview run whose doctor passed.
- `gregskril.eth` has the subname `testing.gregskril.eth` owned by `0x179A862703a4adfb29896552DF9e307980D19285`; `alice.eth` has no subnames (baseline).

- **Open the name.** Go to `/gregskril.eth`. The `h1` is `gregskril.eth`.
- **Go to subnames (`subnames-list`).** Desktop: click `getByRole('listitem').getByRole('link', { name: /(^|\s)Subnames$/ })`. Mobile: click `getByRole('main').getByRole('link', { name: /Subnames \d+/ })`. The URL is `/gregskril.eth/subnames` and the `h1` contains `Subnames (N)` with N above 0 (1 on 2026-12-09).
- **The entry (`subnames-list`).** The visible `getByRole('link', { name: 'testing.gregskril.eth', exact: true })` shows, and the first visible `getByRole('link', { name: 'Wallet Address' })` in `main` has `href` `/addr/0x179A862703a4adfb29896552DF9e307980D19285`.
- **Filter (`subnames-filter`).** Fill `getByRole('main').getByRole('textbox', { name: 'Search...' })` with `testing`. The subname link stays visible.
- **Empty filter (`subnames-empty-filter`).** Fill `zz-no-such-subname`. The subname link is hidden and the visible text `No subnames found.` shows.
- **Open the subname (`subnames-open`).** Clear the filter and click the subname link. The URL is `/testing.gregskril.eth`, the `h1` is `testing.gregskril.eth`, and the first `getByRole('link', { name: 'gregskril.eth', exact: true })` has `href` `/gregskril.eth` (the parent).
- **No subnames (`subnames-none`).** Go to `/alice.eth/subnames`. The `h1` contains `Subnames` and `getByRole('heading', { name: 'No subnames yet', level: 2 })` is visible.
- **Proof.** Screenshots of the list, the filter states, the subname's overview and the empty state.

## Gotchas

- Desktop renders table rows; mobile renders cards without the `row` role. Locate the subname by its link and filter `{ visible: true }`.
- The list search is a `textbox` named `Search...`; the sidebar search is a `combobox` with the same name. Scope to `main` and use the role.
- The search box appears only when the name has at least one subname.
- Subnames come from the bigname indexer and can lag a new on-chain subname.
- `Create subname`, change-expiration and delete controls need a wallet with the right roles; a no-wallet run proves the list only.
- `nick.eth` (subname `weeerewrew.nick.eth`) is a second parent with a subname if `gregskril.eth` loses its subname.
