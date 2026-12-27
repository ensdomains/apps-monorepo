import type { RecentActivityEvent } from '../hooks/useRecentActivity'

// Renewals fan out across deployments with different log IDs for the same action.
const activityKey = (event: RecentActivityEvent) =>
  event.name && (event.type === 'renewal' || event.type === 'expiry')
    ? JSON.stringify([event.transactionHash, event.name, event.type])
    : event.id
export const collapseRepeatedActivity = (
  events: readonly RecentActivityEvent[],
): RecentActivityEvent[] => {
  const seen = new Set<string>()
  return events.filter((event) => {
    const key = activityKey(event)
    if (key === undefined) return true
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
