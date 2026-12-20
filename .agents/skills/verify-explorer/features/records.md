# Records

The Records tab at `/<name>/records` lists every record the name's resolver holds: text records (key and value), address records (coin type, chain name and address) and the content hash. The heading reads `<name> / Records (N)`. A search box filters the rows, and each row's `More` button opens a details sheet with the record and its resolver.

## Sub-features

- `records-list` shows `Records (N)` with N rows, including a text record and the `60` (ETH) address record.
- `records-filter` narrows the rows to those matching a typed key.
- `records-empty-filter` shows `No results.` for a filter that matches nothing.
- `records-details` opens a sheet for one row showing its key and value.

## How to get to it (user POV)

- The sidebar link `Records` on a name page (desktop).
- The `Records set N` counter card on the name overview (the visible way in at mobile width while the sidebar sheet is closed).
- Direct URL `/<name>/records`.

## Driving it with drive.mjs

Preconditions:

- A dev or preview run whose doctor passed.
- `gregskril.eth` has 8 records including text `avatar` = `https://gregskril.com/img/profile.jpg` and address `60` = `0x179A862703a4adfb29896552DF9e307980D19285` (baseline).

- **Open the name.** Go to `/gregskril.eth`. The `h1` is `gregskril.eth`.
- **Go to records (`records-list`).** Desktop: click `getByRole('listitem').getByRole('link', { name: /(^|\s)Records$/ })`. Mobile: click `getByRole('main').getByRole('link', { name: /Records set \d+/ })`. The URL is `/gregskril.eth/records` and the `h1` contains `Records (N)` with N above 0 (8 on 2026-12-09).
- **Rows (`records-list`).** Rows are `getByRole('main').getByRole('row')` that contain `getByRole('button', { name: 'More' })`; their count equals N. `getByRole('row', { name: /^text avatar / })` contains `https://gregskril.com/img/profile.jpg`; `getByRole('row', { name: /^address 60 /i })` contains `0x179A862703a4adfb29896552DF9e307980D19285`. The title is `gregskril.eth > records — ENS Explorer App`.
- **Filter (`records-filter`).** Fill `getByRole('textbox', { name: 'Search records...' })` with `avatar`. One row remains and it contains the avatar URL.
- **Empty filter (`records-empty-filter`).** Fill `zz-no-such-record`. No row remains and `No results.` is visible.
- **Details (`records-details`).** Clear the filter (N rows again), then click `More` in the `text avatar` row. `getByRole('dialog', { name: /text record/i })` is visible and contains the avatar URL; its text starts `Text Record Key avatar Value`.
- **Proof.** Screenshots of the full table, the filtered table, the empty filter and the open sheet, each with the `Records (N)` heading.

## Gotchas

- Row cells concatenate without spaces in `textContent` (`address60eth`), so `hasText` with word boundaries misses; match rows by accessible name (`/^address 60 /i`).
- The chain label in the key cell is upper case on screen (`ETH`) and lower case in the accessible name (`eth`); match it case-insensitively.
- The details sheet shows `Loading history...` for a while after it opens; assert the record value, not the history.
- `Edit records` appears only for a connected owner or manager; a no-wallet run never shows it.
- Record values belong to the name's owner and can change. If an assertion on `avatar` or `60` fails, open `/gregskril.eth/records` with a drive, confirm the live values, and update this file.
