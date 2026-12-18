import '@testing-library/jest-dom'
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { RevokeSessionsModal } from './RevokeSessionsModal'
import { WithdrawLeftoverFundsModal } from './WithdrawLeftoverFundsModal'

const WALLET_MESSAGE = 'Switch over to your wallet to confirm'

i18n.loadAndActivate({ locale: 'en', messages: {} })
afterEach(cleanup)

const withdraw = (state: {
  readonly isWithdrawing: boolean
  readonly isAwaitingWallet: boolean
}) =>
  render(
    <I18nProvider i18n={i18n}>
      <WithdrawLeftoverFundsModal
        onContinueRegistration={() => undefined}
        onOpenChange={() => undefined}
        onWithdraw={async () => false}
        open
        {...state}
      />
    </I18nProvider>,
  )

const reset = (state: {
  readonly isRevoking: boolean
  readonly isAwaitingWallet: boolean
}) =>
  render(
    <I18nProvider i18n={i18n}>
      <RevokeSessionsModal
        onOpenChange={() => undefined}
        onRevokeSessions={async () => false}
        open
        {...state}
      />
    </I18nProvider>,
  )

describe('WithdrawLeftoverFundsModal', () => {
  it('tells the user to switch to their wallet while it holds the withdrawal', () => {
    withdraw({ isWithdrawing: true, isAwaitingWallet: true })

    expect(screen.getByRole('button', { name: WALLET_MESSAGE })).toBeDisabled()
  })

  it('keeps "Withdrawing…" while the balance is checked or the receipt awaited', () => {
    withdraw({ isWithdrawing: true, isAwaitingWallet: false })

    expect(screen.getByRole('button', { name: 'Withdrawing…' })).toBeDisabled()
    expect(screen.queryByText(WALLET_MESSAGE)).not.toBeInTheDocument()
  })
})

describe('RevokeSessionsModal', () => {
  it('tells the user to switch to their wallet while it holds the reset', () => {
    reset({ isRevoking: true, isAwaitingWallet: true })

    expect(screen.getByRole('button', { name: WALLET_MESSAGE })).toBeDisabled()
  })

  it('keeps "Resetting access…" before the wallet is asked and after it signs', () => {
    reset({ isRevoking: true, isAwaitingWallet: false })

    expect(
      screen.getByRole('button', { name: 'Resetting access…' }),
    ).toBeDisabled()
    expect(screen.queryByText(WALLET_MESSAGE)).not.toBeInTheDocument()
  })
})
