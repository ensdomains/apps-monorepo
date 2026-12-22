# Search

Search lets a user type a name, a label or an address and jump to its page. Results appear in a list under the input after a short pause: a registered name reads `View ENS name details`, an address reads `View address details`, an unregistered `.eth` name reads `Available to register` with a `Register` link, and a label under three characters shows a notice instead of results.

## Sub-features

- `search-name` finds a registered name and opens its overview.
- `search-address` finds an address and opens its address page with Enter.
- `search-available` offers an unregistered label as `.eth` with a `Register` link to the register page.
- `search-short` shows `Names are at least 3 characters` for a two-character label.
- `search-dialog` opens the search dialog with `Mod+K` on a name page and picks a result (desktop only).
- `search-sidebar` searches from the sidebar of a name page and opens the result.

## How to get to it (user POV)

- The hero combobox on the home page `/`.
- `Mod+K` (Cmd+K on macOS, Ctrl+K elsewhere) on any page with a sidebar opens a dialog named `Search`.
- The sidebar combobox `Search...` on name, address, registry, resolver and TLD pages; at mobile width it sits in the sidebar sheet.
- The search icon button of a collapsed desktop sidebar opens the same dialog.

## Driving it with drive.mjs

Preconditions:

- A dev or preview run whose doctor passed.
- `gregskril.eth` and `nick.eth` are registered and `0x179A862703a4adfb29896552DF9e307980D19285` holds names (baseline).
- `zz-verify-nonexistent-8f3a2c91.eth` is unregistered.

- **Open home.** Go to `/`. Handle `getByRole('combobox', { name: 'Search for a name, wallet, or contract' })`. The title ends in `ENS Explorer App` and the combobox is visible.
- **Find a name (`search-name`).** Fill the combobox with `gregskril.eth`. The first `getByRole('option', { name: /gregskril\.eth/ })` contains `View ENS name details`.
- **Open it.** Click that option. The URL is `/gregskril.eth`, the `h1` contains `gregskril.eth`, the title is `gregskril.eth — ENS Explorer App`.
- **Find an address (`search-address`).** On `/`, fill `0x179A862703a4adfb29896552DF9e307980D19285`; the first option contains `View address details`; press Enter on the combobox. The URL is `/addr/0x179A862703a4adfb29896552DF9e307980D19285` and the `h1` contains the address.
- **Unregistered label (`search-available`).** On `/`, fill `zz-verify-nonexistent-8f3a2c91`. An option containing `Available to register` holds `getByRole('link', { name: 'Register' })` with `href` `/register?name=zz-verify-nonexistent-8f3a2c91.eth`.
- **Short label (`search-short`).** Fill `ab`. The text `Names are at least 3 characters` is visible.
- **Keyboard dialog (`search-dialog`, desktop).** On `/gregskril.eth`, press `ControlOrMeta+k`. `getByRole('dialog', { name: 'Search' })` is visible; fill its `combobox` with `nick.eth` and click the option containing `View ENS name details`. The URL is `/nick.eth`, the dialog is hidden, the `h1` contains `nick.eth`.
- **Sidebar search (`search-sidebar`).** Open `/gregskril.eth`. On mobile, click `getByRole('button', { name: 'Open navigation' })` to open the `Sidebar` sheet. At either width, fill the visible `getByRole('combobox', { name: 'Search...' })` with `nick.eth` and click the matching option. The URL is `/nick.eth` and the `h1` contains `nick.eth`. On mobile, check that `getByRole('dialog', { name: 'Sidebar' })` is hidden.
- **Proof.** Each drive folder holds `video.webm`, `video.gif`, one screenshot and ARIA snapshot per step, and `result.json`: the result list under the input, the page reached, and its URL and `h1`.

## Gotchas

- At mobile width, picking a result in the sidebar search navigates to the name but leaves the sidebar sheet open over the page, so a check that the sheet closes after picking a result fails at mobile width. Seen on 2026-12-09 at base `2a9a816ee`; the sidebar's own links close the sheet. Report it as an app defect, not a harness failure. Such a failing assertion waits its full 30 s before it reports.
- On desktop and mobile, typing in the home page search keeps focus in the field and shows a list below it. The nonmodal popover has the `dialog` role and contains a `listbox`. Use `getByRole('option')` to select a result. `Mod+K` opens a separate dialog named `Search`.
- On mobile, long labels are shortened with an ellipsis (`zz-verify-nonexist…2c91.eth`). Match options by their description text or link target.
- A label also gets `.xyz`, `.box`, `.com` and `.lol` suggestions; take the `.eth` row by its description.
- Results appear after a debounce and the description shows a skeleton first. Wait for the description text.
- The `Register` link is a plain anchor and does a full page load; the option itself navigates inside the app.
- The hero placeholder is transparent from the `sm` breakpoint up. Locate the hero by its accessible name, never by placeholder.
- `e2e/helpers/search-input.ts` looks for placeholders that no longer exist. Do not reuse it.
- The dialog's input has no accessible name; use the only `combobox` inside the dialog named `Search`.
