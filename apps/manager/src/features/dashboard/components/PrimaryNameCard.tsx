import { Trans, useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { Calendar, CalendarDays, History } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import * as ImageFallback from '@/components/atoms/ImageFallback'
import { NameCopyButton } from '@/components/atoms/NameCopyButton/NameCopyButton'
import { PatternAvatar } from '@/components/atoms/PatternAvatar/PatternAvatar'
import { LinkButton } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { MSymbol } from '@/components/ui/material-symbol'
import {
  formatDashboardDate,
  NON_EXPIRING_DATE_LABEL,
} from '@/features/dashboard/utils'
import { useProfileShownExpiry } from '@/features/profile/hooks/useProfileShownExpiry'
import {
  getProfileExpiryResultStatus,
  type ProfileExpiryResult,
  profileExpiryQuery,
} from '@/features/profile/service/profileExpiry'
import { profileOwnerQuery } from '@/features/profile/service/profileOwner'
import { profileRegistrationQuery } from '@/features/profile/service/profileRegistration'
import {
  isEthSubname,
  type ShownExpiry,
  shownExpiryDate,
} from '@/features/profile/service/profileShownExpiry'
import { getThemeVars } from '@/features/profile/utils/themeColor'
import { cn } from '@/lib/utils'
import { ChoosePrimaryNameDialog } from './ChoosePrimaryNameDialog'
import { PrimaryNameButton } from './PrimaryNameButton'

type PrimaryNameCardProps = {
  readonly primaryName?: string | null
  readonly avatarUrl?: string | null
  readonly themeColor?: string | null
}

const PrimaryNameNameplate = ({
  isInGrace,
  displayName,
}: {
  readonly isInGrace: boolean
  readonly displayName: string
}) => {
  const isLongName = displayName.length > 10

  return (
    <div
      className={
        isInGrace
          ? 'inline-flex max-w-full items-center self-start rounded-sm border border-border bg-transparent px-2 py-1 md:px-[8.5px] md:py-[4.25px]'
          : 'inline-flex max-w-full items-center self-start rounded-sm bg-(--theme-color) px-2 py-1 md:px-[8.5px] md:py-[4.25px]'
      }
    >
      <span
        className={
          isInGrace
            ? 'wrap-anywhere min-w-0 font-medium font-mono text-foreground text-xl leading-ens-none tracking-tight md:text-3xl'
            : isLongName
              ? 'wrap-anywhere min-w-0 font-medium font-semi-mono text-2xl text-ens-white leading-[0.96] tracking-tight'
              : 'wrap-anywhere min-w-0 font-medium font-semi-mono text-ens-white text-xl leading-[0.96] tracking-tight md:text-[28px]'
        }
      >
        {displayName}
      </span>
    </div>
  )
}

const getExpiryLabel = (params: {
  readonly shownExpiry: ShownExpiry
  readonly isLoading: boolean
  readonly isNonExpiring?: boolean
  readonly loadingLabel: string
}) => {
  if (params.isLoading) return params.loadingLabel
  if (params.isNonExpiring) return NON_EXPIRING_DATE_LABEL
  return formatDashboardDate(shownExpiryDate(params.shownExpiry))
}

/** When the primary name stops resolving, and whether that or its own expiry is still being read. */
const usePrimaryShownExpiry = ({
  primaryName,
  expiry,
  expiryDate,
  isExpiryLoading,
}: {
  readonly primaryName: string | null | undefined
  readonly expiry: ProfileExpiryResult | null | undefined
  readonly expiryDate: Date | null
  readonly isExpiryLoading: boolean
}) => {
  const name = primaryName ?? ''
  // A subname's protocol decides which names above it it stops resolving with.
  const { data: owner, isLoading: isOwnerLoading } = useQuery({
    ...profileOwnerQuery(name),
    enabled: isEthSubname(name),
  })
  const { shownExpiry, isLoading } = useProfileShownExpiry({
    name,
    protocol: owner?.protocol,
    expiryDate,
    isExpiryRead: expiry !== undefined && !isOwnerLoading,
  })
  return {
    shownExpiry,
    isLoading: isExpiryLoading || isOwnerLoading || isLoading,
  }
}

export const PrimaryNameCard = ({
  primaryName,
  avatarUrl,
  themeColor,
}: PrimaryNameCardProps) => {
  const { t } = useLingui()
  const shouldReduceMotion = useReducedMotion()

  const { data: registration, isLoading: isRegistrationLoading } = useQuery({
    ...profileRegistrationQuery(primaryName ?? ''),
    enabled: !!primaryName,
  })

  const { data: reverseExpiry, isLoading: isReverseExpiryLoading } = useQuery({
    ...profileExpiryQuery(primaryName ?? ''),
    enabled: !!primaryName,
  })
  const { isInGrace, expiryDate, graceEndDate } =
    getProfileExpiryResultStatus(reverseExpiry)
  const { shownExpiry, isLoading: isShownExpiryLoading } =
    usePrimaryShownExpiry({
      primaryName,
      expiry: reverseExpiry,
      expiryDate,
      isExpiryLoading: isReverseExpiryLoading,
    })

  const registeredDate =
    registration?.registrationDate == null
      ? null
      : new Date(registration.registrationDate * 1000)
  const hasAvatar = Boolean(avatarUrl) && !isInGrace
  const displayName = primaryName ?? t`Your ENS name`
  const registeredLabel = isRegistrationLoading
    ? t`Loading...`
    : formatDashboardDate(registeredDate)
  const expiryLabel = getExpiryLabel({
    shownExpiry,
    isLoading: isShownExpiryLoading,
    isNonExpiring: reverseExpiry?.isNonExpiring,
    loadingLabel: t`Loading...`,
  })
  const canViewProfile = Boolean(primaryName)

  const themeVars = getThemeVars(themeColor)
  const profileThemeColor = isInGrace ? undefined : themeVars['--theme-color']

  return (
    <Card
      className={cn(
        'flex flex-col gap-4 rounded-none xs:rounded-xl p-4 md:p-6',
        isInGrace && 'opacity-70',
      )}
      style={isInGrace ? undefined : (themeVars as React.CSSProperties)}
    >
      <ChoosePrimaryNameDialog>
        <PrimaryNameButton className="self-start" />
      </ChoosePrimaryNameDialog>

      <div className="flex flex-col gap-6 md:flex-row md:items-end md:justify-between md:gap-8">
        <div className="flex min-w-0 flex-row items-start gap-4 md:gap-5">
          <motion.div
            className="size-20 shrink-0 overflow-hidden rounded-sm bg-ens-white md:size-50"
            {...(shouldReduceMotion
              ? {}
              : {
                  initial: { opacity: 0, scale: 0.95 },
                  animate: { opacity: 1, scale: 1 },
                  transition: {
                    duration: 0.25,
                    ease: [0.25, 0.46, 0.45, 0.94] as const,
                  },
                })}
          >
            <ImageFallback.Root className="contents">
              <ImageFallback.Image
                alt={displayName}
                className="size-20 object-cover md:size-full"
                src={hasAvatar ? (avatarUrl as string) : undefined}
              />
              <ImageFallback.Fallback>
                <PatternAvatar
                  className="size-20 rounded-sm border-none bg-transparent p-0 shadow-none md:size-full"
                  color={profileThemeColor}
                  name={primaryName ?? ''}
                />
              </ImageFallback.Fallback>
            </ImageFallback.Root>
          </motion.div>
          <div className="flex min-h-0 min-w-0 flex-col justify-between gap-4 md:h-50">
            <div className="flex min-w-0 items-start gap-1">
              <PrimaryNameNameplate
                displayName={displayName}
                isInGrace={isInGrace}
              />
              {primaryName ? <NameCopyButton name={primaryName} /> : null}
            </div>
            <div className="flex flex-col gap-[8.5px]">
              <div className="flex items-center gap-2">
                <Calendar
                  className="size-5 text-ens-quartz-400"
                  strokeWidth={1.5}
                />
                <div className="flex items-center gap-1.5 text-base leading-normal">
                  <span className="text-ens-quartz-400">
                    <Trans>Registered</Trans>
                  </span>
                  <span className="text-ens-quartz-700">{registeredLabel}</span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <History
                  className="size-5 text-ens-quartz-400"
                  strokeWidth={1.5}
                />
                <div className="flex items-center gap-1.5 text-base leading-normal">
                  <span className="text-ens-quartz-400">
                    <Trans>Expires</Trans>
                  </span>
                  <span className="text-ens-quartz-700">{expiryLabel}</span>
                </div>
              </div>
              {graceEndDate ? (
                <div className="flex items-center gap-2">
                  <CalendarDays
                    className="size-5 text-ens-quartz-400"
                    strokeWidth={1.5}
                  />
                  <div className="flex flex-wrap items-center gap-x-1.5 text-base leading-normal">
                    <span className="whitespace-nowrap text-ens-quartz-400">
                      <Trans>Grace period ends</Trans>
                    </span>
                    <span className="whitespace-nowrap text-ens-quartz-700">
                      {formatDashboardDate(graceEndDate)}
                    </span>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>

        <LinkButton
          className="group flex h-auto w-full items-center justify-center gap-1.5 bg-transparent p-0 font-mono text-(--theme-color) uppercase tracking-wider hover:bg-transparent hover:text-(--theme-color) hover:no-underline hover:opacity-80 md:w-auto"
          disabled={!canViewProfile}
          params={{ name: primaryName ?? '' }}
          to="/$name"
          variant="link"
        >
          <span className="font-mono text-base leading-normal underline-offset-4 group-hover:underline">
            <Trans>Go to profile</Trans>
          </span>
          <MSymbol className="ms-opsz-20 text-base" symbol="arrow_forward" />
        </LinkButton>
      </div>
    </Card>
  )
}
