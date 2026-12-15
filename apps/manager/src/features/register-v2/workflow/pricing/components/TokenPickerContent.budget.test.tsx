import '@testing-library/jest-dom'
import { HcaBudgetUnquotedError } from '@ens-apps/smart-account'
import { GAS_COVERAGE_REFUSAL } from '@ens-apps/smart-account/test-fixtures'
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EXPLORER_URL } from '@/constants'
import { HCA_PAYMENT_TOKEN } from '@/lib/smart-account/useSmartAccountBalances'

// Drives the connected `TokenPickerContent`, so the budget-failure flag is
// derived from a real budget query rather than handed in as a prop.

const smartAccountMock = vi.hoisted(() => ({
  useSmartAccountContext: vi.fn(),
}))

vi.mock('@/lib/smart-account/SmartAccountContext', () => smartAccountMock)

vi.mock('../../../state/registrationUi.context', () => ({
  useRegistrationV2Context: () => ({
    label: 'jeff',
    uiActor: { getSnapshot: () => ({}), send: () => {} },
  }),
}))

// Opt-in: a test that sets `paymentAsset` to 'eth' and quotes ETH pays in Circle's USDC.
const uiContext = vi.hoisted(() => ({
  paymentAsset: undefined as 'eth' | undefined,
  ethQuote: null as null | Record<string, unknown>,
}))

vi.mock(
  '../../../data/queries/ethPaymentQuote.query',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../../data/queries/ethPaymentQuote.query')
      >()
    return {
      ...actual,
      getEthPaymentQuoteQueryOptions: (
        params: Parameters<typeof actual.getEthPaymentQuoteQueryOptions>[0],
      ) => {
        const quote = uiContext.ethQuote
        return quote
          ? { queryKey: ['eth-payment-quote'], queryFn: async () => quote }
          : actual.getEthPaymentQuoteQueryOptions(params)
      },
    }
  },
)

vi.mock('@xstate/react', () => ({
  useSelector: (
    _actor: unknown,
    select: (state: {
      matches: () => boolean
      context: {
        duration: number
        selectedToken: string
        paymentAsset: 'eth' | undefined
      }
    }) => unknown,
  ) =>
    _actor
      ? select({
          matches: () => false,
          context: {
            duration: 31_536_000,
            selectedToken: 'USDC',
            paymentAsset: uiContext.paymentAsset,
          },
        })
      : undefined,
}))

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
  useSearch: () => ({ referrer: '0x1234' }),
}))

// Opt-in: a test that sets `queryFn` drives the budget quote itself, quoted fresh on every fetch.
const budgetQuery = vi.hoisted(() => ({
  queryFn: null as null | ((budget: 'regular' | 'circle') => Promise<unknown>),
}))

vi.mock('../../../data/queries/hcaBudget.query', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../data/queries/hcaBudget.query')
    >()
  const withOverride = <T extends object>(
    options: T,
    budget: 'regular' | 'circle',
  ) => {
    const queryFn = budgetQuery.queryFn
    return queryFn
      ? {
          ...options,
          queryFn: () => queryFn(budget),
          staleTime: 0,
          retry: false,
        }
      : options
  }
  return {
    ...actual,
    getHcaBudgetQueryOptions: (
      params: Parameters<typeof actual.getHcaBudgetQueryOptions>[0],
    ) => withOverride(actual.getHcaBudgetQueryOptions(params), 'regular'),
    getCirclePaymentBudgetQueryOptions: (
      params: Parameters<typeof actual.getCirclePaymentBudgetQueryOptions>[0],
    ) =>
      withOverride(actual.getCirclePaymentBudgetQueryOptions(params), 'circle'),
  }
})

vi.mock('../../../data/queries/pricing.query', () => ({
  getRegisterPriceQueryOptions: () => ({
    queryKey: ['register-price'],
    queryFn: async () => ({ basePrice: 330_000_000n, premium: 0n }),
  }),
}))

vi.mock('@/features/profile/service/profileReverseName', () => ({
  profileReverseNameQuery: () => ({
    queryKey: ['reverse-name'],
    queryFn: async () => null,
    enabled: false,
  }),
}))

vi.mock('@/features/shared/service/ownedNamesCount', () => ({
  ownedNamesCountQueryOptions: () => ({
    queryKey: ['owned-names-count'],
    queryFn: async () => 0,
    enabled: false,
  }),
}))

import { TokenPickerContent } from './TokenPickerContent'

i18n.loadAndActivate({ locale: 'en', messages: {} })

const QUOTE_FAILED_MESSAGE =
  "We couldn't calculate the total. Please try again."

/** 1,000 USDC — comfortably above the 330 price. */
const usdc = {
  address: HCA_PAYMENT_TOKEN,
  symbol: 'USDC',
  decimals: 6,
  balance: '1000000000',
}

const mockAccount = (
  overrides: Partial<{
    signer: { type: string } | null
    accountAddress: string | null
    getSessionEnablePayload: () => Promise<unknown>
    enableSession: () => Promise<unknown>
  }> = {},
) =>
  smartAccountMock.useSmartAccountContext.mockReturnValue({
    accountAddress: '0x000000000000000000000000000000000000dEaD',
    ownerAddress: null,
    signer: { type: 'rhinestone', account: { config: {} } },
    stablecoinBalances: [usdc],
    isLoadingBalances: false,
    isConnected: true,
    // The first thing the budget quote awaits, so rejecting it fails the
    // query through its real `queryFn`.
    getSessionEnablePayload: vi
      .fn()
      .mockRejectedValue(new Error('orchestrator unavailable')),
    ...overrides,
  })

const receiptRow = (label: string) => {
  const row = screen.getByText(label).closest('div')
  if (!row) throw new Error(`No receipt row for ${label}`)
  return row
}

const renderConnectedPicker = () => {
  const queryClient = new QueryClient({
    // The budget query retries once; don't wait out the backoff.
    defaultOptions: { queries: { retryDelay: 0 } },
  })
  render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider i18n={i18n}>
        <TokenPickerContent />
      </I18nProvider>
    </QueryClientProvider>,
  )
  return queryClient
}

/** A real quote: $330 name, $10 of fees, an empty HCA. */
const QUOTE = {
  total: 340_000_000n,
  commitCost: 5_000_000n,
  registerCost: 5_000_000n,
  registrationPrice: 330_000_000n,
  expectedMaximum: 375_000_000n,
  source: 'quote',
  hcaBalance: 0n,
}

const gasRefusal = () =>
  new HcaBudgetUnquotedError({
    ...QUOTE,
    source: 'fallback',
    fallbackReasons: [`commit: quote threw — ${GAS_COVERAGE_REFUSAL}`],
  })

describe('TokenPickerContent budget quote', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    budgetQuery.queryFn = null
    uiContext.paymentAsset = undefined
    uiContext.ethQuote = null
  })

  it.each([
    {
      // Checking the regular quote here stopped Pay with no warning: Circle's had already succeeded.
      failing: 'the regular quote, which an ETH payment does not use',
      fails: (budget: string, _isPaying: boolean) => budget === 'regular',
      expected: 'Signature cancelled. You can try again.',
    },
    {
      failing: "the ETH payment's own quote, refused at Pay",
      fails: (budget: string, isPaying: boolean) =>
        budget === 'circle' && isPaying,
      expected:
        "Network fees are elevated right now, if you'd still like to register this name, please use the Explorer",
    },
  ])(
    'with ETH selected, Pay re-checks the quote ETH pays with when $failing fails',
    async ({ fails, expected }) => {
      uiContext.paymentAsset = 'eth'
      // Quoted and affordable, so Pay is enabled for ETH.
      uiContext.ethQuote = {
        usdcToBuy: 340_000_000n,
        swap: { maximumEth: 10n ** 17n },
        walletBalance: 10n ** 18n,
        gasReserve: 10n ** 15n,
        ethUsd: 3_400_000_000n,
      }
      // Declining the session shows how far Pay got: past the quote re-check, to signing.
      mockAccount({
        enableSession: vi.fn().mockResolvedValue({ status: 'declined' }),
      })
      let isPaying = false
      budgetQuery.queryFn = (budget) =>
        fails(budget, isPaying)
          ? Promise.reject(gasRefusal())
          : Promise.resolve(QUOTE)
      renderConnectedPicker()

      const pay = await screen.findByRole('button', {
        name: /swap and register/i,
      })
      isPaying = true
      fireEvent.click(pay)

      expect(await screen.findByRole('alert')).toHaveTextContent(expected)
    },
  )

  it('a refused Pay click shows the Explorer warning, which goes once the quote recovers', async () => {
    mockAccount()
    // Keyed on a flag, not call order: the Circle-USDC budget quotes through the same factory.
    let isGasSpiking = false
    budgetQuery.queryFn = () =>
      isGasSpiking ? Promise.reject(gasRefusal()) : Promise.resolve(QUOTE)
    const queryClient = renderConnectedPicker()

    const pay = await screen.findByRole('button', { name: /sign approval/i })
    isGasSpiking = true
    fireEvent.click(pay)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Network fees are elevated right now, if you'd still like to register this name, please use the Explorer",
    )

    isGasSpiking = false
    await queryClient.refetchQueries()
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('blocks checkout on the HCA route when the budget query errors', async () => {
    mockAccount()
    renderConnectedPicker()

    // The wallet covers the price, so only the failed quote can block here.
    expect(await screen.findByText(QUOTE_FAILED_MESSAGE)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
    expect(
      screen.queryByRole('button', { name: /approv|register/i }),
    ).not.toBeInTheDocument()
    expect(screen.queryByText('$330.00')).not.toBeInTheDocument()
  })

  it('on a refused first quote shows no total, fee or You pay, an Explorer link, and still blocks checkout', async () => {
    mockAccount({
      // Any failure in the quote pipeline reaches the sheet through the same cause chain.
      getSessionEnablePayload: vi.fn().mockRejectedValue(gasRefusal()),
    })
    renderConnectedPicker()

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Network fees are elevated right now, if you'd still like to register this name, please use the Explorer",
    )
    expect(screen.getByRole('link', { name: 'Explorer' })).toHaveAttribute(
      'href',
      `${EXPLORER_URL}/register?name=jeff.eth`,
    )
    // No quote ever succeeded, so there is no total; criterion 3: never the name price, nor the fallback's flat fees.
    expect(receiptRow('Registration total')).not.toHaveTextContent('$')
    expect(screen.queryByText('$330.00')).toBeNull()
    expect(receiptRow('Estimated network fee')).toHaveTextContent('—')
    expect(receiptRow('You pay')).toHaveTextContent('—')
    expect(screen.queryByText(/\$340\.00|\$10\.00/)).toBeNull()
    expect(screen.queryByText(QUOTE_FAILED_MESSAGE)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
    expect(
      screen.queryByRole('button', { name: /approv|register/i }),
    ).not.toBeInTheDocument()
  })

  it('does not gate the EOA route, which never quotes a budget', async () => {
    mockAccount({ signer: { type: 'eoa' }, accountAddress: null })
    renderConnectedPicker()

    // Enabled once the price lands; the budget query never runs on this route.
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Approve and register' }),
      ).toBeEnabled(),
    )
    expect(screen.queryByText(QUOTE_FAILED_MESSAGE)).not.toBeInTheDocument()
  })
})
