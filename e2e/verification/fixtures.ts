import { test } from '@playwright/test'

export { expect, test } from '@playwright/test'

// Keep fixture-only checks independent of Sepolia, analytics and third-party APIs.
export const localTest = test.extend({
  page: async ({ page, baseURL }, use) => {
    await page.context().route('**/*', (route) => {
      const url = new URL(route.request().url())
      return url.origin === baseURL
        ? route.continue()
        : route.abort('blockedbyclient')
    })
    await page.context().routeWebSocket(
      (url) => url.origin !== baseURL?.replace('http:', 'ws:'),
      (socket) => socket.close(),
    )
    await use(page)
  },
})
