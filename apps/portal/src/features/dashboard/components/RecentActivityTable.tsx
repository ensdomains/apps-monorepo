import { useInfiniteQuery } from '@tanstack/react-query'
import { match, P } from 'ts-pattern'
import { BlockExplorerTxLink } from '@/components/BlockExplorerTxLink'
import { EntityBadge } from '@/components/EntityBadge'
import { ErrorMessage } from '@/components/ErrorMessage'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { NoResultsMessage } from '@/components/NoResultsMessage'
import { timelineBreakActionClassName } from '@/features/history/components/TimelineBreak'
import { fetchNextIndexerPage } from '@/lib/fetchNextIndexerPage'
import { cn } from '@/lib/utils'
import { truncateAddress } from '@/utils/formatting/truncateAddress'
import { truncateName } from '@/utils/formatting/truncateName'
import { getRecentActivityQueryOptions } from '../hooks/useRecentActivity'
import { collapseRepeatedActivity } from '../utils/collapseRepeatedActivity'
import {
  formatActivityEvent,
  formatRelativeTime,
} from '../utils/formatActivityEvent'

export const RecentActivityTable = () => {
  const {
    data,
    isLoading,
    error,
    hasNextPage,
    fetchNextPage,
    isFetching: isFetchingNextPage,
  } = useInfiniteQuery(getRecentActivityQueryOptions())
  // Across pages: one transaction's repeats can straddle a page boundary.
  const events = collapseRepeatedActivity(
    data?.pages.flatMap((page) => page.events) ?? [],
  )

  return (
    <div className="flex flex-col w-full">
      <div className="flex gap-2 h-12 items-center border-b border-border shrink-0">
        <span className="text-caps">Recent Activity</span>
      </div>
      {match({
        isLoading,
        // A failed Load more keeps the events already shown.
        error: hasNextPage ? null : error,
        count: events.length,
        hasNextPage,
      })
        .with({ isLoading: true }, () => (
          <div className="flex items-center justify-center py-8">
            <LoadingSpinner title="Loading recent activity..." />
          </div>
        ))
        .with({ error: P.nonNullable }, () => (
          <ErrorMessage
            compact
            className="my-4"
            description="Error fetching recent activity. Please refresh the page."
          />
        ))
        // A page can hold only rows the feed hides; older ones may still show.
        .with({ count: 0, hasNextPage: false }, () => (
          <NoResultsMessage
            compact
            className="my-4"
            description="No recent activity"
          />
        ))
        .otherwise(() =>
          events.map((event, index) => {
            const { text, value, actor, entityFromData } =
              formatActivityEvent(event)
            const resolvedName = event.name?.trim() || null
            const txHash = event.transactionHash

            return (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: one tx can emit identical events
                key={`${txHash}-${event.type}-${index}`}
                className="flex flex-col sm:flex-row sm:gap-6 sm:items-center sm:py-2 border-b border-border last:border-b-0"
              >
                {/* Desktop: sm:contents spreads these into the parent flex. */}
                <div className="flex items-center justify-between pt-3 pb-1 sm:contents">
                  <div className="sm:order-2 sm:w-32 sm:shrink-0">
                    {match({ name: resolvedName, address: entityFromData })
                      .with({ name: P.string }, ({ name }) => (
                        <EntityBadge variant="name" name={name}>
                          {truncateName(name)}
                        </EntityBadge>
                      ))
                      .with({ address: P.string }, ({ address }) => (
                        <EntityBadge variant="address" address={address}>
                          {truncateAddress(address, 6, 4)}
                        </EntityBadge>
                      ))
                      .otherwise(() => (
                        <BlockExplorerTxLink txHash={txHash} inline />
                      ))}
                  </div>
                  <span className="sm:order-1 text-smallmono sm:text-entity-base text-muted-foreground sm:w-24 sm:shrink-0 tabular-nums">
                    {formatRelativeTime(event.timestamp)}
                  </span>
                </div>

                <div className="sm:order-3 flex flex-wrap items-center gap-1 pb-3 sm:pb-0 sm:flex-nowrap sm:flex-1 sm:gap-2 sm:justify-end sm:min-w-0">
                  <span className="text-base text-muted-foreground sm:truncate">
                    {text}
                  </span>
                  {value && (
                    <EntityBadge
                      variant="default"
                      format="truncate"
                      className="max-w-40"
                    >
                      {value}
                    </EntityBadge>
                  )}
                  {actor && (
                    <EntityBadge variant="address" address={actor}>
                      {truncateAddress(actor, 6, 4)}
                    </EntityBadge>
                  )}
                </div>
              </div>
            )
          }),
        )}
      {error && hasNextPage && !isFetchingNextPage && (
        <p role="alert" className="py-2.5 text-p text-neutral-7">
          Couldn’t load more events.
        </p>
      )}
      {hasNextPage && (
        <button
          type="button"
          onClick={() => void fetchNextIndexerPage(fetchNextPage)}
          disabled={isFetchingNextPage}
          className={cn(
            timelineBreakActionClassName,
            'w-fit cursor-pointer py-2.5 text-base text-neutral-7 tracking-wide',
          )}
        >
          {isFetchingNextPage ? 'Loading…' : 'Load more events'}
        </button>
      )}
    </div>
  )
}
