import { createFileRoute } from '@tanstack/react-router'
import { openOgCardCache, serveCachedOgCard } from '@/features/og/cardCache'

/** `/og/default.png` — the social card for every route that isn't a name. */
export const Route = createFileRoute('/og/default.png')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { waitUntil } = await import('cloudflare:workers')

        return serveCachedOgCard(
          request.url,
          { cache: await openOgCardCache(), waitUntil },
          async () => {
            const { renderGenericOgImage } = await import('@/features/og/card')

            return (
              (await renderGenericOgImage(request.url)) ??
              new Response('OG image rendering failed', { status: 500 })
            )
          },
        )
      },
    },
  },
})
