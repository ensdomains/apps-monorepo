import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { render } from '@/utils/test-utils'
import { PricingStep } from './PricingStep'

const state = vi.hoisted(() => ({ label: 'example' }))

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: () => ({ data: undefined }),
}))

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))

vi.mock('@xstate/react', () => ({ useSelector: () => false }))

vi.mock('@/components/GlobalBackButton', () => ({
  useGlobalBackButton: () => undefined,
}))

vi.mock('../../state/registrationUi.context', () => ({
  useRegistrationV2Context: () => ({ label: state.label, uiActor: {} }),
}))

vi.mock('./components/PriceCooldownBanner', () => ({
  PriceCooldownBannerSection: () => <div data-testid="cooldown-banner" />,
}))

vi.mock('./components/PricingDomainHeader', () => ({
  PricingDomainHeader: () => <h1>name header</h1>,
}))

vi.mock('./components/DurationSelector', () => ({
  DurationSelector: () => null,
}))
vi.mock('./components/PaymentCard', () => ({ PaymentCard: () => null }))
vi.mock('./components/PricingSummaryCard', () => ({
  PricingSummaryCard: () => null,
}))
vi.mock('./components/ResumeConnectWalletBanner', () => ({
  ResumeConnectWalletBanner: () => null,
}))
vi.mock('./components/TokenPickerDialog', () => ({
  TokenPickerDialog: () => null,
}))

const renderStep = (label: string) => {
  state.label = label
  render(<PricingStep />)
}

const follows = (later: Element, earlier: Element) =>
  Boolean(
    earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING,
  )

describe('PricingStep', () => {
  it('warns on an address-like name right under its header, after the cooldown banner', () => {
    renderStep('0xd8da6bf26964af9d7eed9e03e53415d37aa96046')

    const notice = screen.getByRole('status')
    const header = screen.getByRole('heading', { name: 'name header' })

    expect(notice).toHaveTextContent('This name looks like a wallet address')
    expect(follows(header, screen.getByTestId('cooldown-banner'))).toBe(true)
    expect(follows(notice, header)).toBe(true)
  })

  it('shows no warning for an ordinary name', () => {
    renderStep('summerroadtripwithallmyfriends1999')

    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'name header' })).toBeVisible()
  })
})
