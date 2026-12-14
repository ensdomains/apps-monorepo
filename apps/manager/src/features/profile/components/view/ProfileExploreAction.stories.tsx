import type { Meta, StoryObj } from '@storybook/tanstack-react'
import { expect, screen, userEvent, within } from 'storybook/test'
import { type MaterialSymbol, MSymbol } from '@/components/ui/material-symbol'
import { cn } from '@/lib/utils'
import {
  actionLabelClassName,
  barEditActionClassName,
  barEditActionSymbolClassName,
  favoriteActionClassName,
  iconActionClassName,
  iconActionIconInnerClassName,
  iconActionInnerClassName,
  iconActionSymbolClassName,
  ownerBarContentClassName,
  ownerBarEditActionsClassName,
  primaryActionClassName,
  profileBarActionsClassName,
  renewActionClassName,
} from './ProfileAction.styles'
import { ProfileExploreAction } from './ProfileExploreAction'

const meta = {
  title: 'Features/Profile/Explore action',
  component: ProfileExploreAction,
  args: { name: 'nick.eth' },
} satisfies Meta<typeof ProfileExploreAction>

export default meta
type Story = StoryObj<typeof meta>

const padded: Story['decorators'] = [
  (Story) => (
    <div className="p-16 pt-20">
      <Story />
    </div>
  ),
]

export const Name: Story = { decorators: padded }

/** A visitor learns what Explorer has for any name: its details and history. */
export const ViewerHover: Story = {
  decorators: padded,
  play: async ({ canvasElement }) => {
    await userEvent.hover(
      within(canvasElement).getByRole('link', { name: 'Explore' }),
    )
    await expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'View details and history in ENS Explorer',
    )
  },
}

/** The owner is sent there to manage what Manager doesn't. */
export const OwnerHover: Story = {
  args: { isOwner: true },
  decorators: padded,
  play: async ({ canvasElement }) => {
    await userEvent.hover(
      within(canvasElement).getByRole('link', { name: 'Explore' }),
    )
    await expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Manage advanced settings in ENS Explorer',
    )
  },
}

const IconAction = ({
  className,
  symbol,
}: {
  readonly className?: string
  readonly symbol: MaterialSymbol
}) => (
  <span className={cn(iconActionClassName, className)}>
    <span className={iconActionIconInnerClassName}>
      <MSymbol className={iconActionSymbolClassName} symbol={symbol} />
    </span>
  </span>
)

// The owner's floating bar at its fullest, same classes and width cap as the real one
export const InOwnerBar: Story = {
  decorators: [
    (Story) => (
      <div className="mx-auto w-full max-w-97.5 overflow-hidden bg-white xl:max-w-226.25">
        <div className={ownerBarContentClassName}>
          <div className={profileBarActionsClassName}>
            <IconAction className={favoriteActionClassName} symbol="favorite" />
            <IconAction symbol="ios_share" />
            <Story />
            <span className={renewActionClassName}>
              <span className={iconActionInnerClassName}>
                <span className={actionLabelClassName}>Renew</span>
              </span>
            </span>
          </div>
          <div className={ownerBarEditActionsClassName}>
            <span
              className={cn(
                barEditActionClassName,
                primaryActionClassName,
                'inline-flex items-center',
              )}
            >
              <MSymbol className={barEditActionSymbolClassName} symbol="edit" />
              <span className={cn(actionLabelClassName, 'xl:hidden')}>
                Edit
              </span>
              <span className={cn(actionLabelClassName, 'hidden xl:inline')}>
                Edit Profile
              </span>
            </span>
          </div>
        </div>
      </div>
    ),
  ],
  parameters: {
    layout: 'fullscreen',
    viewport: { defaultViewport: 'mobile1' },
  },
}

/** The same bar on desktop (Figma 6720:97604): the actions on the left, Edit Profile with its icon on the right. */
export const InOwnerBarDesktop: Story = {
  ...InOwnerBar,
  parameters: {
    layout: 'fullscreen',
    viewport: { defaultViewport: 'desktop' },
  },
}
