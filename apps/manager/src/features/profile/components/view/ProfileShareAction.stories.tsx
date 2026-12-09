import type { Meta, StoryObj } from '@storybook/tanstack-react'
import { expect, screen, userEvent, within } from 'storybook/test'
import { ProfileShareAction } from './ProfileShareAction'

const meta = {
  title: 'Features/Profile/Share action',
  component: ProfileShareAction,
  args: { name: 'nick.eth', url: 'https://app.ens.domains/p/nick.eth' },
  decorators: [
    (Story) => (
      <div className="p-16 pt-20">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ProfileShareAction>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Hover: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.hover(
      within(canvasElement).getByRole('button', { name: 'Share profile' }),
    )
    await expect(await screen.findByRole('tooltip')).toHaveTextContent('Share')
  },
}
