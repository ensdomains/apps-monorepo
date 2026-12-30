import type { Meta, StoryObj } from '@storybook/tanstack-react'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { RenewingStep } from './RenewingStep'

const meta = {
  title: 'Features/Bulk renew/Renewing step',
  component: RenewingStep,
  args: { rows: [], statuses: {}, total: 12.5, isAwaitingWallet: false },
  decorators: [
    (Story) => (
      <Dialog open>
        <DialogContent>
          <Story />
        </DialogContent>
      </Dialog>
    ),
  ],
} satisfies Meta<typeof RenewingStep>

export default meta
type Story = StoryObj<typeof meta>

/** Quoting, submitting or filling: nothing waits in the wallet. */
export const Renewing: Story = {}

/** The wallet holds the renewal signature. */
export const AwaitingWallet: Story = { args: { isAwaitingWallet: true } }
