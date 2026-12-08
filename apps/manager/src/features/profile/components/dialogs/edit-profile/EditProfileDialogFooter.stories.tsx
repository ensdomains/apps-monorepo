import type { Meta, StoryObj } from '@storybook/tanstack-react'
import { expect, fn, screen, userEvent, within } from 'storybook/test'
import { EditProfileDialogFooter } from './EditProfileDialogFooter'

const meta = {
  title: 'Features/Profile/Edit profile footer',
  component: EditProfileDialogFooter,
  args: {
    canPreview: true,
    errorTabLabels: [],
    hasChanges: true,
    onCancel: fn(),
    onPreview: fn(),
    onShowErrors: fn(),
  },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-226.25 pt-20">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof EditProfileDialogFooter>

export default meta
type Story = StoryObj<typeof meta>

/** Changes made and valid: Preview is the primary button, Cancel the tertiary one. */
export const ReadyToPreview: Story = {}

/** A required field is missing: Preview is disabled and says why. */
export const WithErrors: Story = {
  args: { canPreview: false, errorTabLabels: ['General'] },
  play: async ({ canvasElement }) => {
    await userEvent.hover(
      within(canvasElement).getByRole('button', { name: /Preview/ }),
    )
    await expect(await screen.findByRole('tooltip')).toHaveTextContent(
      /Resolve errors before\s*previewing changes/,
    )
  },
}

export const NoChangesYet: Story = {
  args: { canPreview: false, hasChanges: false },
}
