import { expect, test } from '@playwright/test'

test('landing search accepts a name', async ({ page, baseURL }) => {
  // This check needs only the app. No wallet, external API, analytics or support requests.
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
  await page.goto('/')
  const isManager = process.env.VERIFY_APP === 'manager'
  const input = isManager
    ? page.getByPlaceholder('.eth')
    : page.getByRole('combobox', {
        name: 'Search for a name, wallet, or contract',
      })
  await expect(input).toBeEditable()
  if (isManager) {
    await expect
      .poll(() =>
        input.evaluate((node) =>
          Object.keys(node).some((key) => key.startsWith('__reactProps')),
        ),
      )
      .toBe(true)
  }
  await input.fill('example.eth')
  await expect(input).toHaveValue('example.eth')
})
