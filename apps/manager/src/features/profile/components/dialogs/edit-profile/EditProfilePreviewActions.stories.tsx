import type { Meta, StoryObj } from '@storybook/tanstack-react'
import { fn } from 'storybook/test'
import { EditProfileFloatingBar } from './EditProfileFloatingBar'
import { EditProfilePreviewActions } from './EditProfilePreviewActions'

const meta = {
  title: 'Features/Profile/Edit profile preview actions',
  component: EditProfilePreviewActions,
  args: {
    isPublishDisabled: false,
    onDiscard: fn(),
    onEdit: fn(),
    onPublish: fn(),
    publishState: 'idle',
  },
  decorators: [
    (Story) => (
      <EditProfileFloatingBar
        isOpen={false}
        onEscape={() => undefined}
        rightActions={<Story />}
      >
        {null}
      </EditProfileFloatingBar>
    ),
  ],
} satisfies Meta<typeof EditProfilePreviewActions>

export default meta
type Story = StoryObj<typeof meta>

export const ReadyToPublish: Story = {}

/** Publish was pressed and the wallet has not been asked to sign yet. */
export const Publishing: Story = {
  args: { publishState: 'publishing' },
}

/** The wallet is waiting for the user to sign. */
export const AwaitingWalletSignature: Story = {
  args: { publishState: 'awaitingWallet' },
}

export const AwaitingWalletSignatureMobile: Story = {
  args: { publishState: 'awaitingWallet' },
  parameters: { viewport: { defaultViewport: 'mobile1' } },
}
