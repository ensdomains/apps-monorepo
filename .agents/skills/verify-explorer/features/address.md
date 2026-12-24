# Address page

The address page at `/addr/<address>` shows the full address as its heading and a `Names` section with some of the names the address holds. Its `Names` tab at `/addr/<address>/names` lists every name with its expiry and roles, with a search box and filters; the heading reads `<short address> / Names (N)` and changes to `Names (N matching)` while filtering. An address that holds nothing shows `No names yet`.

## Sub-features

- `address-from-owner` reaches the owner's address page from the owner badge of a name.
- `address-overview` shows the full address as the `h1` and a `Names` section with name links.
- `address-names` lists the names in the `Names` tab with a count.
- `address-filter` narrows the list to names matching a typed text.
- `address-empty` shows `No names yet` for an address with no names.

## How to get to it (user POV)

- The `Wallet Address` chip of an owner badge on a name's overview: hover the badge (desktop) or tap it (touch), then choose the chip.
- A search for the address (see `search.md`, `search-address`).
- The sidebar links `Names`, `Address Resolution`, `Reverse Resolution` and `History` on an address page (this file maps `Names` only).
- Direct URL `/addr/<address>`.

## Driving it with drive.mjs

Preconditions:

- A dev or preview run whose doctor passed.
- `gregskril.eth` is owned by `0x179A862703a4adfb29896552DF9e307980D19285`, which holds 21 names, 4 matching `gregskril`; `0x7a3d5c19e4b8f2a6c0d1e9b3f4a5c6d7e8f9a0b1` holds none (baseline).

- **Open the name.** Go to `/gregskril.eth`. The `h1` is `gregskril.eth`.
- **Owner badge (`address-from-owner`, `address-overview`).** In `main`, take the first `[data-entity-chips]` element that contains `getByRole('link', { name: 'Wallet Address' })`. Desktop: hover its parent badge, then click the chip. Mobile: tap the parent badge, then tap the chip. The URL is `/addr/0x179A862703a4adfb29896552DF9e307980D19285`, the `h1` is the full address, `getByRole('heading', { name: 'Names', level: 2 })` is visible, and a visible link ending in `.eth` shows.
- **Names tab (`address-names`).** On desktop, click `getByRole('listitem').getByRole('link', { name: 'Names', exact: true })`. On mobile, click `getByRole('button', { name: 'Open navigation' })`, then `getByRole('dialog', { name: 'Sidebar' }).getByRole('link', { name: 'Names', exact: true })`. The URL ends in `/names`, the `h1` contains `Names (N)` with N above 0 (21 on 2026-12-09), the title ends in `names — ENS Explorer App`, and the visible `getByRole('link', { name: 'gregskril.eth', exact: true })` shows.
- **Filter (`address-filter`).** Fill `getByRole('textbox', { name: 'Search names...' })` with `gregskril`. The `h1` contains `matching` (`Names (4 matching)` on 2026-12-09), `gregskril.eth` stays visible and `test.eth` is hidden.
- **No names (`address-empty`).** Go to `/addr/0x7a3d5c19e4b8f2a6c0d1e9b3f4a5c6d7e8f9a0b1/names`. `getByRole('heading', { name: 'No names yet', level: 2 })` is visible.
- **Proof.** Screenshots of the name page, the address page, the full list, the filtered list and the empty state.

## Gotchas

- Owner badges show their chips (`Name`, `Wallet Address`, `Copy`) only while hovered or after a tap. Clicking the chip without hovering first is intercepted by the row above it; on touch the first tap on the badge opens the chips instead of navigating.
- The `h1` of the `Names` tab shows the shortened address (`0x179A…9285 / Names (21)`); only the overview `h1` shows the full address.
- `0x0000000000000000000000000000000000000001` holds names on Sepolia (2 on 2026-12-09); do not use it for the empty state.
- Desktop renders a table and mobile renders cards; match name links by accessible name and filter `{ visible: true }`.
- Bulk `Extend` and the `Disconnect` button appear only with a connected wallet.
- The address holds names in several states and its count changes as names expire or are registered; assert a count above 0 and note it.
