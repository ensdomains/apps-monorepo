# Registration

Run `pnpm verify check <session> registration` on live Sepolia. The [visitor checks](../../../../e2e/verification/manager/registration.spec.ts) cover duration selection, case normalization, the registered-name redirect, short labels, unsupported TLDs and subnames. `search-results` also reaches registration from the landing page.

## Agent-led registration on a private fork

Start with `--fork`. The agent writes a [wallet drive](../SKILL.md#test-wallet) for the change using the [Manager registration test](../../../../e2e/projects/manager/tests/registration.spec.ts) as a reference. Use a fresh `verifymgr<epoch ms>.eth` label for each registration.

Open `/register/<name>`, choose Connect to register, connect the first test account and continue to payment. Pay in USDC and choose Set up later. Approve only the expected transactions, individually. Capture Registration Complete and reload `/<name>` to verify ownership. The owner link must point to `/<account address>` ignoring case, even if its label shows a primary name.
