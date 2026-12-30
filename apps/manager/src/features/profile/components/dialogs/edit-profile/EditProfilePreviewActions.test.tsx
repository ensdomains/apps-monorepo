import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { render } from '@/utils/test-utils'
import {
  EditProfilePreviewActions,
  getPublishActionState,
  type PublishActionState,
} from './EditProfilePreviewActions'

const WALLET_MESSAGE = 'Switch over to your wallet to confirm'

const renderActions = (
  publishState: PublishActionState,
  isPublishDisabled = false,
) =>
  render(
    <EditProfilePreviewActions
      isPublishDisabled={isPublishDisabled}
      onDiscard={vi.fn()}
      onEdit={vi.fn()}
      onPublish={vi.fn()}
      publishState={publishState}
    />,
  )

describe('getPublishActionState', () => {
  it.each([
    { isPublishing: false, isAwaitingWalletSignature: false, state: 'idle' },
    { isPublishing: false, isAwaitingWalletSignature: true, state: 'idle' },
    {
      isPublishing: true,
      isAwaitingWalletSignature: false,
      state: 'publishing',
    },
    {
      isPublishing: true,
      isAwaitingWalletSignature: true,
      state: 'awaitingWallet',
    },
  ] as const)(
    'publishing $isPublishing, wallet wait $isAwaitingWalletSignature → $state',
    ({ state, ...input }) => {
      expect(getPublishActionState(input)).toBe(state)
    },
  )
})

describe('EditProfilePreviewActions', () => {
  it('tells the user to switch to their wallet while a signature is pending', () => {
    renderActions('awaitingWallet')

    const publish = screen.getByRole('button', { name: WALLET_MESSAGE })
    expect(publish).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled()
  })

  it('keeps the publishing copy when no signature is pending', () => {
    renderActions('publishing')

    expect(screen.getByRole('button', { name: 'Publishing…' })).toBeDisabled()
    expect(screen.queryByText(WALLET_MESSAGE)).not.toBeInTheDocument()
  })

  it.each([{ isPublishDisabled: false }, { isPublishDisabled: true }])(
    'keeps the idle Publish label without the wallet message (disabled $isPublishDisabled)',
    ({ isPublishDisabled }) => {
      renderActions('idle', isPublishDisabled)

      const publish = screen.getByRole('button', { name: /Publish/ })
      expect(publish).toHaveTextContent('PublishPublish changes')
      expect(publish).toHaveProperty('disabled', isPublishDisabled)
      expect(screen.getByRole('button', { name: 'Discard' })).toBeEnabled()
      expect(screen.queryByText(WALLET_MESSAGE)).not.toBeInTheDocument()
    },
  )
})
