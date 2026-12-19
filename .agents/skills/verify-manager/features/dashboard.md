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
- Open the account menu in the header and choose the primary name entry.

## Driving it with Playwright

Preconditions:

- The instance passes `doctor`.
- Visitor recipe: no wallet connected.
- Wallet recipes: the e2e test wallet (`@ensdomains/headless-web3-provider`) connected on a private Sepolia fork with bundler, paymaster and orchestrator services. The skill provides no such stack; every wallet recipe reports `blocked: needs the private chain stack`.

- **Visitor.** `await page.goto('/dashboard')`. The page shows the loading state (`getByTestId('dashboard-loading-spinner')`) and then lands on `/`; `expect(page).toHaveURL(baseURL + '/')` and the landing input `.eth` is visible.
- **List (blocked).** With a connected wallet that owns a name, `await page.goto('/dashboard')`; the spinner disappears, the names table lists the name as a link and the textbox "Search my names" is visible.
- **Search (blocked).** `await hydrated(page.getByPlaceholder('Search my names'))`, then `fill('<part of a name>')`; only matching rows remain.
- **Primary name (blocked).** Open the primary name dialog; the heading "Choose Primary Name" appears. Choose the option `getByRole('button', { name: 'Select <label> as primary name' })`, press `getByRole('button', { name: 'Set as Primary' })`; when the dialog "Set this as your primary name?" appears, press "Confirm". The toast "Primary name set successfully" appears.
- **Landing redirect (blocked).** With the connected owner wallet, `await page.goto('/')` ends on `/dashboard`; `await page.goto('/?landing=true')` stays on the landing page.
- **Proof.** For the visitor recipe: the run folder shows the final URL `/`. For the wallet recipes the proof adds the primary name read back from the profile page; that read-back is unproven until the private chain stack exists.

## Gotchas

- `/dashboard` for a visitor redirects client-side after the wallet state settles; wait for the URL, not a fixed delay.
- The names list and the primary name flow read the chain through the connected wallet; without the private stack there is nothing to list.
- Setting a primary name asks a second question ("Set this as your primary name?") when the name points to another wallet; the recipe presses "Confirm".
- A wallet-free stand-in for a names list is the address profile (`/<0x address>`, see the profile feature); it is not the dashboard and does not prove it.
