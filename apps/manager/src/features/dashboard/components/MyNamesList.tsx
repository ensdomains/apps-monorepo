import { Trans } from '@lingui/react/macro'
import { useQueries, useQuery } from '@tanstack/react-query'
import { Mountain } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { type ReactNode, useMemo, useRef, useState } from 'react'
import { match, P } from 'ts-pattern'
import {
  type MergedItem,
  mergedRowMetadata,
  type NameVersion,
  type SortDir,
  type SortField,
  toMergedItems,
  withShownExpiry,
} from '@/features/dashboard/mergedNames'
import { useRowShownExpiries } from '@/features/profile/hooks/useRowShownExpiries'
import type { ProfileRecordsResult } from '@/features/profile/service/profileRecords'
import { useV1Renewable } from '@/features/renew/data/queries/v1Renewable.query'
import { canRenewV2Name } from '@/features/renew/utils/renewableName'
import { cn } from '@/lib/utils'
import { getV1NameStatus } from '../dashboardMigrationEligibility'
import { type DashboardName, isHeldName } from '../dashboardNames'
import { type HeldRolesState, heldRolesFor } from '../heldRoles'
import { getDashboardSubnameCountsQueryOptions } from '../service/queries/getDashboardNames'
import { getDashboardRolesQueryOptions } from '../service/queries/getDashboardRoles'
import { getSubnameCount, type SubnameCount } from '../subnameCounts'
import { useDashboardMigrationEligibility } from '../useDashboardMigrationEligibility'
import { DASHBOARD_PAGE_SIZE, useDashboardNames } from '../useDashboardNames'
import { ChoosePrimaryNameDialog } from './ChoosePrimaryNameDialog'
import { DashboardPagination } from './DashboardPagination'
import { NameRow, type NameRowCta, type NameStatus } from './NameRow'
import { getNameRowProfilePreview } from './nameRowProfileRecords'
import { nameRowRecordsQuery } from './nameRowRecordsQuery'
import { PrimaryNameButton } from './PrimaryNameButton'

export type Sort = `${SortField}-${SortDir}`

interface MyNamesListProps {
  readonly primaryLabel?: string | null
  readonly searchQuery?: string
  readonly version?: NameVersion | null
  readonly sort: Sort
  readonly favoriteLabels: ReadonlySet<string>
  readonly onToggleFavorite: (label: string) => void
  readonly isAuthenticated: boolean
  readonly selectedLabels?: ReadonlySet<string>
  readonly onToggleSelect?: (name: DashboardName) => void
}

const EMPTY_SELECTION: ReadonlySet<string> = new Set()
const noopToggleSelect = () => {}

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

type MergedNameRowMetadata = ReturnType<typeof mergedRowMetadata>

type NameRowActionState = {
  readonly cta: NameRowCta | null
  readonly status: NameStatus | null
}

const AnimatedNameRow = ({
  metadata,
  item,
  name,
  index,
  profileRecords,
  isProfileRecordsLoading,
  shouldReduceMotion,
  favoriteLabels,
  onToggleFavorite,
  isAuthenticated,
  selectedLabels,
  onToggleSelect,
  isV1Renewable,
  isEligibilityPending,
  primaryNameAction,
  heldRoles,
  subnameCount,
}: {
  readonly metadata: MergedNameRowMetadata
  readonly item: MergedItem
  readonly name: string
  readonly index: number
  readonly profileRecords?: Pick<ProfileRecordsResult, 'texts'> | null
  readonly isProfileRecordsLoading: boolean
  readonly shouldReduceMotion: boolean | null
  readonly favoriteLabels: ReadonlySet<string>
  readonly onToggleFavorite: (label: string) => void
  readonly isAuthenticated: boolean
  readonly selectedLabels: ReadonlySet<string>
  readonly onToggleSelect: (name: DashboardName) => void
  readonly isV1Renewable: boolean
  readonly isEligibilityPending: boolean
  readonly primaryNameAction?: ReactNode
  readonly heldRoles: HeldRolesState
  readonly subnameCount: SubnameCount
}) => {
  const {
    label,
    daysUntilExpiry,
    expiringSoon,
    formattedExpiryDate,
    formattedGraceEndDate,
    isV1,
    isPrimary,
    isInGrace,
    expiryCta,
    isMigrationEligible,
    isMigrationUpgradeable,
  } = metadata
  const profilePreview = getNameRowProfilePreview({
    label,
    name,
    records: profileRecords,
    isLoading: isProfileRecordsLoading,
  })
  const { nameRoles } = item.name
  const { cta, status } = match({
    isV1,
    isMigrationEligible,
    isEligibilityPending,
  })
    .returnType<NameRowActionState>()
    .with({ isV1: false }, () => ({
      cta: expiryCta,
      status: null,
    }))
    // An ENSv1 row shows no upgrade state until eligibility is known.
    .with({ isV1: true, isEligibilityPending: true }, () => ({
      cta: null,
      status: null,
    }))
    .with({ isV1: true, isMigrationEligible: true }, () => ({
      cta: null,
      status: 'eligibleUpgrade',
    }))
    .with({ isV1: true, isMigrationEligible: false }, () => ({
      cta: 'manageExplorer',
      status: getV1NameStatus({
        isEligible: false,
        isUpgradeable: isMigrationUpgradeable,
      }),
    }))
    .exhaustive()

  // V1 rows use the authoritative renewer read; V2 rows use the renewal
  // routes' check, so a row only offers renewal for the label it displays.
  const isRenewable = isV1
    ? isV1Renewable
    : canRenewV2Name(label, metadata.expiryDate)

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
        canRenew={isRenewable}
        cta={cta}
        expiringInDays={!isInGrace && expiringSoon ? daysUntilExpiry : null}
        expiryLabel={formattedExpiryDate}
        graceEndLabel={formattedGraceEndDate}
        heldRoles={heldRoles}
        isAuthenticated={isAuthenticated}
        isFavorite={favoriteLabels.has(label.toLowerCase())}
        isInGrace={isInGrace}
        isSelected={selectedLabels.has(label)}
        label={label}
        nameRoles={nameRoles}
        onToggleFavorite={() => onToggleFavorite(label)}
        onToggleSelect={() => onToggleSelect(item.name)}
        primaryNameAction={primaryNameAction}
        renewalProtocol={isV1 ? 'v1' : 'v2'}
        selectable={!isV1 && isRenewable && isHeldName(item.name)}
        showFavoriteButton
        status={status}
        subnameCount={subnameCount}
        themeColor={profilePreview.themeColor}
        verified={isPrimary}
      />
    </motion.div>
  )
}

export const MyNamesList = ({
  primaryLabel,
  searchQuery = '',
  version = null,
  sort,
  favoriteLabels,
  onToggleFavorite,
  isAuthenticated,
  selectedLabels = EMPTY_SELECTION,
  onToggleSelect = noopToggleSelect,
}: MyNamesListProps) => {
  const shouldReduceMotion = useReducedMotion()
  const [page, setPage] = useState(1)
  const [isChooserOpen, setIsChooserOpen] = useState(false)
  const primaryNameTriggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const hasUpdatedPrimaryNameRef = useRef(false)
  const { field: sortField, dir: sortDir } = parseSort(sort)

  const {
    eligibleKeys,
    upgradeableKeys,
    isPending: isEligibilityPending,
    isError: isEligibilityError,
  } = useDashboardMigrationEligibility()

  const {
    pageNames,
    total,
    isPending: isNamesPending,
    isPagePending,
    isError: isNamesError,
    isGraceError,
    loadPage,
    addresses,
  } = useDashboardNames({
    sortField,
    sortDir,
    search: searchQuery,
    version,
    page,
  })
  const subnameCounts = useQuery(
    getDashboardSubnameCountsQueryOptions(addresses),
  )

  const filterKey = `${addresses.join(',')}:${searchQuery}:${version ?? 'all'}:${sort}`
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey)
  if (filterKey !== prevFilterKey) {
    setPrevFilterKey(filterKey)
    setPage(1)
  }
  const onPageChange = (next: number) => {
    setPage(next)
    void loadPage(next)
  }

  const totalPages = Math.max(1, Math.ceil(total / DASHBOARD_PAGE_SIZE))
  const currentPage = Math.min(page, totalPages)
  const pageItems = useMemo(
    () => toMergedItems(pageNames, eligibleKeys, upgradeableKeys),
    [pageNames, eligibleKeys, upgradeableKeys],
  )
  const rangeStart =
    total === 0 ? 0 : (currentPage - 1) * DASHBOARD_PAGE_SIZE + 1
  const rangeEnd = Math.min(currentPage * DASHBOARD_PAGE_SIZE, total)

  const isPending = isNamesPending || isPagePending
  const hasNames = total > 0
  const hasPartialError =
    ((isNamesError || isGraceError) && hasNames) || isEligibilityError
  const ownRows = pageItems.map((item) => ({
    item,
    metadata: mergedRowMetadata(item, primaryLabel),
    name: item.sortName,
    subnameCount: getSubnameCount(subnameCounts, item.sortName),
  }))
  const shownExpiries = useRowShownExpiries(
    ownRows.map(({ item, metadata }) => ({
      name: item.sortName,
      protocol: item.kind,
      expiryDate: metadata.expiryDate,
    })),
  )
  const pageRows = ownRows.map((row, index) => {
    const shown = shownExpiries[index]
    return shown
      ? { ...row, metadata: withShownExpiry(row.metadata, shown) }
      : row
  })
  const isSubnameCountUnavailable = pageRows.some(
    ({ subnameCount }) => subnameCount === 'unavailable',
  )
  const pageProfileRecords = useQueries({
    queries: pageRows.map(({ item, metadata, name }) => ({
      ...nameRowRecordsQuery(name),
      enabled: item.kind === 'v2' && !metadata.isInGrace,
    })),
    combine: (results) =>
      results.map((result) => ({
        records: result.data,
        isLoading: result.isLoading,
      })),
  })
  const nameRoles = useQuery(getDashboardRolesQueryOptions(addresses))
  const { isRenewable: isV1Renewable } = useV1Renewable(
    pageRows.filter(({ item }) => item.kind === 'v1').map(({ name }) => name),
  )

  if (isNamesError && !hasNames) {
    return (
      <div className="py-8 text-center font-sans text-red-500 text-sm">
        <Trans>Error loading names</Trans>
      </div>
    )
  }

  return (
    <div className="w-full" ref={listRef} tabIndex={-1}>
      <ChoosePrimaryNameDialog
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          // Successful refetches can remove the old trigger after this closes.
          const target = hasUpdatedPrimaryNameRef.current
            ? listRef.current
            : (primaryNameTriggerRef.current ?? listRef.current)
          hasUpdatedPrimaryNameRef.current = false
          target?.focus()
        }}
        onOpenChange={setIsChooserOpen}
        onUpdated={() => {
          hasUpdatedPrimaryNameRef.current = true
        }}
        open={isChooserOpen}
      />
      {hasPartialError ? (
        <div
          className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 font-sans text-red-600 text-sm"
          role="alert"
        >
          <Trans>Some names could not be loaded</Trans>
        </div>
      ) : null}
      {isSubnameCountUnavailable ? (
        <p className="mb-4 font-sans text-ens-quartz-380 text-sm" role="status">
          <Trans>Subname counts could not be loaded</Trans>
        </p>
      ) : null}

      <div className={cn('flex w-full flex-col')}>
        {match({ isPending, pageItems })
          .with({ isPending: true }, () => (
            <>
              <div className="border-ens-quartz-250 border-b-[0.41px] py-6">
                <NameRowSkeleton />
              </div>
              <div className="border-ens-quartz-250 border-b-[0.41px] py-6">
                <NameRowSkeleton />
              </div>
              <div className="py-6">
                <NameRowSkeleton />
              </div>
            </>
          ))
          .with({ pageItems: P.when((n) => n.length === 0) }, () => (
            <div className="flex flex-col items-center justify-center gap-3 py-16">
              <Mountain
                className="size-12 text-ens-gray-three"
                strokeWidth={1}
              />
              <span className="font-sans text-muted-foreground text-sm">
                <Trans>No names to display</Trans>
              </span>
            </div>
          ))
          .otherwise(() =>
            pageRows.map((row, index) => {
              const profileRecordState = pageProfileRecords[index]

              return (
                <AnimatedNameRow
                  favoriteLabels={favoriteLabels}
                  heldRoles={heldRolesFor(nameRoles, row.name)}
                  index={index}
                  isAuthenticated={isAuthenticated}
                  isEligibilityPending={isEligibilityPending}
                  isProfileRecordsLoading={
                    profileRecordState?.isLoading ?? false
                  }
                  isV1Renewable={
                    row.item.kind === 'v1' && isV1Renewable(row.name)
                  }
                  item={row.item}
                  key={row.item.key}
                  metadata={row.metadata}
                  name={row.name}
                  onToggleFavorite={onToggleFavorite}
                  onToggleSelect={onToggleSelect}
                  primaryNameAction={
                    row.metadata.isPrimary ? (
                      <PrimaryNameButton
                        className="h-5 py-0"
                        onClick={() => setIsChooserOpen(true)}
                        ref={primaryNameTriggerRef}
                      />
                    ) : undefined
                  }
                  profileRecords={profileRecordState?.records}
                  selectedLabels={selectedLabels}
                  shouldReduceMotion={shouldReduceMotion}
                  subnameCount={row.subnameCount}
                />
              )
            }),
          )}
      </div>

      {total > 0 && (
        <DashboardPagination
          currentPage={currentPage}
          disabled={isPending}
          onPageChange={onPageChange}
          rangeEnd={rangeEnd}
          rangeStart={rangeStart}
          total={total}
          totalPages={totalPages}
        />
      )}
    </div>
  )
}
