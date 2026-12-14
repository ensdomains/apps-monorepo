import { Trans } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useHydrated } from '@tanstack/react-router'
import { useState } from 'react'
import type { Address } from 'viem'
import { useChainId, useConnection } from 'wagmi'
import { CommemorativeNftProfileSection } from '@/features/migration/components/success/CommemorativeNftProfileSection'
import { UpgradeBanner } from '@/features/migration/components/UpgradeBanner'
import { isEligibleProfileName } from '@/features/migration/components/UpgradeBanner.helpers'
import { useEligibleV1Names } from '@/features/migration/hooks/useEligibleV1Names'
import { isConnectedProfileOwner } from '@/features/profile/components/view/connectedAccounts.helpers'
import { useCanEditRecords } from '@/features/profile/hooks/useCanEditRecords'
import { useLatchedFlag } from '@/features/profile/hooks/useLatchedFlag'
import { useProfileShownExpiry } from '@/features/profile/hooks/useProfileShownExpiry'
import { useResolverCopySource } from '@/features/profile/hooks/useResolverCopySource'
import { getProfileActionsPlacement } from '@/features/profile/service/profileActionsPlacement'
import { profileDisplayQueryOptions } from '@/features/profile/service/profileDisplayQueryOptions'
import { canEditProfileHere } from '@/features/profile/service/profileEditability'
import {
  getProfileExpiryResultStatus,
  profileExpiryQuery,
} from '@/features/profile/service/profileExpiry'
import { imageRecordQuery } from '@/features/profile/service/profileImageRecord'
import { profileOwnerQuery } from '@/features/profile/service/profileOwner'
import { profileRecordsQuery } from '@/features/profile/service/profileRecords'
import { profileRegistrationQuery } from '@/features/profile/service/profileRegistration'
import { profileReverseNameQuery } from '@/features/profile/service/profileReverseName'
import { shownExpiryDate } from '@/features/profile/service/profileShownExpiry'
import { getDefaultHeaderCover } from '@/features/profile/utils/defaultHeaderCover'
import { getThemeVars } from '@/features/profile/utils/themeColor'
import { transformProfileRecords } from '@/features/profile/utils/transformRecords'
import { isAccountPending } from '@/features/register-v2/workflow/pricing/lib/checkoutAvailability'
import { useMigrationNftEnabled } from '@/lib/posthog/useMigrationNftEnabled'
import { useSmartAccountContext } from '@/lib/smart-account'
import { cn } from '@/lib/utils'
import { AddressLikeNameNotice } from './AddressLikeNameNotice'
import { ProfileActions, ProfileDesktopActions } from './ProfileActions'
import { ProfileBanner } from './ProfileBanner'
import { ProfileCards } from './ProfileCards'
import { type ProfileDraft, ProfileDraftProvider } from './ProfileDraft.context'
import { ProfileHeader } from './ProfileHeader'
import { ProfileLoading } from './ProfileLoading'
import { ProfileGracePeriodBanner } from './ProfileStatusBanners'
import { ProfileThemeColorProvider } from './ProfileThemeColor'

type ProfileViewProps = {
  readonly name: string
}

type UseIsOwnerParams = {
  readonly owner: Address | undefined
}

const useIsOwner = ({ owner }: UseIsOwnerParams) => {
  const { address } = useConnection()
  const { accountAddress: smartAccountAddress, ownerAddress } =
    useSmartAccountContext()

  return isConnectedProfileOwner({
    owner,
    walletAddress: address,
    accountAddress: smartAccountAddress,
    ownerAddress,
  })
}

const getProfileUrl = (name: string) =>
  `${
    typeof window === 'undefined'
      ? 'https://app.ens.domains'
      : window.location.origin
  }/p/${name}`

const ProfileCommemorativeNftSection = ({
  enabled,
  isOwner,
  name,
}: {
  readonly enabled: boolean
  readonly isOwner: boolean | undefined
  readonly name: string
}) => {
  if (!enabled || !isOwner) return null
  return <CommemorativeNftProfileSection isOwner name={name} />
}

const RecordsUnavailableNotice = ({
  hasRecords,
  onRetry,
}: {
  readonly hasRecords: boolean
  readonly onRetry: () => void
}) =>
  hasRecords ? null : (
    <p className="px-4 pt-2 text-muted-foreground text-xs">
      <Trans>
        Couldn’t load this name’s records, so they’re hidden and editing is
        paused.
      </Trans>{' '}
      <button className="underline" onClick={onRetry} type="button">
        <Trans>Try again</Trans>
      </button>
    </p>
  )

const getImageUrls = (
  draft: ProfileDraft | null,
  avatarData: string | null | undefined,
  headerData: string | null | undefined,
) => ({
  avatarUrl: draft?.avatarPreviewUrl ?? avatarData ?? undefined,
  headerUrl: draft?.headerPreviewUrl ?? headerData ?? undefined,
})

export const ProfileView = ({ name }: ProfileViewProps) => {
  const commemorativeNftEnabled = useMigrationNftEnabled()
  const { error, hasInitialized, isConnected, ownerAddress } =
    useSmartAccountContext()
  const { address: connectedAddress, status: walletStatus } = useConnection()
  const isHydrated = useHydrated()
  const chainId = useChainId()
  const { eligible: eligibleV1Names, isPending: isV1NamesPending } =
    useEligibleV1Names({
      fallbackToClassified: false,
    })
  // Use the banner's verified eligibility even when indexed V2 data masks the
  // current V1 owner. This only exposes the upgrade prompt, never the editor.
  const isUpgradeRequired =
    isConnected &&
    !isV1NamesPending &&
    isEligibleProfileName(eligibleV1Names, name)
  const {
    data: profileRecords,
    isPending: isRecordsPending,
    refetch: refetchRecords,
  } = useQuery({
    ...profileRecordsQuery(name),
    ...profileDisplayQueryOptions,
  })
  const records = transformProfileRecords(profileRecords)
  const [draft, setDraft] = useState<ProfileDraft | null>(null)
  const displayRecords = draft?.records ?? records
  const themeVars = getThemeVars(displayRecords.base.theme)

  const { data: ownerData, isPending: isOwnerPending } = useQuery({
    ...profileOwnerQuery(name),
    ...profileDisplayQueryOptions,
  })
  const {
    data: expiryData,
    isPending: isExpiryPending,
    isError: isExpiryError,
    error: expiryError,
  } = useQuery({
    ...profileExpiryQuery(name, ownerData?.protocol),
    ...profileDisplayQueryOptions,
  })
  const registration = useQuery({
    ...profileRegistrationQuery(name, ownerData?.protocol),
    ...profileDisplayQueryOptions,
  })

  const expiry = getProfileExpiryResultStatus(expiryData)
  const { shownExpiry } = useProfileShownExpiry({
    name,
    protocol: ownerData?.protocol,
    expiryDate: expiry.expiryDate,
    isExpiryRead: expiryData !== undefined,
  })
  const imageRecords = expiry.isInGrace ? {} : displayRecords.base
  const avatar = useQuery(imageRecordQuery(imageRecords.avatar?.trim()))
  const header = useQuery(imageRecordQuery(imageRecords.header?.trim()))
  const owner = ownerData?.owner as Address | undefined
  const ownerReverseName = useQuery({
    ...profileReverseNameQuery(owner),
  })
  const isOwner = useIsOwner({ owner })
  const resolvedIsOwner = isOwnerPending ? undefined : isOwner
  const { canEditRecords, isPending: isWriteAccessPending } = useCanEditRecords(
    {
      enabled: !expiry.isInGrace,
      isOwner: resolvedIsOwner,
      name,
    },
  )
  const { resolverCopySource, isPending: isCopySourcePending } =
    useResolverCopySource({
      name,
      isInGrace: expiry.isInGrace,
      isExpiryError,
      isUpgradeRequired,
    })
  const ownerMissing = !isOwnerPending && !ownerData?.owner
  const canEditProfile = canEditProfileHere({
    isInGrace: expiry.isInGrace || isExpiryError,
    canEditRecords,
    hasRecords: profileRecords !== undefined,
    isUpgradeRequired,
    name,
    protocol: ownerData?.protocol,
  })
  const sessionKey = `${name}:${ownerAddress}:${connectedAddress}:${chainId}`
  // Keep an opened draft mounted across background capability/expiry refreshes.
  // Actions and publishing are paused when fresh permission data is unavailable.
  const hasFloatingBar = useLatchedFlag(
    canEditProfile || Boolean(resolverCopySource),
    sessionKey,
  )
  const actionsPlacement = getProfileActionsPlacement({
    hasFloatingBar,
    isAccountPending: isAccountPending({
      isHydrated,
      hasInitialized,
      walletStatus,
      isAccountConnected: isConnected,
      hasAccountFailed: error !== null,
    }),
    isCopySourcePending,
    isOwner: resolvedIsOwner,
    isWriteAccessPending,
  })

  if (isRecordsPending || (ownerMissing && isExpiryPending)) {
    return <ProfileLoading name={name} />
  }

  if (ownerMissing && isExpiryError) {
    return (
      <div className="mx-auto max-w-md space-y-4 px-4 py-8">
        <p className="text-foreground text-sm">
          <Trans>Failed to load registration data for this name.</Trans>
        </p>
        {expiryError?.message ? (
          <p className="text-muted-foreground text-xs">{expiryError.message}</p>
        ) : null}
      </div>
    )
  }

  const { avatarUrl, headerUrl } = getImageUrls(draft, avatar.data, header.data)
  const defaultHeaderUrl = getDefaultHeaderCover({
    isInGrace: expiry.isInGrace,
    themeColor: displayRecords.base.theme,
  })
  const profileThemeColor = expiry.isInGrace
    ? undefined
    : themeVars['--theme-color']

  // Figma page background and bottom padding (sticky bar height plus safe area)
  // have no matching tokens; below xl the floating edit bar can wrap to two rows
  return (
    <div
      className="relative -mt-13.5 min-h-screen bg-[#FCFBFB] pb-[calc(117px+env(safe-area-inset-bottom,0))] max-xl:data-[floating-bar=true]:pb-[calc(173px+env(safe-area-inset-bottom,0))] xl:-mt-20 xl:pb-28.5 xl:data-[owner=true]:pb-44"
      data-floating-bar={hasFloatingBar}
      data-owner={resolvedIsOwner === true}
      style={expiry.isInGrace ? undefined : (themeVars as React.CSSProperties)}
    >
      <ProfileThemeColorProvider value={profileThemeColor}>
        <ProfileBanner
          defaultHeaderUrl={defaultHeaderUrl}
          headerLoading={header.isLoading}
          headerUrl={headerUrl}
          name={name}
        />
        <UpgradeBanner
          className="absolute inset-x-4 top-32 z-20 mx-auto hidden max-w-275.5 xl:block"
          profileName={name}
        />
        <ProfileGracePeriodBanner
          className="absolute inset-x-4 top-24.5 z-20 mx-auto hidden max-w-275.5 xl:block"
          expiry={expiry}
          isOwner={resolvedIsOwner}
          name={name}
          protocol={ownerData?.protocol}
        />
        <div className="relative z-10 mx-auto -mt-21 w-full max-w-97.5 space-y-0 xl:-mt-11.25 xl:max-w-226.25">
          <div>
            <UpgradeBanner className="mb-6 xl:hidden" profileName={name} />
            <ProfileGracePeriodBanner
              className="mb-6 xl:hidden"
              expiry={expiry}
              isOwner={resolvedIsOwner}
              name={name}
              protocol={ownerData?.protocol}
            />
            <AddressLikeNameNotice
              className={cn('mx-5 mb-6 w-auto xl:hidden')}
              name={name}
            />
            <ProfileHeader
              actions={
                actionsPlacement === 'header' ? (
                  <ProfileDesktopActions
                    avatarUrl={avatarUrl}
                    isOwner={resolvedIsOwner}
                    name={name}
                    renewalProtocol={ownerData?.protocol}
                    url={getProfileUrl(name)}
                  />
                ) : undefined
              }
              avatarLoading={avatar.isLoading}
              avatarUrl={avatarUrl}
              canEdit={canEditProfile}
              expiryDate={shownExpiryDate(shownExpiry)}
              graceEndDate={expiry.graceEndDate}
              name={name}
              owner={owner}
              ownerReverseName={ownerReverseName.data}
              records={displayRecords}
              registrationDate={registration.data?.registrationDate}
            />
            <AddressLikeNameNotice
              className={cn('mx-8 mt-6 hidden w-auto xl:flex')}
              name={name}
            />
            {isExpiryError ? (
              <p className="px-4 pt-2 text-muted-foreground text-xs">
                <Trans>
                  Couldn’t check when this name expires, so editing is paused
                  until it can be read.
                </Trans>
              </p>
            ) : null}
            <RecordsUnavailableNotice
              hasRecords={profileRecords !== undefined}
              onRetry={() => void refetchRecords()}
            />
            <div className="space-y-0">
              <ProfileCards name={name} records={displayRecords} />
              <ProfileCommemorativeNftSection
                enabled={commemorativeNftEnabled}
                isOwner={resolvedIsOwner}
                name={name}
              />
            </div>
          </div>
        </div>
        <ProfileDraftProvider value={setDraft}>
          <ProfileActions
            avatarUrl={avatarUrl}
            canEdit={canEditProfile}
            hasDesktopBar={actionsPlacement === 'bar'}
            hasFloatingBar={hasFloatingBar}
            // An unknown expiry could be a grace period, so editing waits too.
            isInGrace={expiry.isInGrace || isExpiryError}
            isOwner={resolvedIsOwner}
            isUpgradeRequired={isUpgradeRequired}
            key={sessionKey}
            name={name}
            onUpdated={refetchRecords}
            owner={owner}
            records={records}
            renewalProtocol={ownerData?.protocol}
            resolverCopySource={resolverCopySource}
            url={getProfileUrl(name)}
          />
        </ProfileDraftProvider>
      </ProfileThemeColorProvider>
    </div>
  )
}
