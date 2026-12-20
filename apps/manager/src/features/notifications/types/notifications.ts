import type { InferResponseType } from 'hono'
import type { backendClient } from '@/utils/backend-client'

// Backend notification types
export type BackendNotification = InferResponseType<
  typeof backendClient.notifications.$get
>['notifications'][number]

// Notification grouping types
interface NotificationGroup {
  title: string
  notifications: BackendNotification[]
}

export interface GroupedNotifications {
  groups: NotificationGroup[]
}
