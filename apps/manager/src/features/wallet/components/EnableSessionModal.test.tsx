import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { render } from '@/utils/test-utils'
import { EnableSessionModal } from './EnableSessionModal'

const WALLET_MESSAGE = 'Switch over to your wallet to confirm'

const renderModal = (
  props: { readonly isEnabling?: boolean; readonly hasError?: boolean } = {},
) =>
  render(
    <EnableSessionModal
      onDismiss={vi.fn()}
      onEnableSession={vi.fn(async () => undefined)}
      open
      {...props}
    />,
  )

describe('EnableSessionModal', () => {
  it('tells the user to switch to their wallet while the session signature is pending', () => {
    renderModal({ isEnabling: true })

    expect(screen.getByRole('button', { name: WALLET_MESSAGE })).toBeDisabled()
  })

  it.each([
    { props: {}, label: 'Enable Sessions' },
    { props: { hasError: true }, label: 'Try Again' },
  ])(
    'offers "$label" without the wallet message when nothing is pending',
    ({ props, label }) => {
      renderModal(props)

      expect(screen.getByRole('button', { name: label })).toBeEnabled()
      expect(screen.queryByText(WALLET_MESSAGE)).not.toBeInTheDocument()
    },
  )
})
