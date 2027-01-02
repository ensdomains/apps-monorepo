import { test as base, expect, type Locator } from '@playwright/test'
import { isThirdParty } from '../../.agents/verify/network.ts'

export { expect }

export const test = base.extend({
  context: async ({ context }, use) => {
    if (process.env.VERIFY_APP === 'explorer') {
      await context.route(isThirdParty, (route) =>
        route.abort('blockedbyclient'),
      )
      await context.routeWebSocket(isThirdParty, (socket) => socket.close())
    }
    await use(context)
  },
})

export async function hydrated(input: Locator) {
  await expect
    .poll(() =>
      input.evaluate((node) =>
        Object.keys(node).some((key) => key.startsWith('__reactProps')),
      ),
    )
    .toBe(true)
}

// Keep fixture-only checks independent of Sepolia, analytics and third-party APIs.
export const localTest = base.extend({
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
