import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { WalletConnectionProvider } from '@/features/wallet/WalletConnectionProvider'
import { render } from '@/utils/test-utils'
import { ProfileFavoriteAction } from './ProfileFavoriteAction'

describe('ProfileFavoriteAction', () => {
  it('asks a visitor with no wallet to connect one', async () => {
    render(
      <WalletConnectionProvider>
        <ProfileFavoriteAction name="nick.eth" />
      </WalletConnectionProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Add favorite' }))

    expect(
      await screen.findByRole('dialog', { name: /connect a wallet/i }),
    ).toBeInTheDocument()
  })
})
