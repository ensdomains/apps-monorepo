/** The slice of the Workers Cache API the card cache uses. */
export type OgCardCache = Pick<Cache, 'match' | 'put'>

export interface OgCardCacheDependencies {
  readonly cache: OgCardCache | undefined
  readonly waitUntil: (promise: Promise<unknown>) => void
}

/** The Workers cache the cards live in, or `undefined` where the runtime has none. */
export async function openOgCardCache(): Promise<OgCardCache | undefined> {
  if (typeof caches === 'undefined') return undefined
  return caches.open('og-cards').catch(() => undefined)
}

/** The card ignores the query string, so it stays out of the key and can't force a render. */
function cacheKey(requestUrl: string): string {
  const url = new URL(requestUrl)
  return `${url.origin}${url.pathname}`
}

/**
 * Serve a card from the data center's cache, rendering and storing it on a miss.
 *
 * The stored response keeps the card's own `Cache-Control`, which sets its TTL.
 * A cache that fails to read or write costs a render, never the card.
 */
export async function serveCachedOgCard(
  requestUrl: string,
  { cache, waitUntil }: OgCardCacheDependencies,
  render: () => Promise<Response>,
): Promise<Response> {
  if (!cache) return render()

  const key = cacheKey(requestUrl)
  const hit = await cache.match(key).catch(() => undefined)
  if (hit) return hit

  const response = await render()
  // Only a rendered card: caching the 500 would pin a failure for the whole TTL.
  if (response.ok) {
    waitUntil(cache.put(key, response.clone()).catch(() => undefined))
  }

  return response
}
