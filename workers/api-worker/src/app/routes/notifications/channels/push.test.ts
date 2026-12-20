import { sign } from 'hono/jwt'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const findFirst = vi.fn()
  const count = vi.fn()
  const updateWhere = vi.fn()
  const updateSet = vi.fn(() => ({ where: updateWhere }))
  const insertReturning = vi.fn()
  const db = {
    query: {
      userChannels: {
        findFirst,
      },
    },
    $count: count,
    update: vi.fn(() => ({ set: updateSet })),
    insert: vi.fn(() => ({
      values: vi.fn(() => ({ returning: insertReturning })),
    })),
  }

  return {
    findFirst,
    count,
    updateWhere,
    updateSet,
    insertReturning,
    db,
    getDatabase: vi.fn(() => db),
  }
})

vi.mock('#core/database/index.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('#core/database/index.js')>()
  return {
    ...actual,
    getDatabase: mocks.getDatabase,
  }
})

import { INVALID_PUSH_KEYS_REASON } from '#services/delivery/push-encryption.js'
import { PUSH_KEYS } from '#test-utils/push.js'
import pushApp, {
  MAX_ACTIVE_PUSH_SUBSCRIPTIONS,
  MAX_PUSH_ENDPOINT_LENGTH,
} from './push.js'

const JWT_SECRET = 'test-jwt-secret'
const env = { JWT_SECRET } as CloudflareBindings
const requestBody: {
  readonly endpoint: string
  readonly expirationTime: number | null
  readonly keys: { readonly auth: string; readonly p256dh: string }
} = {
  endpoint: 'https://fcm.googleapis.com/push/subscription-1',
  expirationTime: null,
  keys: PUSH_KEYS,
}

const authHeader = async () => {
  const token = await sign(
    {
      user_id: 'user-1',
      address: '0xabc',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    JWT_SECRET,
    'HS256',
  )
  return { Authorization: `Bearer ${token}` }
}

const postSubscription = async (
  body: typeof requestBody = requestBody,
): Promise<Response> =>
  pushApp.request(
    '/push',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await authHeader()),
      },
      body: JSON.stringify(body),
    },
    env,
  )

describe('POST /push', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findFirst.mockResolvedValue(undefined)
    mocks.count.mockResolvedValue(0)
    mocks.insertReturning.mockResolvedValue([{ id: 'channel-new' }])
    mocks.updateWhere.mockResolvedValue(undefined)
  })

  it('creates a new endpoint below the active subscription cap', async () => {
    mocks.count.mockResolvedValue(MAX_ACTIVE_PUSH_SUBSCRIPTIONS - 1)

    const response = await postSubscription()

    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ id: 'channel-new' })
    expect(mocks.db.insert).toHaveBeenCalledOnce()
  })

  it('rejects an eleventh active endpoint', async () => {
    mocks.count.mockResolvedValue(MAX_ACTIVE_PUSH_SUBSCRIPTIONS)

    const response = await postSubscription()

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: 'Maximum active push subscriptions reached',
    })
    expect(mocks.db.insert).not.toHaveBeenCalled()
  })

  it.each([
    ['auth secret', { ...PUSH_KEYS, auth: 'AAAA' }],
    ['public key', { ...PUSH_KEYS, p256dh: 'AAAA' }],
  ])('rejects a malformed %s without storing it', async (_, keys) => {
    const response = await postSubscription({ ...requestBody, keys })

    expect(response.status).toBe(400)
    expect(mocks.db.insert).not.toHaveBeenCalled()
    expect(mocks.db.update).not.toHaveBeenCalled()
  })

  it.each([
    [
      'an endpoint longer than any push service issues',
      {
        endpoint: `https://fcm.googleapis.com/fcm/send/${'a'.repeat(MAX_PUSH_ENDPOINT_LENGTH)}`,
      },
    ],
    ['a subscription that expired long ago', { expirationTime: 1 }],
    [
      'a subscription that expired a second ago',
      { expirationTime: Date.now() - 1_000 },
    ],
  ])('rejects %s without storing it', async (_, override) => {
    const response = await postSubscription({ ...requestBody, ...override })

    expect(response.status).toBe(400)
    expect(mocks.findFirst).not.toHaveBeenCalled()
    expect(mocks.db.insert).not.toHaveBeenCalled()
    expect(mocks.db.update).not.toHaveBeenCalled()
  })

  it('accepts an endpoint at the length limit', async () => {
    const prefix = 'https://fcm.googleapis.com/fcm/send/'
    const response = await postSubscription({
      ...requestBody,
      endpoint: `${prefix}${'a'.repeat(MAX_PUSH_ENDPOINT_LENGTH - prefix.length)}`,
    })

    expect(response.status).toBe(201)
  })

  it('updates an existing endpoint even when the user is at the cap', async () => {
    mocks.findFirst.mockResolvedValue({
      id: 'channel-existing',
      status: 'verified',
      data: { expirationTime: null },
    })
    mocks.count.mockResolvedValue(MAX_ACTIVE_PUSH_SUBSCRIPTIONS)

    const response = await postSubscription()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      id: 'channel-existing',
      updated: true,
    })
    expect(mocks.updateWhere).toHaveBeenCalledOnce()
    expect(mocks.count).not.toHaveBeenCalled()
    expect(mocks.db.insert).not.toHaveBeenCalled()
  })

  it('rejects reactivating an expired endpoint when the user is at the cap', async () => {
    mocks.findFirst.mockResolvedValue({
      id: 'channel-expired',
      status: 'verified',
      data: { expirationTime: Date.now() - 60_000 },
    })
    mocks.count.mockResolvedValue(MAX_ACTIVE_PUSH_SUBSCRIPTIONS)

    const response = await postSubscription({
      ...requestBody,
      expirationTime: Date.now() + 60_000,
    })

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: 'Maximum active push subscriptions reached',
    })
    expect(mocks.count).toHaveBeenCalledOnce()
    expect(mocks.updateWhere).not.toHaveBeenCalled()
    expect(mocks.db.insert).not.toHaveBeenCalled()
  })

  it('reactivates an expired endpoint below the cap', async () => {
    mocks.findFirst.mockResolvedValue({
      id: 'channel-expired',
      status: 'verified',
      data: { expirationTime: Date.now() - 60_000 },
    })
    mocks.count.mockResolvedValue(MAX_ACTIVE_PUSH_SUBSCRIPTIONS - 1)

    const response = await postSubscription({
      ...requestBody,
      expirationTime: null,
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      id: 'channel-expired',
      updated: true,
    })
    expect(mocks.count).toHaveBeenCalledOnce()
    expect(mocks.updateWhere).toHaveBeenCalledOnce()
    expect(mocks.db.insert).not.toHaveBeenCalled()
  })

  it('turns an endpoint disabled for invalid keys back on below the cap', async () => {
    mocks.findFirst.mockResolvedValue({
      id: 'channel-disabled',
      status: 'disabled',
      status_reason: INVALID_PUSH_KEYS_REASON,
      data: { expirationTime: null },
    })
    mocks.count.mockResolvedValue(MAX_ACTIVE_PUSH_SUBSCRIPTIONS - 1)

    const response = await postSubscription()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      id: 'channel-disabled',
      updated: true,
    })
    expect(mocks.count).toHaveBeenCalledOnce()
    expect(mocks.updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'verified', status_reason: null }),
    )
  })

  it('rejects turning an endpoint disabled for invalid keys back on at the cap', async () => {
    mocks.findFirst.mockResolvedValue({
      id: 'channel-disabled',
      status: 'disabled',
      status_reason: INVALID_PUSH_KEYS_REASON,
      data: { expirationTime: null },
    })
    mocks.count.mockResolvedValue(MAX_ACTIVE_PUSH_SUBSCRIPTIONS)

    const response = await postSubscription()

    expect(response.status).toBe(409)
    expect(mocks.updateWhere).not.toHaveBeenCalled()
  })
})
