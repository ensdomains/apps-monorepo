# Renewal

Run `pnpm verify check <session> renewal` on live Sepolia. The [visitor checks](../../../../e2e/verification/manager/renewal.spec.ts) cover ENSv1 duration choices and connection controls, an unregistered name redirected to registration and a refusal with a link back to the profile. They assume `vitalik.eth` is still renewable through ENSv1.

## Agent-led renewal on a private fork

For ENSv2 use a [name registered on the fork](registration.md). The agent records its expiry and uses a [wallet drive](../SKILL.md#test-wallet) starting from the profile, dashboard, grace banner or `/renew/<name>`, according to the change.

Connect the test wallet if prompted, continue to payment, select USDC and choose Renew name. Check and approve the USDC allowance and renewal separately. Capture Renewal Complete and verify a later expiry on the profile. Report any missing read-back separately. Names past grace go to registration.
