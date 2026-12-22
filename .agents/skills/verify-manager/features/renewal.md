# Renewal

Renewal lets the holder of a `.eth` name extend its registration. `/renew/<name>` serves names in the new registry (ENSv2) and sends names that are still in the old registry (ENSv1) to `/renew-v1/<name>`. A name that cannot be renewed shows a refusal card.

## Sub-features

- `renew-v1` shows the ENSv1 renewal page with the "Connect to renew" button for a visitor.
- `renew-redirect-v1` sends `/renew/<name>` to `/renew-v1/<name>` for a name that is still in the old registry.
- `renew-unregistered` sends an unregistered name to its registration page.
- `renew-refusal` shows "This name can't be renewed here" with the reason and a "Back to profile" link.
- `renew-wallet` pays and extends the registration (needs a wallet).

## How to get to it (user POV)

- Choose "Renew" on a profile page.
- Choose "Renew" in a dashboard row or the grace-period banner (needs a wallet).
- Open `/renew/<name>` or `/renew-v1/<name>`.

## Driving it with Playwright

Preconditions:

- The instance passes `doctor`.
- Outbound HTTPS works.
- No wallet is connected for the visitor recipes.

- **ENSv1 page.** `await page.goto('/renew-v1/vitalik.eth')`. The text "ENSv1 only", the heading `vitalik.eth` and `page.getByRole('button', { name: 'Connect to renew' })` are visible, and `await expect(page.locator('main')).toContainText(/Renewing for\s*1 year/)` passes. The duration buttons have the accessible names "Starter Try it out 1 year ...", "Committed Make it yours 3 years ... Most popular" and "Long-term identity Best yearly price 6 years ...", followed by price text; match them with `/Starter/`, `/Committed/` and `/Long-term identity/`.
- **Redirect.** `await page.goto('/renew/vitalik.eth')`; `await expect(page).toHaveURL(/\/renew-v1\/vitalik\.eth$/)`.
- **Unregistered.** `await page.goto('/renew/verifymgr9999999999.eth')`; the URL becomes `/register/verifymgr9999999999.eth` and "Connect to register" is visible.
- **Refusal.** `await page.goto('/renew/foo.com')`. The heading matching `/can.t be renewed here/`, the text "Only .eth names are supported" and the link "Back to profile" (`href="/foo.com"`) are visible. Other refusal texts: "This name is not available for renewal.", "This name has no expiry, so there is nothing to renew.", "This name is outside its renewal window."
- Wallet flow. Use a [name registered on this fork](./registration.md). Record its expiry. Press "Connect to renew" and connect [the test wallet](../SKILL.md#test-wallet). Choose "Continue to payment", select USDC and press "Renew name". Approve two transactions separately, first the USDC approval and then the renewal, until the status shows "Renewal Complete". Check that the profile shows a later expiry.
- **Proof.** Label each drive with its sub-feature id and read the final URL and `final.aria.yml`.

## Gotchas

- `vitalik.eth` is an ENSv1 name on Sepolia. The ENSv2 page needs a name registered on the fork (`renew-wallet`). In a visitor run, report it as unreached, never as verified through the ENSv1 page.
- A name past its grace period redirects to registration; a name outside the renewal window shows the refusal card.
- The apostrophe in the heading is a typographic one (U+2019); match it with a regular expression such as `/can.t be renewed here/`.
- Expiry dates and prices come from the chain; assert structure, not values.
- If you cannot check the new expiry, report the payment and the missing read-back separately.
