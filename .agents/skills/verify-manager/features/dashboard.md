# My names (dashboard) and primary name

The dashboard lists the names a connected wallet owns, with search, sort and per-name actions (renew, favorite). The primary name dialog sets which name represents the wallet. A visitor without a wallet cannot use it.

## Sub-features

- `dashboard-visitor` sends a disconnected visitor from `/dashboard` to the landing page.
- `dashboard-list` lists the wallet's names (needs a wallet).
- `dashboard-search` filters the list with the "Search my names" input (needs a wallet).
- `dashboard-primary` opens "Choose Primary Name", selects a name, presses "Set as Primary" and confirms (needs a wallet).
- `dashboard-redirect` sends a connected owner from `/` to `/dashboard` (needs a wallet).

## How to get to it (user POV)

- Open `/dashboard`.
- Connect a wallet that owns names on `/`; the landing page then redirects to `/dashboard` (`/?landing=true` keeps the landing page).
- On `/dashboard`, choose "Set primary name" while no primary name is set, or the "Primary Name" button on the primary name card afterwards.
- Open the account menu in the header and choose "Primary Name Profile" while no primary name is set. After that, the entry leads to the profile.

## Driving it with Playwright

Preconditions:

- The instance passes `doctor`.
- Visitor recipe: no wallet connected.
- For owner checks, [register a name](./registration.md) on this instance. Use [the test wallet](../SKILL.md#test-wallet) with the same account.

- **Visitor.** `await page.goto('/dashboard')`. The page shows the loading state (`getByTestId('dashboard-loading-spinner')`) and then lands on `/`; `await expect(page).toHaveURL(baseURL + '/')` and the landing input `.eth` is visible.
- List. Call `await page.goto('/dashboard')`. Wait for the spinner to disappear. Check the "Search my names" textbox and the registered name’s link in the results. The primary name card can show the same name when the list is empty.
- Search. Call `await hydrated(page.getByPlaceholder('Search my names'))`, then `fill('<part of a name>')`. Check that only matching rows remain.
- Primary name. On `/dashboard`, press "Set primary name" while none is set, or the "Primary Name" button on the primary name card afterwards. "Choose Primary Name" opens. Select "Select <label>.eth as primary name" and press "Set as Primary". Confirm if prompted. Report a required message signature as blocked.
- Landing redirect. With a connected owner, check that `/` redirects to `/dashboard` and `/?landing=true` stays on the landing page.
- Proof. Record the final URL and the owner's name link. For a primary name change, read the result back on the profile.

## Gotchas

- `/dashboard` for a visitor redirects client-side after the wallet state settles; wait for the URL, not a fixed delay.
- Wait for bigname to index a new registration before checking the list. Confirm the owner’s `/v1/addresses/{address}/names` response includes the registered name. An indexed block number alone cannot prove ownership.
- Setting a primary name asks a second question ("Set this as your primary name?") when the name points to another wallet; the recipe presses "Confirm".
- A wallet-free stand-in for a names list is the address profile (`/<0x address>`, see the profile feature); it is not the dashboard and does not prove it.
