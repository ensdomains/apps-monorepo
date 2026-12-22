// Keep import-free: the e2e spec imports it, and the e2e config cannot resolve the manager's `@/` aliases.
// Covers an RPC that answers from a block before the save's receipt; bigname's lag is covered by the held keys.
export const PENDING_RECORDS_HOLD_MS = 60_000
