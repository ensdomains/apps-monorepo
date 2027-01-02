import { expect, test } from '../fixtures.ts'

test('ENSv1 overview shows metadata, counters and recent history', async ({
  page,
}) => {
  await page.goto('/gregskril.eth')
  const main = page.getByRole('main')
  await expect(
    main.getByRole('heading', { level: 1, name: 'gregskril.eth' }),
  ).toBeVisible()
  await expect(page).toHaveTitle('gregskril.eth — ENS Explorer App')
  await expect(
    main.getByRole('button', { name: 'Copy gregskril.eth' }).first(),
  ).toBeVisible()
  for (const label of [
    'Expires',
    'Registered',
    'Owner',
    'Parent',
    'Resolver',
    'Protocol',
    'ENSv1',
    'Name Wrapper',
  ]) {
    await expect(
      main.getByText(label, { exact: true }).filter({ visible: true }),
    ).toBeVisible()
  }
  await expect(main.getByText(/^(Wrapped|Unwrapped)$/)).toBeVisible()
  await expect(
    main.getByRole('link', { name: 'Wallet Address' }),
  ).toHaveAttribute('href', /^\/addr\/0x[\da-f]{40}$/i)
  await expect(
    main.getByRole('link', { name: /Records set \d+/ }),
  ).toHaveAttribute('href', '/gregskril.eth/records')
  await expect(
    main.getByRole('link', { name: /Subnames \d+/ }),
  ).toHaveAttribute('href', '/gregskril.eth/subnames')
  await expect(
    main.getByRole('heading', { name: 'Recent History' }),
  ).toBeVisible()
  await expect(
    main.getByRole('link', { name: 'Full history', exact: true }),
  ).toHaveAttribute('href', '/gregskril.eth/history')
  await expect(
    main.getByRole('button', { name: /registered Name/ }).first(),
  ).toBeVisible()
})

test('ENSv2 overview links to its subregistry and roles', async ({ page }) => {
  await page.goto('/jooooe.eth')
  const main = page.getByRole('main')
  await expect(
    main.getByRole('heading', { level: 1, name: 'jooooe.eth' }),
  ).toBeVisible()
  await expect(main.getByText('ENSv2', { exact: true })).toBeVisible()
  const subregistry = main.getByText('Subregistry', { exact: true })
  await expect(subregistry).toBeVisible()
  await expect(
    subregistry.locator('../..').getByRole('link', { name: 'Hub Registry' }),
  ).toHaveAttribute('href', /^\/registry\/0x[\da-f]{40}$/i)
  await expect(
    main.getByRole('link', { name: /Role holders \d+/ }),
  ).toHaveAttribute('href', '/jooooe.eth/roles')
})

function rpcError(call: unknown) {
  if (!call || typeof call !== 'object' || !('id' in call))
    throw Error('Expected an RPC request')
  return {
    jsonrpc: '2.0',
    id: call.id,
    error: { code: -32602, message: 'Invalid parameters' },
  }
}

test('a failed owner lookup does not report a missing subname', async ({
  page,
}) => {
  let hasBlockedCall = false
  await page.route('**/*', (route) => {
    const request = route.request()
    if (
      request.method() === 'POST' &&
      request.postData()?.includes('"eth_call"')
    ) {
      hasBlockedCall = true
      const calls: unknown = request.postDataJSON()
      return route.fulfill({
        json: Array.isArray(calls) ? calls.map(rpcError) : rpcError(calls),
      })
    }
    return route.fallback()
  })
  await page.goto('/zz-verify-missing.gregskril.eth')
  await expect(
    page.getByRole('heading', { name: 'Error loading page' }),
  ).toBeVisible()
  expect(hasBlockedCall).toBe(true)
  await expect(
    page.getByRole('heading', { name: 'Name not found' }),
  ).toBeHidden()
})

test('a missing subname shows the requested name', async ({ page }) => {
  await page.goto('/zz-verify-missing.gregskril.eth')
  await expect(
    page.getByRole('heading', { name: 'Name not found' }),
  ).toBeVisible()
  await expect(
    page.getByText('zz-verify-missing.gregskril.eth does not exist.'),
  ).toBeVisible()
})

test('an available name links to registration', async ({ page }) => {
  const name = 'zz-verify-nonexistent-8f3a2c91.eth'
  await page.goto(`/${name}`)
  await expect(
    page.getByRole('heading', { name: `${name} is available!` }),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Register', exact: true }),
  ).toHaveAttribute('href', `/register?name=${name}`)
})
