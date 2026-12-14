import type { Meta, StoryObj } from '@storybook/tanstack-react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, screen, userEvent, within } from 'storybook/test'
import { http } from 'viem'
import { createConfig, WagmiProvider } from 'wagmi'
import { chain } from '@/config'
import { favoritesQueryOptions } from '@/features/dashboard/service/queries/getFavorites'
import { ProfileFavoriteAction } from './ProfileFavoriteAction'

const NAME = 'nick.eth'

// No wallet is connected in Storybook, as for a visitor who hasn't connected one
const PREVIEW_WAGMI_CONFIG = createConfig({
  chains: [chain],
  transports: { [chain.id]: http() },
})

const withFavorites = (names: readonly string[]) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  queryClient.setQueryData(
    favoritesQueryOptions.queryKey,
    names.map((name) => ({ name, created_at: '2026-11-01T00:00:00Z' })),
  )
  return queryClient
}

const meta = {
  title: 'Features/Profile/Favorite action',
  component: ProfileFavoriteAction,
  args: { name: NAME },
  decorators: [
    (Story, { parameters }) => (
      <WagmiProvider config={PREVIEW_WAGMI_CONFIG}>
        <QueryClientProvider
          client={withFavorites(
            (parameters.favorites as readonly string[] | undefined) ?? [],
          )}
        >
          <div className="p-16 pt-20">
            <Story />
          </div>
        </QueryClientProvider>
      </WagmiProvider>
    ),
  ],
} satisfies Meta<typeof ProfileFavoriteAction>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

/** Not connected: the tooltip still offers to favorite; clicking asks to connect a wallet. */
export const HoverNotConnected: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.hover(
      within(canvasElement).getByRole('button', { name: 'Add favorite' }),
    )
    await expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Add to favorites',
    )
  },
}

/** A name already in your favorites: filled heart on pink. */
export const Favorited: Story = {
  parameters: { favorites: [NAME] },
}
