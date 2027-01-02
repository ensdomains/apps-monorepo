# Landing and name search

`pnpm verify check <session> search` checks hydration and input with external requests blocked. Run `pnpm verify check <session> search-results` on live Sepolia for [landing results and header search](../../../../e2e/verification/manager/search-results.spec.ts).

The check generates an available label and uses `vitalik.eth` as a registered name. Clearing header search closes the mobile panel and keeps the desktop input visible. For other entry points, the agent can use `drive` and wait for hydration before typing.
