# A name's profile page

A profile page shows a name's owner, expiry, records, addresses and social links, and offers favorite, share, explore and renew actions. An address has its own page that lists the names it holds.

## Sub-features

- `profile-name` renders a registered name's profile at `/<name>`.
- `profile-fixture` renders the synthetic fixtures at `/debug.example` and its siblings.
- `profile-address` renders an address page with its names list at `/<0x address>`.
- `profile-redirect` sends `/p/<name>` to `/<name>` and `/p/<0x address>` to `/<0x address>`.
- `profile-actions-visitor` shows the visitor actions: Add favorite, Share profile, Explore, Renew.
- `profile-owner-actions` shows the owner's edit bar (needs a wallet).

## How to get to it (user POV)

- Open `/<name>`, for example `/vitalik.eth`.
- Choose a result link from the landing or header search.
- Open `/<0x address>`, or choose the owner link on a profile.
- Open `/p/<name>`.
- Open a fixture: `/debug.example`, `/debug-addresses.example`, `/debug-records.example`, `/debug-long.example`, `/debug-empty.example`, `/debug-unsupported.example`, `/debug-malformed.example` (development servers only).

## Driving it with Playwright

Preconditions:

- The instance passes `doctor`.
- Keep the wallet disconnected for visitor checks. For owner checks, use [the test wallet](../SKILL.md#test-wallet) that registered the name on this instance.

- **Fixture profile.** `await page.goto('/debug.example')`. The heading `debug.example` (level 1) is visible, with the section headings "About", "Contact", "Addresses" and "Social". No chain read is needed.
- **Registered profile.** `await page.goto('/vitalik.eth')`. The heading `vitalik.eth` is visible with the owner link `/0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045`, the text "Registered" and "Expires", and the heading "Addresses".
- **Visitor actions.** `expect(page.getByRole('button', { name: 'Add favorite' })).toBeVisible()`, then the same for the button `Share profile`, `page.getByRole('link', { name: 'Explore' })` (an external link to the Sepolia Explorer) and, on a renewable name, `page.getByRole('button', { name: 'Renew' })`.
- **Redirect.** `await page.goto('/p/debug.example')`; `expect(page).toHaveURL(/\/debug\.example$/)`.
- **Address page.** `await page.goto('/0x0000000000000000000000000000000000000001')`. The heading "Names" and the textbox "Search names" are visible; each held name is a link `href="/<name>"`. Call `hydrated` on the textbox before typing into it.
- **Mobile.** Repeat the fixture profile with `--viewport mobile`; compare `document.documentElement.scrollWidth` with `clientWidth` in `page.evaluate` and read `final.png`.
- **Proof.** `$VM drive <path to your script.mjs> --instance <id> --label profile-fixture`; the ARIA snapshot names the heading and the actions.

## Gotchas

- `/<name>` is client-rendered (`ssr: false`); wait for the heading, not the server HTML.
- The fixtures exist only in development servers and debug builds, and are not payment destinations.
- Hydration mismatch errors for the address page's "Search names" input appear in `console.log`; they are not failures.
- For "Profile actions", check the owner's edit bar. Approve the expected edit transaction and reload to verify its result. Repeat with the second account to check that it lacks owner actions.
- A name's state on Sepolia (owner, expiry) can change; assert structure, not a date.
