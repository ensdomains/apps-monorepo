import type { Meta, StoryObj } from '@storybook/tanstack-react'
import type { ReactNode } from 'react'
import { MSymbol } from '@/components/ui/material-symbol'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import {
  actionLabelClassName,
  actionTooltipClassName,
  favoriteActionClassName,
  favoritedActionClassName,
  iconActionClassName,
  iconActionIconInnerClassName,
  iconActionInnerClassName,
  iconActionSymbolClassName,
  primaryActionClassName,
  renewActionClassName,
  tertiaryActionClassName,
} from './ProfileAction.styles'

// Every state of the profile actions as Figma lays them out (6720:97604): real classes, hover applied, tooltips open

// What a button looks like under the pointer: its hover classes, applied
const hovered = (className: string) =>
  cn(
    className
      .split(/\s+/)
      .map((c) => (c.startsWith('hover:') ? c.slice('hover:'.length) : c))
      .join(' '),
  )

const Tip = ({
  children,
  text,
}: {
  readonly children: ReactNode
  readonly text: ReactNode
}) => (
  <Tooltip open>
    {/* a plain element the tooltip can anchor to; the buttons here don't forward refs */}
    <TooltipTrigger asChild>
      <span className="inline-flex">{children}</span>
    </TooltipTrigger>
    <TooltipContent className={actionTooltipClassName}>{text}</TooltipContent>
  </Tooltip>
)

const Icon = ({
  className,
  filled = false,
  symbol,
}: {
  readonly className: string
  readonly filled?: boolean
  readonly symbol: 'favorite' | 'ios_share'
}) => (
  <span className={className}>
    <span className={iconActionIconInnerClassName}>
      <MSymbol
        className={cn(
          iconActionSymbolClassName,
          filled ? 'ms-fill' : undefined,
        )}
        symbol={symbol}
      />
    </span>
  </span>
)

const Label = ({
  className,
  children,
}: {
  readonly className: string
  readonly children: ReactNode
}) => (
  <span className={className}>
    <span className={iconActionInnerClassName}>
      <span className={actionLabelClassName}>{children}</span>
    </span>
  </span>
)

const Row = ({
  label,
  children,
}: {
  readonly label: string
  readonly children: ReactNode
}) => (
  <div className="contents">
    <div className="self-center font-mono text-ens-quartz-900 text-sm uppercase tracking-widest">
      {label}
    </div>
    {children}
  </div>
)

const Board = ({
  columns,
  children,
}: {
  readonly columns: number
  readonly children: ReactNode
}) => (
  <div
    className="grid items-center justify-items-center gap-x-16 gap-y-14 p-16 pt-20"
    style={{ gridTemplateColumns: `8rem repeat(${columns}, auto)` }}
  >
    {children}
  </div>
)

const meta = {
  title: 'Features/Profile/Action states',
  parameters: { layout: 'fullscreen' },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const favorite = cn(iconActionClassName, favoriteActionClassName)
const favorited = cn(iconActionClassName, favoritedActionClassName)

/** Favorite and share: default, hover with its tooltip, and a favorited name. */
export const FavoriteAndShare: Story = {
  render: () => (
    <Board columns={2}>
      <Row label="Clicked">
        <Icon className={favorited} filled symbol="favorite" />
        <span />
      </Row>
      <Row label="Hover">
        <Tip text="Add to favorites">
          <Icon className={hovered(favorite)} symbol="favorite" />
        </Tip>
        <Tip text="Share">
          <Icon className={hovered(iconActionClassName)} symbol="ios_share" />
        </Tip>
      </Row>
      <Row label="Default">
        <Icon className={favorite} symbol="favorite" />
        <Icon className={iconActionClassName} symbol="ios_share" />
      </Row>
    </Board>
  ),
}

/** Explore says what Explorer offers you: history for a viewer, settings for the owner. Renew is the same secondary button. */
export const ExploreAndRenew: Story = {
  render: () => (
    <Board columns={3}>
      <span />
      <span className="font-mono text-sm uppercase tracking-widest">
        Viewer
      </span>
      <span className="font-mono text-sm uppercase tracking-widest">Owner</span>
      <span className="font-mono text-sm uppercase tracking-widest">
        Secondary
      </span>
      <Row label="Hover">
        <Tip
          text={
            <>
              View details and <br />
              history in ENS Explorer
            </>
          }
        >
          <Label className={hovered(renewActionClassName)}>Explore</Label>
        </Tip>
        <Tip
          text={
            <>
              Manage advanced <br />
              settings in ENS Explorer
            </>
          }
        >
          <Label className={hovered(renewActionClassName)}>Explore</Label>
        </Tip>
        <Tip
          text={
            <>
              Extend this name’s <br />
              registration
            </>
          }
        >
          <Label className={hovered(renewActionClassName)}>Renew</Label>
        </Tip>
      </Row>
      <Row label="Default">
        <Label className={renewActionClassName}>Explore</Label>
        <Label className={renewActionClassName}>Explore</Label>
        <Label className={renewActionClassName}>Renew</Label>
      </Row>
    </Board>
  ),
}

/** The shared button styles every Edit Profile, Cancel and Preview uses (6720:97730). */
export const EditButtons: Story = {
  render: () => (
    <Board columns={3}>
      <span />
      <span className="font-mono text-sm uppercase tracking-widest">
        Primary
      </span>
      <span className="font-mono text-sm uppercase tracking-widest">
        Tertiary
      </span>
      <span className="font-mono text-sm uppercase tracking-widest">
        Disabled
      </span>
      <Row label="Hover">
        <span className={hovered(primaryActionClassName)}>
          <MSymbol
            className="ms-opsz-20 ms-wght-500 text-sm leading-none"
            symbol="edit"
          />
          <span className={actionLabelClassName}>Edit profile</span>
        </span>
        <span className={hovered(tertiaryActionClassName)}>Cancel</span>
        <Tip
          text={
            <>
              Resolve errors before <br />
              previewing changes
            </>
          }
        >
          <button
            aria-disabled
            className={primaryActionClassName}
            type="button"
          >
            Preview
            <MSymbol
              aria-hidden="true"
              className="ms-opsz-20 text-xs leading-none"
              symbol="arrow_right_alt"
            />
          </button>
        </Tip>
      </Row>
      <Row label="Default">
        <span className={primaryActionClassName}>
          <MSymbol
            className="ms-opsz-20 ms-wght-500 text-sm leading-none"
            symbol="edit"
          />
          <span className={actionLabelClassName}>Edit profile</span>
        </span>
        <span className={tertiaryActionClassName}>Cancel</span>
        <button aria-disabled className={primaryActionClassName} type="button">
          Preview
          <MSymbol
            aria-hidden="true"
            className="ms-opsz-20 text-xs leading-none"
            symbol="arrow_right_alt"
          />
        </button>
      </Row>
    </Board>
  ),
}
