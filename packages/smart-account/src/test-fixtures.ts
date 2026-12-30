/**
 * Rhinestone's planner refusal when execution gas cannot be covered, verbatim from the
 * mainnet report on WEB-2061 (pasted from the refusal on 2026-10-29). Tests only.
 */
export const GAS_COVERAGE_REFUSAL =
  'No available destination-chain balance can cover execution gas. An unsponsored intent must leave a spendable destination-chain token balance for the gas refund.'
