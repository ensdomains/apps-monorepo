import type { Meta, StoryObj } from '@storybook/tanstack-react'
import { fn } from 'storybook/test'
import type { LeftoverFundsStatus } from '@/features/wallet/data/queries/leftoverFunds.query'
import { RevokeSessionsModal } from './RevokeSessionsModal'
import { WithdrawLeftoverFundsModal } from './WithdrawLeftoverFundsModal'

const leftover = {
  isDeployed: true,
  funds: [
    {
      token: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
      symbol: 'USDC',
      decimals: 6,
      amount: 2_713_400n,
    },
  ],
  heldForRegistration: null,
} satisfies LeftoverFundsStatus

const WalletRequestModals = ({
  modal,
  isAwaitingWallet,
}: {
  readonly modal: 'withdraw' | 'reset'
  readonly isAwaitingWallet: boolean
}) =>
  modal === 'withdraw' ? (
    <WithdrawLeftoverFundsModal
      isAwaitingWallet={isAwaitingWallet}
      isWithdrawing
      leftover={leftover}
      onContinueRegistration={fn()}
      onOpenChange={fn()}
      onWithdraw={async () => false}
      open
    />
  ) : (
    <RevokeSessionsModal
      isAwaitingWallet={isAwaitingWallet}
      isRevoking
      onOpenChange={fn()}
      onRevokeSessions={async () => false}
      open
    />
  )

const meta = {
  title: 'Features/Wallet/Wallet request modals',
  component: WalletRequestModals,
  args: { modal: 'withdraw', isAwaitingWallet: true },
} satisfies Meta<typeof WalletRequestModals>

export default meta
type Story = StoryObj<typeof meta>

/** The wallet holds the withdrawal transaction. */
export const WithdrawAwaitingWallet: Story = {}

/** Balance checks or the receipt: no wallet request is open. */
export const Withdrawing: Story = { args: { isAwaitingWallet: false } }

/** The wallet holds the reset-access transaction. */
export const ResetAwaitingWallet: Story = { args: { modal: 'reset' } }

/** Before the wallet is asked, or after it signed. */
export const Resetting: Story = {
  args: { modal: 'reset', isAwaitingWallet: false },
}
