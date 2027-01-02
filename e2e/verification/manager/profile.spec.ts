import { expect, localTest, test } from '../fixtures.ts'

localTest(
  'fixture renders the profile sections without horizontal overflow',
  async ({ page }) => {
    // Material Symbols render as overflowing text until the icon font loads.
    await page.route(
      /^https:\/\/fonts\.(googleapis\.com|gstatic\.com|ens\.dev)\//,
      (route) => route.continue(),
    )
    await page.goto('/debug.example')
    await expect(
      page.getByRole('heading', { level: 1, name: 'debug.example' }),
    ).toBeVisible()
    for (const name of ['About', 'Contact', 'Addresses', 'Social']) {
      await expect(
        page.getByRole('heading', { name, exact: true }),
      ).toBeVisible()
    }
    const overflow = await page.evaluate(async () => {
      await document.fonts.ready
      const { scrollWidth, clientWidth } = document.documentElement
      return scrollWidth - clientWidth
    })
    expect(overflow).toBeLessThanOrEqual(0)
  },
)

localTest(
  'legacy profile links redirect to the canonical route',
  async ({ page }) => {
    await page.goto('/p/debug.example')
    await expect(page).toHaveURL('/debug.example')
    await expect(
      page.getByRole('button', { name: 'Share profile' }),
    ).toBeVisible()
  },
)

test('a registered name shows its owner, dates and visitor actions', async ({
  page,
}) => {
  await page.goto('/vitalik.eth')
  // The loading screen already shows the name. Wait for the loaded profile.
  await expect(
    page.getByRole('button', { name: 'Share profile' }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { level: 1, name: 'vitalik.eth' }),
  ).toBeVisible()
  await expect(page.locator('main a[href^="/0x"]')).toHaveAttribute(
    'href',
    /^\/0x[\da-f]{40}$/i,
  )
  for (const label of ['Registered', 'Expires']) {
    await expect(page.getByText(label, { exact: true })).toBeVisible()
  }
  await expect(page.getByRole('heading', { name: 'Addresses' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add favorite' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Explore' })).toHaveAttribute(
    'href',
    'https://sepolia.explorer.ens.domains/vitalik.eth',
  )
  await expect(
    page.getByRole('button', { name: 'Renew', exact: true }),
  ).toBeVisible()
})

test('an address profile shows a searchable names list', async ({ page }) => {
  await page.goto('/0x0000000000000000000000000000000000000001')
  await expect(
    page.getByRole('heading', { name: 'Names', exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('textbox', { name: 'Search names' }),
  ).toBeEditable()
})
