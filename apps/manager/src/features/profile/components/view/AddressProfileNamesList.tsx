import { Trans, useLingui } from '@lingui/react/macro'
import { useMutation, useQueries, useQuery } from '@tanstack/react-query'
import { useAtom } from '@xstate/store-react'
import { Mountain, Search } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { useMemo, useState } from 'react'
import { match } from 'ts-pattern'
import type { Address } from 'viem'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { DashboardPagination } from '@/features/dashboard/components/DashboardPagination'
import type { FilterChipDef } from '@/features/dashboard/components/FilterChips'
import { FilterChips } from '@/features/dashboard/components/FilterChips'
import {
  NameRow,
  type NameStatus,
} from '@/features/dashboard/components/NameRow'
import { getNameRowProfilePreview } from '@/features/dashboard/components/nameRowProfileRecords'
import {
  SortMenu,
  type SortOption,
} from '@/features/dashboard/components/SortMenu'
import { getV1NameStatus } from '@/features/dashboard/dashboardMigrationEligibility'
import {
  formatShownExpiry,
  type SortDir,
  type SortField,
} from '@/features/dashboard/mergedNames'
import { addFavoriteMutationOptions } from '@/features/dashboard/service/mutations/addFavorite'
import { removeFavoriteMutationOptions } from '@/features/dashboard/service/mutations/removeFavorite'
import { favoritesQueryOptions } from '@/features/dashboard/service/queries/getFavorites'
import { useDashboardMigrationEligibility } from '@/features/dashboard/useDashboardMigrationEligibility'
import {
  formatDashboardDate,
  NON_EXPIRING_DATE_LABEL,
  toDateFromSeconds,
} from '@/features/dashboard/utils'
import { useProfileAddressNames } from '@/features/profile/hooks/useProfileAddressNames'
import { useRowShownExpiries } from '@/features/profile/hooks/useRowShownExpiries'
import {
  PROFILE_NAMES_PAGE_SIZE,
  type ProfileAddressName,
} from '@/features/profile/service/profileAddressNames'
import { profileRecordsQuery } from '@/features/profile/service/profileRecords'
import type { ShownExpiry } from '@/features/profile/service/profileShownExpiry'
import { useV1Renewable } from '@/features/renew/data/queries/v1Renewable.query'
import { canRenewV2Name } from '@/features/renew/utils/renewableName'
import { useDebounce } from '@/hooks/useDebounce'
import { cn } from '@/lib/utils'
import { isBackendAuthed } from '@/utils/backend-client'

type RoleFilter = 'owned' | 'managed'
type Sort = `${SortField}-${SortDir}`

const NameRowSkeleton = () => (
  <div className="flex flex-col gap-4">
    <div className="h-5 w-30 animate-pulse rounded-full bg-gray-200" />
    <div className="flex items-center gap-4">
      <div className="size-8.5 shrink-0 animate-pulse rounded-sm bg-gray-200" />
      <div className="h-7 w-37.5 animate-pulse rounded-xs bg-gray-200" />
    </div>
    <div className="h-4 w-45 animate-pulse rounded bg-gray-200" />
  </div>
)

const parseSort = (sort: Sort): { field: SortField; dir: SortDir } => {
  const [field, dir] = sort.split('-') as [SortField, SortDir]
  return { field, dir }
}

const toSort = (field: SortField, dir: SortDir): Sort =>
  `${field}-${dir}` as Sort

const reverseSortDir = (dir: SortDir): SortDir =>
  dir === 'asc' ? 'desc' : 'asc'

const formatExpiryLabel = (expiryDate: number | null): string | null => {
  if (expiryDate === 0) return NON_EXPIRING_DATE_LABEL
  const asDate = toDateFromSeconds(expiryDate)
  const formatted = formatDashboardDate(asDate)
  return formatted === '—' ? null : formatted
}

const AddressNameRow = ({
  name,
  index,
  primaryName,
  profilePreview,
  isV1Renewable,
  isAuthed,
  isFavorite,
  isConnectedView,
  shouldReduceMotion,
  status,
  shownExpiry,
  onToggleFavorite,
}: {
  readonly name: ProfileAddressName
  readonly index: number
  readonly primaryName?: string
  readonly profilePreview: ReturnType<typeof getNameRowProfilePreview>
  readonly isV1Renewable: boolean
  readonly isAuthed: boolean
  readonly isFavorite: boolean
  readonly isConnectedView: boolean
  readonly shouldReduceMotion: boolean | null
  /** The ENSv1 label, or null for an ENSv2 name or while it is checked. */
  readonly status: NameStatus | null
  /** When a subname stops resolving with the names above it, or null for a name that keeps its own expiry. */
  readonly shownExpiry: ShownExpiry | null
  readonly onToggleFavorite: () => void
}) => {
  const isPrimary = primaryName?.toLowerCase() === name.label.toLowerCase()
  const canRenew =
    name.protocol === 'v1'
      ? isV1Renewable
      : canRenewV2Name(name.label, toDateFromSeconds(name.expiryDate))

  return (
    <motion.div
      className="border-ens-quartz-250 border-b-[0.5px] py-8 first:pt-0 last:border-none md:first:pt-8"
      {...(shouldReduceMotion
        ? {}
        : {
            initial: { opacity: 0, y: 6 },
            animate: { opacity: 1, y: 0 },
            transition: {
              duration: 0.2,
              ease: [0.25, 0.46, 0.45, 0.94] as const,
              delay: index * 0.04,
            },
          })}
    >
      <NameRow
        avatarPending={profilePreview.isAvatarPending}
        avatarRecord={profilePreview.avatarRecord}
        canRenew={canRenew}
        cta={canRenew ? 'renew' : null}
        expiryLabel={
          shownExpiry
            ? formatShownExpiry(shownExpiry)
            : formatExpiryLabel(name.expiryDate)
        }
        isAuthenticated={isAuthed}
        isFavorite={isFavorite}
        label={name.label}
        nameRoles={name.nameRoles}
        onToggleFavorite={onToggleFavorite}
        renewalProtocol={name.protocol}
        showFavoriteButton={isConnectedView}
        showNotificationsAction={false}
        status={status}
        themeColor={profilePreview.themeColor}
        verified={isPrimary}
      />
    </motion.div>
  )
}

export const AddressProfileNamesList = ({
  address,
  primaryName,
  isConnectedView,
}: {
  readonly address: Address
  readonly primaryName?: string
  readonly isConnectedView: boolean
}) => {
  const { t } = useLingui()
  const shouldReduceMotion = useReducedMotion()
  const isAuthed = useAtom(isBackendAuthed)
  const [page, setPage] = useState(1)
  const [searchQuery, setSearchQuery] = useState('')
  const [sort, setSort] = useState<Sort>('created-desc')
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('owned')
  const { field: sortField, dir: sortDir } = parseSort(sort)
  // Searching reads bigname, so wait for typing to pause.
  const { debouncedValue: search } = useDebounce(searchQuery.trim(), {
    delay: 300,
  })

  const {
    pageNames: pageItems,
    total,
    counts,
    isPending: isNamesPending,
    isPagePending,
    isError,
    isPlaceholderData,
    loadPage,
  } = useProfileAddressNames({
    address,
    scope: isConnectedView ? roleFilter : 'all',
    sortField,
    sortDir,
    search,
    page,
  })
  const isPending = isNamesPending || isPagePending
  const onPageChange = (next: number) => {
    setPage(next)
    void loadPage(next)
  }

  const { data: favorites = [] } = useQuery({
    ...favoritesQueryOptions,
    enabled: isConnectedView && isAuthed,
  })
  const favoriteLabels = useMemo(
    () => new Set(favorites.map((entry) => entry.name.toLowerCase())),
    [favorites],
  )
  const addMutation = useMutation(addFavoriteMutationOptions)
  const removeMutation = useMutation(removeFavoriteMutationOptions)
  const onToggleFavorite = (label: string) => {
    if (favoriteLabels.has(label.toLowerCase())) {
      removeMutation.mutate({ name: label })
    } else {
      addMutation.mutate({ name: label })
    }
  }

  const filterKey = `${address}:${searchQuery}:${sort}:${roleFilter}:${isConnectedView}`
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey)
  if (filterKey !== prevFilterKey) {
    setPrevFilterKey(filterKey)
    setPage(1)
  }

  const totalPages = Math.max(1, Math.ceil(total / PROFILE_NAMES_PAGE_SIZE))
  const currentPage = Math.min(page, totalPages)
  const rangeStart =
    total === 0 ? 0 : (currentPage - 1) * PROFILE_NAMES_PAGE_SIZE + 1
  const rangeEnd = Math.min(currentPage * PROFILE_NAMES_PAGE_SIZE, total)

  const pageProfileRecords = useQueries({
    queries: pageItems.map((name) => ({
      ...profileRecordsQuery(name.label),
      enabled: name.protocol === 'v2',
    })),
    combine: (results) =>
      results.map((result) => ({
        records: result.data,
        isLoading: result.isLoading,
      })),
  })
  const shownExpiries = useRowShownExpiries(
    pageItems.map((name) => ({
      name: name.label,
      protocol: name.protocol,
      expiryDate: name.expiryDate ? toDateFromSeconds(name.expiryDate) : null,
    })),
  )
  const {
    eligibleKeys,
    upgradeableKeys,
    isPending: isEligibilityPending,
  } = useDashboardMigrationEligibility({ address })
  const statusOf = (name: ProfileAddressName): NameStatus | null =>
    name.protocol === 'v1' && !isEligibilityPending
      ? getV1NameStatus({
          isEligible: eligibleKeys.has(name.key.toLowerCase()),
          isUpgradeable: upgradeableKeys.has(name.key.toLowerCase()),
        })
      : null
  const { isRenewable: isV1Renewable } = useV1Renewable(
    pageItems
      .filter((name) => name.protocol === 'v1')
      .map((name) => name.label),
  )

  const sortOptions: SortOption<SortField>[] = [
    { value: 'name', label: t`Name` },
    { value: 'created', label: t`Created` },
    { value: 'expiry', label: t`Expiry Date` },
  ]

  const chips: FilterChipDef<RoleFilter>[] = [
    {
      value: 'owned',
      label: t`Owned`,
      count: counts.owned ?? undefined,
      activeClassName:
        'bg-ens-lapis-100 text-ens-lapis-500 shadow-[inset_0px_0px_1px_0px_rgba(0,130,187,0.25)]',
      activeCountClassName: 'bg-ens-lapis-tint text-ens-lapis-900',
    },
    {
      value: 'managed',
      label: t`Managed`,
      count: counts.managed ?? undefined,
      activeClassName:
        'bg-ens-lapis-100 text-ens-lapis-500 shadow-[inset_0px_0px_1px_0px_rgba(0,130,187,0.25)]',
      activeCountClassName: 'bg-ens-lapis-tint text-ens-lapis-900',
    },
  ]

  const namesContent = match({
    isPending,
    isError,
    hasNames: pageItems.length > 0,
  })
    .with({ isPending: true }, () => (
      <>
        {/* border-b-[0.5px]: sub-pixel hairline divider per Figma — no design token */}
        <div className="border-ens-quartz-250 border-b-[0.5px] py-8">
          <NameRowSkeleton />
        </div>
        <div className="border-ens-quartz-250 border-b-[0.5px] py-8">
          <NameRowSkeleton />
        </div>
        <div className="py-8">
          <NameRowSkeleton />
        </div>
      </>
    ))
    .with({ isError: true }, () => (
      <div className="rounded-lg bg-ens-citrine-50 px-4 py-3 text-ens-citrine-450 text-sm">
        <Trans>Unable to load names for this address. Please try again.</Trans>
      </div>
    ))
    .with({ hasNames: false }, () => (
      <div className="flex flex-col items-center justify-center gap-3 py-16">
        <Mountain className="size-12 text-ens-gray-three" strokeWidth={1} />
        <span className="font-sans text-muted-foreground text-sm">
          <Trans>No names to display</Trans>
        </span>
      </div>
    ))
    .otherwise(() =>
      pageItems.map((name, index) => (
        <AddressNameRow
          index={index}
          isAuthed={isAuthed}
          isConnectedView={isConnectedView}
          isFavorite={favoriteLabels.has(name.label.toLowerCase())}
          isV1Renewable={isV1Renewable(name.label)}
          key={name.key}
          name={name}
          onToggleFavorite={() => onToggleFavorite(name.label)}
          primaryName={primaryName}
          profilePreview={getNameRowProfilePreview({
            label: name.label,
            name: name.label,
            records: pageProfileRecords[index]?.records,
            isLoading: pageProfileRecords[index]?.isLoading,
          })}
          shouldReduceMotion={shouldReduceMotion}
          shownExpiry={shownExpiries[index] ?? null}
          status={statusOf(name)}
        />
      )),
    )

  return (
    <Card className="block w-full rounded-none border-0 bg-transparent px-1 py-0 shadow-none md:rounded-xl md:border-[0.5px] md:bg-white md:px-6 md:py-8 md:shadow-temp-card">
      <div className="mb-5 flex w-full flex-col items-start gap-5 md:mb-4">
        {/* Search filters the visible list for any address. Role filters stay
            with the connected view. */}
        <div className="flex w-full flex-col gap-5 md:flex-row md:items-center md:justify-between">
          <h2
            className="font-sans text-[#232222] text-[16px] leading-[0.96] tracking-[0.16px] md:text-[28px] md:tracking-[0.28px]" // Figma-spec heading colour/size/tracking — no matching design tokens
          >
            <Trans>Names</Trans>
          </h2>
          <div className="w-full md:w-88">
            <Input
              className="h-10 rounded-full border-none bg-ens-white pl-10 text-base text-foreground tracking-[-0.32px] shadow-none placeholder:text-ens-quartz-350"
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={t`Search names`}
              startIcon={
                <Search className="-ml-1 size-4.5 text-ens-quartz-350" />
              }
              value={searchQuery}
            />
          </div>
        </div>

        <div className="flex flex-col items-start gap-5 md:flex-row md:items-center">
          <SortMenu
            direction={sortDir}
            onChange={(field) => setSort(toSort(field, sortDir))}
            onToggleDirection={() =>
              setSort((current) => {
                const { field, dir } = parseSort(current)
                return toSort(field, reverseSortDir(dir))
              })
            }
            options={sortOptions}
            value={sortField}
          />
          {isConnectedView ? (
            <FilterChips
              chips={chips}
              onChange={setRoleFilter}
              value={roleFilter}
            />
          ) : null}
        </div>
      </div>

      <div
        className={cn(
          'flex w-full flex-col',
          isPlaceholderData && 'opacity-50 transition-opacity',
        )}
      >
        {namesContent}
      </div>

      {!isPending && !isError && total > 0 ? (
        <DashboardPagination
          currentPage={currentPage}
          disabled={isPending}
          onPageChange={onPageChange}
          rangeEnd={rangeEnd}
          rangeStart={rangeStart}
          total={total}
          totalPages={totalPages}
        />
      ) : null}
    </Card>
  )
}
