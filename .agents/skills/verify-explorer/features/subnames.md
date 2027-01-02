# Subnames

Run `pnpm verify check <session> subnames` in dev or preview. The [subname checks](../../../../e2e/verification/explorer/subnames.spec.ts) follow the sidebar or counter, filter the list, open `testing.gregskril.eth` and check its parent link. They use `alice.eth` for the empty state.

The list comes from bigname and can lag a new subname. If the example changes, confirm the indexed data before updating it. Creating, deleting and changing expiry require a private fork and an authorised wallet.
