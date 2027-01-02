# Manager profiles

Run `pnpm verify check <session> profile` on a live Sepolia development session. Add `--viewport mobile` or `--viewport desktop` to run one size. The [Playwright checks](../../../../e2e/verification/manager/profile.spec.ts) cover:

- `/debug.example`: profile sections, horizontal overflow and the `/p/` redirect. The layout check needs access to the icon font.
- `/vitalik.eth`: owner link, dates, addresses and visitor actions. The name must remain registered and renewable.
- An address profile: the Names heading and search input.

## Exploratory checks

Use `drive` to follow a search result or inspect `/debug-long.example`, `/debug-empty.example` and `/debug-malformed.example`. Fixtures are development-only and cannot receive payments. The loading screen already shows the name; wait for Share profile, then the owner and dates. Wait for hydration before typing in Search names.

For owner actions, use a private fork and the [test wallet](../SKILL.md#test-wallet) that registered the name. Check the edit bar, approve only the expected edit and reload to verify the result. Switch to a second account and confirm it lacks owner actions.
