import { HcaBudgetUnquotedError } from '@ens-apps/smart-account'
import { GAS_COVERAGE_REFUSAL } from '@ens-apps/smart-account/test-fixtures'
import { describe, expect, it } from 'vitest'
import { getBudgetQuoteFailureKind } from './budgetQuoteRecovery'
import { BudgetQuoteUnavailableError } from './checkoutErrors'

const refusal = new HcaBudgetUnquotedError({
  total: 11_400_000n,
  commitCost: 5_000_000n,
  registerCost: 5_000_000n,
  registrationPrice: 1_400_000n,
  expectedMaximum: 46_400_000n,
  source: 'fallback',
  fallbackReasons: [`commit: quote threw — ${GAS_COVERAGE_REFUSAL}`],
})
const refusedPayClick = new BudgetQuoteUnavailableError({ cause: refusal })

const run = (
  overrides: Partial<Parameters<typeof getBudgetQuoteFailureKind>[0]>,
) =>
  getBudgetQuoteFailureKind({
    hasBudgetQuoteFailed: false,
    budgetError: null,
    mutationError: null,
    isBudgetQuerySuccess: true,
    ...overrides,
  })

describe('getBudgetQuoteFailureKind', () => {
  it.each([
    ['nothing has failed', {}, null],
    [
      'the quote was refused for gas',
      {
        hasBudgetQuoteFailed: true,
        budgetError: refusal,
        isBudgetQuerySuccess: false,
      },
      'gas-coverage',
    ],
    [
      'the quote failed for another reason',
      {
        hasBudgetQuoteFailed: true,
        budgetError: new Error('orchestrator down'),
        isBudgetQuerySuccess: false,
      },
      'generic',
    ],
    [
      'a Pay click was refused before the quote settled',
      { mutationError: refusedPayClick, isBudgetQuerySuccess: false },
      'gas-coverage',
    ],
    [
      'a Pay click was refused but the quote has since recovered',
      { mutationError: refusedPayClick, isBudgetQuerySuccess: true },
      null,
    ],
    [
      'a Pay click failed for a reason other than the quote',
      { mutationError: new Error('availability'), isBudgetQuerySuccess: false },
      null,
    ],
  ] as const)('when %s', (_name, overrides, expected) => {
    expect(run(overrides)).toBe(expected)
  })
})
