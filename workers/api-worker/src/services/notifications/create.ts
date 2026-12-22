import {
  channelSupportsNotification,
  type NotificationDefinition,
  notificationDefinitions,
  type PersonalNotificationKind,
  type PersonalNotificationPayloads,
} from '@ens-apps/shared-schema/notifications'
import {
  getFirstOrFallback,
  ResultFn,
  TaggedError,
} from '@ens-apps/utils/neverthrow'
import { and, eq } from 'drizzle-orm'
import { ok } from 'neverthrow'
import { getQueueForChannel } from '#config/queues.js'
import { type Database, intoDbResult, TABLE } from '#core/database/index.js'
import { insertQueuedDeliveries } from '#services/delivery/channel.js'
import type { BaseDeliveryJob } from '#types/delivery.js'
import { logger } from '#utils/logger.js'

type WatchReason = 'owned' | 'favourited' | 'manual'

type DeliveryPreferenceSettings = {
  owned_name_expiry: boolean
  favourited_name_expiry: boolean
  ens_labs_updates: boolean
}

export function shouldCreateExternalDeliveriesForNotification(
  kind: PersonalNotificationKind,
  payload: PersonalNotificationPayloads[PersonalNotificationKind],
  settings: DeliveryPreferenceSettings,
): boolean {
  const definition = notificationDefinitions[kind] as NotificationDefinition
  if (definition.delivery.mode === 'none') {
    return false
  }

  const preferenceKey = definition.delivery.preferenceKey

  switch (preferenceKey) {
    case 'ownedNameExpiry':
      return settings.owned_name_expiry
    case 'favouritedNameExpiry':
      return settings.favourited_name_expiry
    case 'ensLabsUpdates':
      return settings.ens_labs_updates
    case 'watchBasedNameExpiry': {
      if (kind !== 'name-expiry') {
        return settings.owned_name_expiry || settings.favourited_name_expiry
      }

      const nameExpiryPayload =
        payload as PersonalNotificationPayloads['name-expiry']
      const watchReason: WatchReason =
        // Prefer explicit watch reason (new flow)
        nameExpiryPayload.watchReason ??
        // Fallback for old payloads / tests
        (nameExpiryPayload.isOwner ? 'owned' : 'favourited')

      switch (watchReason) {
        case 'owned':
          return settings.owned_name_expiry
        case 'favourited':
          return settings.favourited_name_expiry
        case 'manual':
          // Conservative default: manual watches follow either toggle.
          return settings.owned_name_expiry || settings.favourited_name_expiry
      }

      return settings.owned_name_expiry || settings.favourited_name_expiry
    }
    default:
      // Opt-in kind without a preference key defaults to enabled.
      return true
  }
}

class NotificationCreationError extends TaggedError(
  'NOTIFICATION_CREATION_ERROR',
) {}

export const createNotification = ResultFn(async function* <
  K extends PersonalNotificationKind,
>(ctx: {
  env: CloudflareBindings
  db: Database
  userId: string
  kind: K
  payload: PersonalNotificationPayloads[K]
  idempotencyKey: string
}) {
  // Create the notification record
  const notification = yield* intoDbResult(
    ctx.db
      .insert(TABLE.notifications)
      .values({
        user_id: ctx.userId,
        kind: ctx.kind,
        payload: ctx.payload,
        idempotency_key: ctx.idempotencyKey,
      })
      .returning(),
  ).andThen(
    getFirstOrFallback(() =>
      new NotificationCreationError({
        message: 'Failed to create notification',
      }).toErr(),
    ),
  )

  // Get user's verified channels
  const channels = yield* intoDbResult(
    ctx.db.query.userChannels.findMany({
      where: and(
        eq(TABLE.userChannels.user_id, ctx.userId),
        eq(TABLE.userChannels.status, 'verified'),
      ),
    }),
  )

  // Get user notification settings (new preferences model)
  const settingsRow = yield* intoDbResult(
    ctx.db.query.userNotificationSettings.findFirst({
      where: eq(TABLE.userNotificationSettings.user_id, ctx.userId),
      columns: {
        owned_name_expiry: true,
        favourited_name_expiry: true,
        ens_labs_updates: true,
      },
    }),
  )

  const settings = {
    owned_name_expiry: settingsRow?.owned_name_expiry ?? false,
    favourited_name_expiry: settingsRow?.favourited_name_expiry ?? false,
    ens_labs_updates: settingsRow?.ens_labs_updates ?? false,
  }

  const shouldCreateDeliveries = shouldCreateExternalDeliveriesForNotification(
    ctx.kind,
    ctx.payload as PersonalNotificationPayloads[PersonalNotificationKind],
    settings,
  )

  // Queue delivery for each enabled channel
  for (const channel of channels) {
    // Check if channel supports this notification type
    if (!channelSupportsNotification(channel.channel, ctx.kind)) {
      logger.debug('Channel does not support notification', {
        channel: channel.channel,
        kind: ctx.kind,
      })
      continue
    }

    // UI notifications are always created; external deliveries are gated by settings.
    if (!shouldCreateDeliveries) {
      logger.debug('External delivery disabled by settings', {
        channel: channel.channel,
        kind: ctx.kind,
        userId: ctx.userId,
      })
      continue
    }

    if (!channel.target) {
      logger.warn('Verified channel missing target, skipping', {
        channel: channel.channel,
        kind: ctx.kind,
        userId: ctx.userId,
      })
      continue
    }

    // Create delivery record; nothing is inserted if the channel was removed
    // after it was read above
    const [delivery] = yield* insertQueuedDeliveries(ctx.db, [
      {
        notificationId: notification.id,
        channelId: channel.id,
        channel: channel.channel,
      },
    ])
    if (!delivery) {
      logger.info('Channel removed before delivery creation, skipping', {
        channelId: channel.id,
        kind: ctx.kind,
        userId: ctx.userId,
      })
      continue
    }

    // Enqueue based on channel type using centralized mapping
    const queueBinding = getQueueForChannel(channel.channel)
    if (!queueBinding) {
      logger.warn('No queue mapping found for channel', {
        channel: channel.channel,
        deliveryId: delivery.id,
      })
      continue
    }

    const job: BaseDeliveryJob = {
      id: delivery.id,
      notificationId: notification.id,
      userId: ctx.userId,
      kind: ctx.kind,
    }

    // Dynamically access the queue from env using the binding name
    const queue = ctx.env[queueBinding] as Queue<BaseDeliveryJob>
    await queue.send(job)

    logger.info('Delivery job queued', {
      deliveryId: delivery.id,
      channel: channel.channel,
      kind: ctx.kind,
    })
  }

  return ok(notification)
})
