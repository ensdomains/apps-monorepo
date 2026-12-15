import { env } from 'cloudflare:workers'
import type {
  PersonalNotificationPayloads,
  SupportedNotifications,
} from '@ens-apps/shared-schema/notifications'
import { match } from 'ts-pattern'
import { namehash } from 'viem'
import {
  MAX_PUSH_PLAINTEXT_BYTES,
  pushPlaintextBytes,
} from '../push-encryption.js'
import {
  buildNameExpiryDeliveryContext,
  formatDayCount,
  type NameExpiryDeliveryContext,
  type NameExpiryRenderOptions,
} from './name-expiry.js'
import { encodeNamePathSegment, normalizeNotificationName } from './sanitize.js'

export type PushNotificationData = {
  title: string
  body: string
  icon?: string
  badge?: string
  tag?: string
  data?: Record<string, string | number | boolean | null>
}

export type PushTemplate<K extends SupportedNotifications<'push'>> = (
  payload: PersonalNotificationPayloads[K],
) => PushNotificationData

const SHORT_NAME_LENGTH = 64

const fitsPushPayload = (data: PushNotificationData): boolean =>
  pushPlaintextBytes(data) <= MAX_PUSH_PLAINTEXT_BYTES

const shortenName = (name: string): string => {
  const characters = Array.from(name)
  return characters.length > SHORT_NAME_LENGTH
    ? `${characters.slice(0, SHORT_NAME_LENGTH - 1).join('')}…`
    : name
}

const nameExpiryPushCopy = (context: NameExpiryDeliveryContext) =>
  match(context.noticeKind)
    .with('pre-expiry', () => ({
      title: 'ENS name expiring soon',
      body: `${context.name} expires in ${formatDayCount(context.daysUntilExpiry)}`,
      url: context.renewPath,
    }))
    .with('grace-start', () => ({
      title: 'ENS name in grace period',
      body: `${context.name} expired but can still be renewed`,
      url: context.renewPath,
    }))
    .with('grace-ending', () => ({
      title: 'ENS grace period ending soon',
      body: `${context.name} grace period ends in ${formatDayCount(context.daysUntilGraceEnd)}`,
      url: context.renewPath,
    }))
    .with('premium-start', () => ({
      title: 'ENS grace period ended',
      body: `${context.name} has entered the temporary premium period`,
      url: context.registerPath,
    }))
    .exhaustive()

const renderNameExpiryPush = (
  context: NameExpiryDeliveryContext,
  payload: PersonalNotificationPayloads['name-expiry'],
  tagId: string,
): PushNotificationData => {
  const copy = nameExpiryPushCopy(context)
  return {
    title: copy.title,
    body: copy.body,
    tag: `expiry-${tagId}`,
    data: {
      url: copy.url,
      name: context.name,
      expiryDate: payload.expiryDate,
      stage: context.stage ?? null,
    },
  }
}

export const buildNameExpiryPushNotification = (
  payload: PersonalNotificationPayloads['name-expiry'],
  options: NameExpiryRenderOptions,
): PushNotificationData => {
  const context = buildNameExpiryDeliveryContext(payload, options)
  const notification = renderNameExpiryPush(context, payload, context.name)
  // a shortened name would link to a different name, so it links home
  return fitsPushPayload(notification)
    ? notification
    : renderNameExpiryPush(
        {
          ...context,
          name: shortenName(context.name),
          renewPath: '/',
          registerPath: '/',
        },
        payload,
        namehash(context.name),
      )
}

const renderNameTransferredPush = (
  name: string,
  url: string,
  tagId: string,
  payload: PersonalNotificationPayloads['name-transferred'],
): PushNotificationData => ({
  title: 'ENS Name Transferred',
  body: `${name} was transferred to ${payload.to.slice(0, 6)}...${payload.to.slice(-4)}`,
  tag: `transfer-${tagId}`,
  data: {
    url,
    name,
    txHash: payload.txHash,
  },
})

export const pushTemplates: {
  [K in SupportedNotifications<'push'>]: PushTemplate<K>
} = {
  'name-expiry': (payload) =>
    buildNameExpiryPushNotification(payload, {
      managerAppUrl: env.MANAGER_APP_URL,
    }),

  'name-transferred': (payload) => {
    const name = normalizeNotificationName(payload.name)
    const notification = renderNameTransferredPush(
      name,
      `/${encodeNamePathSegment(name)}`,
      name,
      payload,
    )
    return fitsPushPayload(notification)
      ? notification
      : renderNameTransferredPush(
          shortenName(name),
          '/',
          namehash(name),
          payload,
        )
  },
}
