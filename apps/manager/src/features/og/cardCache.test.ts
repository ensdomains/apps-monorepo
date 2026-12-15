import { describe, expect, it, vi } from 'vitest'
import { type OgCardCache, serveCachedOgCard } from './cardCache'

function keyOf(request: RequestInfo | URL): string {
  if (typeof request === 'string') return request
  return request instanceof URL ? request.href : request.url
}

/** An in-memory cache, plus the writes still pending in `waitUntil`. */
function setup(overrides: Partial<OgCardCache> = {}) {
  const entries = new Map<string, Response>()
  const pending: Promise<unknown>[] = []
  const cache: OgCardCache = {
    async match(request) {
      return entries.get(keyOf(request))?.clone()
    },
    async put(request, response) {
      entries.set(keyOf(request), response)
    },
    ...overrides,
  }
  const render = vi.fn(async () => new Response('card', { status: 200 }))

  return {
    entries,
    render,
    settle: () => Promise.all(pending),
    serve: (url: string, renderCard: () => Promise<Response> = render) =>
      serveCachedOgCard(
        url,
        { cache, waitUntil: (promise) => pending.push(promise) },
        renderCard,
      ),
  }
}

describe('serveCachedOgCard', () => {
  it('renders on a miss and serves the stored card after that', async () => {
    const { render, serve, settle } = setup()

    const first = await serve('https://app.test/og/nick.eth')
    await settle()
    const second = await serve('https://app.test/og/nick.eth')

    expect(await first.text()).toBe('card')
    expect(await second.text()).toBe('card')
    expect(render).toHaveBeenCalledTimes(1)
  })

  it('keys the card by path, so a query string cannot force a render', async () => {
    const { entries, render, serve, settle } = setup()

    await serve('https://app.test/og/nick.eth?v=1')
    await settle()
    await serve('https://app.test/og/nick.eth?v=2')

    expect([...entries.keys()]).toEqual(['https://app.test/og/nick.eth'])
    expect(render).toHaveBeenCalledTimes(1)
  })

  it('does not store a failed render', async () => {
    const { entries, serve, settle } = setup()

    const response = await serve(
      'https://app.test/og/nick.eth',
      async () => new Response('failed', { status: 500 }),
    )
    await settle()

    expect(response.status).toBe(500)
    expect(entries.size).toBe(0)
  })

  it('renders every time without a cache', async () => {
    const render = vi.fn(async () => new Response('card'))
    const waitUntil = vi.fn()

    await serveCachedOgCard(
      'https://app.test/og/nick.eth',
      { cache: undefined, waitUntil },
      render,
    )
    await serveCachedOgCard(
      'https://app.test/og/nick.eth',
      { cache: undefined, waitUntil },
      render,
    )

    expect(render).toHaveBeenCalledTimes(2)
    expect(waitUntil).not.toHaveBeenCalled()
  })

  it('still serves the card when the cache fails to read or write', async () => {
    const { serve, settle } = setup({
      match: () => Promise.reject(new Error('cache read failed')),
      put: () => Promise.reject(new Error('cache write failed')),
    })

    const response = await serve('https://app.test/og/nick.eth')

    expect(await response.text()).toBe('card')
    await expect(settle()).resolves.toBeDefined()
  })
})
