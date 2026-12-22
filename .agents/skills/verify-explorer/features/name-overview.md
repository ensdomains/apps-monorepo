# Name overview

The overview at `/<name>` shows a name as a heading with a copy button, its metadata rows (`Expires`, `Registered`, `Owner`, `Parent`, `Resolver`, `Protocol`, `Name Wrapper` for ENSv1 names with a holder, and `Subregistry` for ENSv2), counter cards that link to the name's tabs, and a `Recent History` timeline. A name that does not exist shows `Name not found`. An unregistered `.eth` name shows that it is available with a `Register` link.

## Sub-features

- `overview-v1` shows an ENSv1 name: heading, title, copy button, metadata rows, `Protocol` `ENSv1`, owner linking to the owner's address.
- `overview-counters` shows `Records set N` and `Subnames N` cards linking to `/<name>/records` and `/<name>/subnames`.
- `overview-history` shows `Recent History` with a `Full history` link and a `registered` entry.
- `overview-v2` shows an ENSv2 name: `Protocol` `ENSv2`, `Subregistry`, and a `Role holders N` card linking to `/<name>/roles`.
- `overview-missing` shows `Name not found` and `<name> does not exist.` for a subname with no data.
- `overview-available` shows `<name> is available!` with a `Register` link for an unregistered `.eth` name.

## How to get to it (user POV)

- Direct URL `/<name>`.
- A search result (see `search.md`).
- A subname link in a parent's `Subnames` list (see `subnames.md`).
- The breadcrumb link at the start of a tab heading such as `gregskril.eth / Records`, the name link at the top of the sidebar, and name badges anywhere in the app.

## Driving it with drive.mjs

Preconditions:

- A dev or preview run whose doctor passed.
- `gregskril.eth` (ENSv1) and `jooooe.eth` (ENSv2) render (baseline).

- **Open the name (`overview-v1`).** Go to `/gregskril.eth`. `getByRole('heading', { level: 1 })` has text `gregskril.eth`, the title is `gregskril.eth — ENS Explorer App`, and the first `getByRole('button', { name: 'Copy gregskril.eth' })` is visible.
- **Metadata rows (`overview-v1`).** Inside `getByRole('main')`, check for the visible texts `Expires`, `Registered`, `Owner`, `Parent`, `Resolver`, `Protocol` and `ENSv1`. In the `Owner` row, wait for the `Wallet Address` link to have `href` `/addr/0x179A862703a4adfb29896552DF9e307980D19285`. For an ENSv1 name with a holder, wait for the `Name Wrapper` row to show `Wrapped` or `Unwrapped`. Lapsed names and ENSv2 names omit this row.
- **Counter cards (`overview-counters`).** `getByRole('link', { name: /Records set \d+/ })` has `href` `/gregskril.eth/records`; `getByRole('link', { name: /Subnames \d+/ })` has `href` `/gregskril.eth/subnames`. Note the counts (`Records set 8`, `Subnames 1` on 2026-12-09). A prior check of `gregskril.eth` showed `Fuses burned 1`. If the card appears, check that it links to `/gregskril.eth/fuses` and record the displayed count.
- **Recent history (`overview-history`).** `getByRole('heading', { name: 'Recent History', level: 2 })` is visible, `getByRole('link', { name: 'Full history', exact: true })` has `href` `/gregskril.eth/history`, and a visible `registered` entry shows.
- **ENSv2 name (`overview-v2`).** Go to `/jooooe.eth`. The `h1` is `jooooe.eth`, visible text `ENSv2` and `Subregistry` show, and `getByRole('link', { name: /Role holders \d+/ })` has `href` `/jooooe.eth/roles`.
- **Missing subname (`overview-missing`).** Go to `/zz-verify-missing.gregskril.eth`. `getByRole('heading', { name: 'Name not found', level: 2 })` and the text `zz-verify-missing.gregskril.eth does not exist.` are visible.
- **Available name (`overview-available`).** Go to `/zz-verify-nonexistent-8f3a2c91.eth`. `getByRole('heading', { name: 'zz-verify-nonexistent-8f3a2c91.eth is available!', level: 2 })` is visible and `getByRole('link', { name: 'Register' })` has `href` `/register?name=zz-verify-nonexistent-8f3a2c91.eth`.
- **Proof.** A screenshot of each state with the name heading; the counter values as notes in `result.json`.

## Gotchas

- Icons are SVGs whose `<title>` repeats a row label (`Resolver`); a plain `getByText('Resolver', { exact: true })` resolves to a hidden `<title>` first. Filter with `{ visible: true }`.
- Once the history loads, several buttons are named `Copy gregskril.eth` (seen in the preview build on 2026-12-09). Take `.first()`, which is the heading's copy button.
- Two links lead to the full history (`Full history` and `full History` in `See full History (N events)`); use `exact: true`.
- `jooooe.eth` is an ENSv2 name. A Sepolia ENSv2 redeploy removes names registered on ENSv2 while ENSv1 names come back. If `/jooooe.eth` stops showing `ENSv2`, find another name whose overview shows `Protocol` `ENSv2` (for example through an owner's names list) and record it here.
- The first mobile screenshot can still show `Loading` in the `Owner` row. The row shows the owner's primary name if one exists. The address is in the badge's `Wallet Address` chip, which appears on hover or tap.
- Counter values change when the owner edits the name. Assert the links and note the counts.
- Banners for the grace period, DNS sync and the ENSv1 to ENSv2 upgrade appear only for specific names or a connected owner; none show in a no-wallet run on these names.
