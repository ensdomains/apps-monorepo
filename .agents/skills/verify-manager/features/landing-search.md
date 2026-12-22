# Landing and name search

The landing page lets a visitor type a name and see at once whether it is available to register, already registered, unsupported or not found. Every page carries a header search for names and addresses.

## Sub-features

- `landing-open` shows the landing page with the search input.
- `landing-available` shows a result link to the registration page for an unregistered name.
- `landing-registered` shows a result link to the profile for a registered name.
- `landing-header-search` searches from the header and lists matching names (desktop and mobile).
- `landing-clear` clears the header search with the clear button.

## How to get to it (user POV)

- Open `/`.
- Open `/?landing=true`. For a connected wallet that owns names, plain `/` redirects to `/dashboard` and `?landing=true` keeps the landing page.
- Use the header search on any page.

## Driving it with Playwright

Preconditions:

- The instance passes `doctor`.
- Outbound HTTPS works; search reads Sepolia.
- No wallet is connected.

- **Open landing.** `await page.goto('/')`; `await expect(page.getByRole('heading', { name: 'Find your name' })).toBeVisible()`; `await expect(page.getByPlaceholder('.eth')).toBeEnabled()`; `await hydrated(page.getByPlaceholder('.eth'))`.
- **Available name.** Before the steps, set `const label = 'verifymgr' + Date.now()` and `const result = page.locator('a[href="/register/' + label + '.eth"]')`. In the search step, call `await page.getByPlaceholder('.eth').fill(label)`, then `await expect(result).toBeVisible({ timeout: 30_000 })`. Check the link for `<label>.eth`, "starting at", a price, "/year" and "available".
- **Open registration.** In the next step, call `await result.click()`. Assert the URL ends in `/register/<label>.eth` and the button "Connect to register" is visible.
- **Registered name.** Call `await page.getByPlaceholder('.eth').fill('vitalik')`, then `await expect(page.locator('a[href="/vitalik.eth"]')).toBeVisible({ timeout: 30_000 })`. Check for "Registered" on the link. Click it and assert the URL ends in `/vitalik.eth`.
- **Header search, desktop (1440 px).** On `/debug.example`: `const box = page.getByRole('textbox', { name: 'Search for a name or address' })`; the box is visible at once; `await hydrated(box)`; `await box.fill('vitalik')`. A `dialog` holds the link "vitalik.eth pattern vitalik.eth Registered" with `href="/vitalik.eth"`.
- **Header search, mobile (390 px, `--viewport mobile`).** On `/debug.example` the textbox is hidden. `await page.getByRole('button', { name: 'Search', exact: true }).click()` shows it. Then `await hydrated(box)` and `await box.fill('vitalik')`. The result is a link `a[href="/vitalik.eth"]` in the page header; no dialog opens.
- **Clear, desktop.** `await page.getByRole('button', { name: 'Clear search' }).click()`. The textbox value is empty and stays visible; the result link disappears.
- **Clear, mobile.** The same click closes the panel: the textbox is hidden and the result link disappears.
- **Proof.** Use a label such as `--label landing-available-from-landing`. Capture the result link and the destination URL in separate steps.

## Gotchas

- Text typed before React hydrates an input is discarded, on the landing input and the header input alike. Call `hydrated(locator)` first and assert the value after `fill`.
- After each landing or header search, wait for the expected link through the [debounce](../../../../apps/manager/src/features/landing/check-availability/CheckAvailability.tsx) and chain read. Set a deadline on the assertion, for example `{ timeout: 30_000 }` as in the [Manager profile checks](../../../../e2e/projects/manager/tests/profile.spec.ts). Fail the step if the link misses it. `--timeout` limits the entire drive.
- Without network access the result never appears and a script fails at the result step. That is a failure, not a skip.
- A label shorter than 3 characters has no registration page; see the registration feature.
- `vitalik.eth` is Sepolia state. If it is not registered on the day, use another registered name and say so.
- The landing page and the header both carry a search: `getByPlaceholder('.eth')` is the landing input; the header textbox has the placeholder "Search name, address...".
- At mobile width the header shows a "Connect" button; at desktop width it shows "Connect login".
