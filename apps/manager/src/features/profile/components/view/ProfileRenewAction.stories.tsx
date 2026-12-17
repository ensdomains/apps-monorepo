import type { Meta, StoryObj } from '@storybook/tanstack-react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, screen, userEvent, within } from 'storybook/test'
import { profileExpiryQuery } from '@/features/profile/service/profileExpiry'
import { renewActionClassName } from './ProfileAction.styles'
import { ProfileRenewAction } from './ProfileRenewAction'

const NAME = 'nick.eth'
const IN_A_YEAR = BigInt(Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60)

// Seeds the expiry read so Renew renders without RPC
const withExpiry = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  queryClient.setQueryData(profileExpiryQuery(NAME, 'v2').queryKey, {
    expiry: IN_A_YEAR,
    isNonExpiring: false,
    protocol: 'v2',
  })
  return queryClient
}

const meta = {
  title: 'Features/Profile/Renew action',
  component: ProfileRenewAction,
  args: {
    className: renewActionClassName,
    isOwner: true,
    name: NAME,
    protocol: 'v2',
  },
  decorators: [
    (Story) => (
      <QueryClientProvider client={withExpiry()}>
        <div className="p-16 pt-20">
          <Story />
        </div>
      </QueryClientProvider>
    ),
  ],
} satisfies Meta<typeof ProfileRenewAction>

export default meta
type Story = StoryObj<typeof meta>

/** The owner goes straight to the renewal page. */
export const Owner: Story = {}

/** RENEW hugs its label like EXPLORE (Figma: 72px), and the tooltip says what it does. */
export const OwnerHover: Story = {
  play: async ({ canvasElement }) => {
    const renew = within(canvasElement).getByRole('link', { name: 'Renew' })
    await expect(renew.getBoundingClientRect().width).toBeLessThan(90)
    await userEvent.hover(renew)
    await expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Extend this name’s registration',
    )
  },
}

/** Someone else's name: Renew first warns that they are paying for a name they don't own. */
export const Visitor: Story = {
  args: { isOwner: false },
  play: async ({ canvasElement }) => {
    const renew = within(canvasElement).getByRole('button', { name: 'Renew' })
    await expect(renew.getBoundingClientRect().width).toBeLessThan(90)
  },
}
