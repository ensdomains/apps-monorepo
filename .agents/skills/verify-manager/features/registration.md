# Registration

The registration page lets a visitor pick a registration length for an available `.eth` name, see the price and connect a wallet to register. A connected wallet continues to payment, waits for the registration and finishes on a completion banner. Names that cannot be registered end on a fallback card, an error card or a redirect.

## Sub-features

- `register-visitor` shows the pricing page for an available name with the "Connect to register" button.
- `register-duration` switches the registration length (Starter 1 year, Committed 3 years, Long-term identity 6 years).
- `register-too-short` sends a label under 3 characters to its profile URL with a "too short" card.
- `register-unsupported-tld` shows an "unsupported TLD" card for a non-.eth name.
- `register-redirect` sends an already registered name to `/<name>` and an upper-case spelling to the lower-case URL.
- `register-subname` shows an error card for a subname.
- `register-wallet` continues to payment, registers and completes (needs a wallet).

## How to get to it (user POV)

- Choose the available-name result on the landing or header search.
- Open `/register/<label>.eth` directly.
- Choose "Renew" on an expired name that is past its grace period; `/renew/<name>` redirects here.

## Driving it with Playwright

Preconditions:

- The instance passes `doctor`.
- Outbound HTTPS works.
- The label under test is unregistered: use `verifymgr<epoch ms>`.

- **Visitor pricing page.** `await page.goto('/register/' + label + '.eth')`. The heading `<label>.eth` (level 1), the three duration buttons and `page.getByRole('button', { name: /connect to register/i })` are visible. The duration buttons have the accessible names "Starter Try it out 1 year ...", "Committed Make it yours 3 years ... Most popular" and "Long-term identity Best yearly price 6 years ...", followed by price text. The landing search reaches this page too (see the landing feature).
- **Duration.** `await page.getByRole('button', { name: /Starter/ }).click()`. That button has `aria-pressed="true"` and `await expect(page.locator('main')).toContainText(/Registering for\s*1 year/)` passes.
- **Too short.** `await page.goto('/register/ab.eth')`. The URL becomes `/ab.eth`; `getByText(/is too short to register/)` and `getByRole('link', { name: /Return to Dashboard/ })` are visible. The name and the sentence are separate elements; match the sentence alone.
- **Unsupported TLD.** `await page.goto('/register/foo.com')`. `getByText(/uses an unsupported TLD/)` and `getByRole('link', { name: 'Supported TLD documentation' })` are visible; the URL stays.
- **Already registered.** `await page.goto('/register/vitalik.eth')`. The URL becomes `/vitalik.eth`.
- **Upper case.** `await page.goto('/register/VerifyMgr9999999998.eth')`. The URL becomes `/register/verifymgr9999999998.eth`.
- **Subname.** `await page.goto('/register/a.verifymgr9999999998.eth')`. The text "Error loading name: Subnames are not supported" and a "Try again" button appear.
- Wallet flow. Press "Connect to register". Connect [the test wallet](../SKILL.md#test-wallet) and choose "Continue to payment". Follow the [Manager registration test](../../../../e2e/projects/manager/tests/registration.spec.ts). Pay in USDC with the first account and choose "Set up later". Approve each expected transaction separately until the status shows "Registration Complete".
- Proof. Capture the registration steps and open `/<name>` to verify ownership. Under "Owner" the profile shows the account's primary name, which is the new name after a first registration, or a shortened address if none is set. Check that this link's `href` is `/<address>` of the selected account, ignoring case.

## Gotchas

- Use a fresh label on every run; a label registered by an earlier run no longer reaches the pricing page.
- Prices come from the chain and change; assert the button names, not the dollar amounts.
- A label with fewer than 3 characters never reaches the pricing page.
- The text "Registering for 1 year" is split across elements; match it with `\s*` between the words and the number.
- The register route redirects during load; wait for the final URL before asserting.
- The first payment on a new fork can say "You do not have enough funds to complete this transaction." although the wallet is funded: the app's first balance reads are aborted while the fork is cold. Run the same script once more before you report a defect.
- If the fork or an expected transaction is unavailable, report which step you reached. The pricing page alone proves no registration.
