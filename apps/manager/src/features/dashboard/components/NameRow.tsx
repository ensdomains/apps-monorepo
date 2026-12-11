import { useMediaQuery } from '@ens-apps/utils/useMediaQuery'
import { useLingui as useCoreLingui } from '@lingui/react'
import { Trans, useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { cva } from 'class-variance-authority'
import { CalendarDays, Check, CircleAlert, Heart, History } from 'lucide-react'
import { motion } from 'motion/react'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { match } from 'ts-pattern'
import * as ImageFallback from '@/components/atoms/ImageFallback'
import { PatternAvatar } from '@/components/atoms/PatternAvatar/PatternAvatar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { MSymbol } from '@/components/ui/material-symbol'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { EXPLORER_URL } from '@/constants'
import {
  isSubnameCountShown,
  type SubnameCount,
} from '@/features/dashboard/subnameCounts'
import { NON_EXPIRING_DATE_LABEL } from '@/features/dashboard/utils'
import { GracePeriodBadge } from '@/features/grace/components/GracePeriodBadge'
import {
  favoriteAuthPromptMessage,
  getFavoriteActionDisabled,
  getFavoriteActionIntent,
} from '@/features/profile/components/common/favoriteAction.helpers'
import { imageRecordQuery } from '@/features/profile/service/profileImageRecord'
import { getThemeVars } from '@/features/profile/utils/themeColor'
import {
  getRenewalRoute,
  type RenewalProtocol,
} from '@/features/renew/utils/renewalProtocol'
import { cn } from '@/lib/utils'
import type { HeldRolesState } from '../heldRoles'
import {
  EligibleForUpgradePill,
  Ensv1Pill,
  type NameRole,
  RolePill,
  SubnameCountPill,
} from './DashboardPills'
import { NamePill } from './NamePill'
import { PrimaryBadge } from './PrimaryBadge'
import { RolesPill } from './RolesPill'

export type NameStatus = 'eligibleUpgrade' | 'ensv1' | 'ensv1Only'
export type NameRowCta = 'renew' | 'remindMe' | 'manageExplorer'

interface NameRowProps {
  readonly label: string
  readonly avatarRecord?: string
  readonly avatarPending?: boolean
  readonly themeColor?: string | null
  readonly verified?: boolean
  readonly primaryNameAction?: ReactNode
  readonly nameRole?: NameRole | null
  readonly nameRoles?: readonly NameRole[] | null
  /** The count and list behind an ENSv2 Roles pill; without it the pill shows no count. */
  readonly heldRoles?: HeldRolesState
  readonly status?: NameStatus | null
  readonly expiringInDays?: number | null
  readonly expiryLabel?: string | null
  readonly graceEndLabel?: string | null
  readonly cta?: NameRowCta | null
  readonly isFavorite?: boolean
  readonly showFavoriteButton?: boolean
  readonly onToggleFavorite?: () => void
  readonly isAuthenticated?: boolean
  readonly isInGrace?: boolean
  readonly canRenew?: boolean
  readonly showNotificationsAction?: boolean
  readonly selectable?: boolean
  readonly isSelected?: boolean
  readonly onToggleSelect?: () => void
  readonly renewalProtocol?: RenewalProtocol
  /** Names the connected accounts own below this one, at any depth. */
  readonly subnameCount?: SubnameCount
}

const ctaVariants = cva(
  'flex items-center gap-1.5 font-normal font-semi-mono text-base uppercase leading-none tracking-[-0.16px] hover:opacity-80',
  {
    variants: {
      kind: {
        renew: 'text-ens-lapis-core',
        remindMe: 'text-ens-lapis-900',
        manageExplorer: 'text-ens-garnet-500',
      },
    },
  },
)

const RowCta = ({
  cta,
  label,
  renewalProtocol,
}: {
  readonly cta: NameRowCta
  readonly label: string
  readonly renewalProtocol: RenewalProtocol
}) => {
  if (cta === 'manageExplorer') {
    if (!EXPLORER_URL) return null

    return (
      <a
        className={ctaVariants({ kind: 'manageExplorer' })}
        href={`${EXPLORER_URL}/${label}`}
        rel="noopener noreferrer"
        target="_blank"
      >
        <Trans>Manage on explorer</Trans>
        <MSymbol className="ms-opsz-20 text-xl" symbol="arrow_outward" />
      </a>
    )
  }

  if (cta === 'remindMe') {
    return (
      <Link
        className={ctaVariants({ kind: 'remindMe' })}
        to="/notifications/settings"
      >
        <Trans>Remind me</Trans>
        <MSymbol
          className="ms-opsz-20 text-xl"
          symbol="notification_settings"
        />
      </Link>
    )
  }

  return (
    <Link
      className={ctaVariants({ kind: 'renew' })}
      params={{ name: label }}
      to={getRenewalRoute(renewalProtocol)}
    >
      <Trans>Renew</Trans>
      <MSymbol className="ms-opsz-20 text-xl" symbol="double_arrow" />
    </Link>
  )
}

const FavoriteButton = ({
  isFavorite,
  isAuthenticated,
  isDisabled,
  onToggleFavorite,
}: {
  readonly isFavorite: boolean
  readonly isAuthenticated: boolean
  readonly isDisabled: boolean
  readonly onToggleFavorite?: () => void
}) => {
  const { t } = useLingui()

  return (
    <motion.button
      aria-disabled={isDisabled}
      aria-label={isFavorite ? t`Remove favorite` : t`Add favorite`}
      aria-pressed={isFavorite}
      className="flex shrink-0 items-center justify-center disabled:cursor-not-allowed"
      disabled={isDisabled}
      onClick={onToggleFavorite}
      transition={{ duration: 0.1 }}
      type="button"
      whileTap={isAuthenticated && !isDisabled ? { scale: 0.8 } : undefined}
    >
      <Heart
        className={cn(
          'size-6.5',
          isFavorite
            ? 'fill-ens-magenta text-ens-magenta'
            : 'text-ens-quartz-250',
          !isAuthenticated && 'opacity-50',
        )}
        strokeWidth={2}
      />
    </motion.button>
  )
}

const FavoriteControl = ({
  label,
  showFavoriteButton,
  isAuthenticated,
  isFavorite,
  onToggleFavorite,
}: Pick<
  NameRowProps,
  | 'label'
  | 'showFavoriteButton'
  | 'isAuthenticated'
  | 'isFavorite'
  | 'onToggleFavorite'
>) => {
  const { _ } = useCoreLingui()
  const shouldPromptAuth = useMediaQuery('(max-width: 767px)')

  if (!showFavoriteButton) return null

  const isAuthed = isAuthenticated ?? true
  const favorite = isFavorite ?? false
  const isDisabled = getFavoriteActionDisabled({ isPending: false })
  const authPrompt = _(favoriteAuthPromptMessage)

  const handleToggleFavorite = () => {
    const intent = getFavoriteActionIntent({
      isAuthed,
      isFavorite: favorite,
      isPending: false,
      name: label,
      shouldPromptAuth,
    })

    switch (intent.kind) {
      case 'addFavorite':
      case 'removeFavorite':
        onToggleFavorite?.()
        return
      case 'promptAuth':
        toast(authPrompt, { id: 'favorite-auth-prompt' })
        return
      case 'none':
        return
    }
  }

  const button = (
    <FavoriteButton
      isAuthenticated={isAuthed}
      isDisabled={isDisabled}
      isFavorite={favorite}
      onToggleFavorite={handleToggleFavorite}
    />
  )

  if (isAuthed) return button

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{authPrompt}</TooltipContent>
    </Tooltip>
  )
}

const NameRowTop = ({
  status,
  nameRoles,
  heldRoles = 'unavailable',
  isInGrace,
  verified,
  primaryNameAction,
  subnameCount,
}: Pick<
  NameRowProps,
  | 'status'
  | 'isInGrace'
  | 'verified'
  | 'primaryNameAction'
  | 'heldRoles'
  | 'subnameCount'
> & {
  readonly nameRoles: readonly NameRole[]
}) => {
  const hasTopRow = Boolean(
    isInGrace ||
      status ||
      nameRoles.length > 0 ||
      verified ||
      isSubnameCountShown(subnameCount),
  )
  if (!hasTopRow) return null

  return (
    <div className="flex items-start justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {verified
          ? (primaryNameAction ?? (
              <PrimaryBadge className="bg-ens-lapis-tint" />
            ))
          : null}
        {status === 'eligibleUpgrade' && <EligibleForUpgradePill />}
        {(status === 'ensv1' || status === 'ensv1Only') && (
          <Ensv1Pill isOnly={status === 'ensv1Only'} />
        )}
        {nameRoles.map((role) =>
          role === 'roles' ? (
            <RolesPill heldRoles={heldRoles} key={role} />
          ) : (
            <RolePill key={role} role={role} />
          ),
        )}
        {isSubnameCountShown(subnameCount) && (
          <SubnameCountPill count={subnameCount} />
        )}
      </div>
      {isInGrace ? <GracePeriodBadge /> : <span />}
    </div>
  )
}

const getNameRoles = ({
  nameRole,
  nameRoles,
}: Pick<NameRowProps, 'nameRole' | 'nameRoles'>): readonly NameRole[] => {
  const roles = nameRoles ?? (nameRole ? [nameRole] : [])
  return Array.from(new Set(roles))
}

const NameAvatar = ({
  label,
  avatarRecord,
  isPending,
  themeColor,
  selectable = false,
  selected = false,
  onToggleSelect,
}: {
  readonly label: string
  readonly avatarRecord?: string
  readonly isPending?: boolean
  readonly themeColor?: string
  readonly selectable?: boolean
  readonly selected?: boolean
  readonly onToggleSelect?: () => void
}) => {
  const { t } = useLingui()
  const avatar = useQuery(imageRecordQuery(avatarRecord))

  if (isPending && !selectable) {
    return (
      <div
        aria-hidden="true"
        className="relative size-8.5 shrink-0 animate-pulse overflow-hidden rounded-sm bg-gray-200"
      />
    )
  }

  const inner = (
    <>
      {isPending ? (
        <div
          aria-hidden="true"
          className="size-full animate-pulse rounded-sm bg-gray-200"
        />
      ) : (
        <ImageFallback.Root className="contents">
          <ImageFallback.Image
            alt={t`${label} avatar`}
            className="size-full object-cover"
            src={avatar.data ?? undefined}
          />
          <ImageFallback.Fallback>
            <PatternAvatar
              className="size-full rounded-sm border-none bg-transparent p-0 shadow-none"
              color={themeColor}
              name={label}
            />
          </ImageFallback.Fallback>
        </ImageFallback.Root>
      )}
      {selected && (
        <div className="absolute inset-0 flex items-center justify-center rounded-sm bg-ens-lapis-500/60">
          <Check className="size-5 text-ens-quartz-0" strokeWidth={3} />
        </div>
      )}
    </>
  )

  const containerClassName =
    'relative size-8.5 shrink-0 overflow-hidden rounded-sm bg-ens-quartz-50'

  if (selectable) {
    return (
      <button
        aria-label={selected ? t`Deselect ${label}` : t`Select ${label}`}
        aria-pressed={selected}
        className={containerClassName}
        onClick={onToggleSelect}
        type="button"
      >
        {inner}
      </button>
    )
  }

  return <div className={containerClassName}>{inner}</div>
}

const NameOptionsMenu = ({
  canRenew,
  label,
  renewalProtocol,
  showNotificationsAction,
}: {
  readonly canRenew: boolean
  readonly label: string
  readonly renewalProtocol: RenewalProtocol
  readonly showNotificationsAction: boolean
}) => {
  const { t } = useLingui()

  if (!canRenew && !showNotificationsAction) return null

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          aria-label={t`More options for ${label}`}
          className="flex shrink-0 items-center justify-center text-ens-quartz-700 outline-none"
          type="button"
        >
          <MSymbol
            className="ms-opsz-20 ms-wght-300 text-[26px] leading-none md:text-[28px]"
            symbol="more_horiz"
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-67 rounded-xl border-none bg-white p-4 shadow-[0px_4px_4px_rgba(200,200,200,0.25)]"
        sideOffset={10}
      >
        {canRenew && (
          <DropdownMenuItem asChild>
            <Link
              className="flex h-12 items-center justify-between rounded-[10px] bg-ens-quartz-50 px-4 py-3 font-semi-mono text-[14px] text-ens-quartz-900 uppercase focus:bg-ens-quartz-50 focus:text-ens-quartz-900"
              params={{ name: label }}
              to={getRenewalRoute(renewalProtocol)}
            >
              <Trans>Renew name</Trans>
              <MSymbol
                className="ms-opsz-20 text-xl leading-none"
                symbol="double_arrow"
              />
            </Link>
          </DropdownMenuItem>
        )}
        {showNotificationsAction ? (
          <DropdownMenuItem asChild>
            <Link
              className="flex h-12 items-center justify-between rounded-[10px] px-4 py-3 font-semi-mono text-[14px] text-ens-lapis-900 uppercase focus:bg-transparent focus:text-ens-lapis-900"
              to="/notifications/settings"
            >
              <Trans>Manage notifications</Trans>
              <MSymbol
                className="ms-opsz-20 text-ens-quartz-900 text-xl leading-none"
                symbol="notification_settings"
              />
            </Link>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

type ExpiryDisplay =
  | { readonly kind: 'none' }
  | { readonly kind: 'nonExpiring' }
  | { readonly kind: 'date'; readonly date: string }
  | {
      readonly kind: 'expiringSoon'
      readonly days: number
      readonly date: string | null
    }

const getExpiryDisplay = ({
  expiryLabel,
  expiringInDays,
  isInGrace,
}: {
  readonly expiryLabel: string | null
  readonly expiringInDays: number | null
  readonly isInGrace: boolean
}): ExpiryDisplay => {
  if (expiryLabel === NON_EXPIRING_DATE_LABEL) return { kind: 'nonExpiring' }
  if (!isInGrace && expiringInDays !== null && expiringInDays > 0) {
    return { kind: 'expiringSoon', days: expiringInDays, date: expiryLabel }
  }
  if (expiryLabel) return { kind: 'date', date: expiryLabel }
  return { kind: 'none' }
}

const ExpiryText = ({ display }: { readonly display: ExpiryDisplay }) =>
  match(display)
    .with({ kind: 'none' }, () => <span />)
    .with({ kind: 'nonExpiring' }, () => (
      <div className="flex items-center gap-2">
        <History className="size-4 shrink-0 text-ens-quartz-360" />
        <span className="font-sans text-ens-quartz-380 text-sm">
          <Trans>Does not expire</Trans>
        </span>
      </div>
    ))
    .with({ kind: 'date' }, ({ date }) => (
      <div className="flex items-center gap-2">
        <History className="size-4 shrink-0 text-ens-quartz-360" />
        <span className="font-sans text-ens-quartz-380 text-sm">
          <Trans>Expires on</Trans>
        </span>
        <span className="font-sans text-ens-quartz-550 text-sm">{date}</span>
      </div>
    ))
    .with({ kind: 'expiringSoon' }, ({ days, date }) => (
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-sans text-ens-citrine-450 text-sm">
        <CircleAlert
          className="size-4 shrink-0 text-ens-citrine-500"
          strokeWidth={2}
        />
        <span>
          <Trans>Expires in {days} days</Trans>
        </span>
        {date ? (
          <>
            <span aria-hidden="true" className="hidden md:inline">
              ·
            </span>
            <span className="basis-full ps-6 md:basis-auto md:ps-0">
              {date}
            </span>
          </>
        ) : null}
      </div>
    ))
    .exhaustive()

const ExpiryDetails = ({
  display,
  graceEndLabel,
  cta,
  label,
  renewalProtocol,
}: Pick<NameRowProps, 'graceEndLabel' | 'cta' | 'label' | 'renewalProtocol'> & {
  readonly display: ExpiryDisplay
}) => {
  if (display.kind === 'none' && !cta) return null

  return (
    <div className="flex items-center justify-between gap-3">
      {graceEndLabel ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <ExpiryText display={display} />
          <div className="flex items-center gap-2">
            <CalendarDays className="size-4 shrink-0 text-ens-quartz-360" />
            <span className="font-sans text-ens-quartz-380 text-sm">
              <Trans>Grace period ends</Trans>
            </span>
            <span className="font-sans text-ens-quartz-550 text-sm">
              {graceEndLabel}
            </span>
          </div>
        </div>
      ) : (
        <ExpiryText display={display} />
      )}
      {cta && (
        <RowCta
          cta={cta}
          label={label}
          renewalProtocol={renewalProtocol ?? 'v2'}
        />
      )}
    </div>
  )
}

export const NameRow = ({
  label,
  avatarRecord,
  avatarPending = false,
  themeColor,
  verified = false,
  primaryNameAction,
  nameRole = null,
  nameRoles = null,
  heldRoles,
  status = null,
  expiringInDays = null,
  expiryLabel = null,
  graceEndLabel = null,
  cta = null,
  isFavorite = false,
  showFavoriteButton = false,
  onToggleFavorite,
  isAuthenticated = true,
  isInGrace = false,
  canRenew = true,
  showNotificationsAction = true,
  selectable = false,
  isSelected = false,
  onToggleSelect,
  renewalProtocol = 'v2',
  subnameCount,
}: NameRowProps) => {
  const themeVars =
    themeColor && !isInGrace ? getThemeVars(themeColor) : undefined
  const resolvedThemeColor = themeVars?.['--theme-color']
  const resolvedNameRoles = getNameRoles({ nameRole, nameRoles })

  return (
    <div className="flex w-full flex-col gap-4 md:gap-6">
      <NameRowTop
        heldRoles={heldRoles}
        isInGrace={isInGrace}
        nameRoles={resolvedNameRoles}
        primaryNameAction={primaryNameAction}
        status={status}
        subnameCount={subnameCount}
        verified={verified}
      />

      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3 md:gap-4">
          <FavoriteControl
            isAuthenticated={isAuthenticated}
            isFavorite={isFavorite}
            label={label}
            onToggleFavorite={onToggleFavorite}
            showFavoriteButton={showFavoriteButton}
          />
          <NameAvatar
            avatarRecord={avatarRecord}
            isPending={avatarPending}
            label={label}
            onToggleSelect={onToggleSelect}
            selectable={selectable}
            selected={isSelected}
            themeColor={resolvedThemeColor}
          />
          <NamePill isSelected={isSelected} label={label} />
        </div>

        <NameOptionsMenu
          canRenew={canRenew}
          label={label}
          renewalProtocol={renewalProtocol}
          showNotificationsAction={showNotificationsAction}
        />
      </div>

      <ExpiryDetails
        cta={cta}
        display={getExpiryDisplay({ expiryLabel, expiringInDays, isInGrace })}
        graceEndLabel={graceEndLabel}
        label={label}
        renewalProtocol={renewalProtocol}
      />
    </div>
  )
}
