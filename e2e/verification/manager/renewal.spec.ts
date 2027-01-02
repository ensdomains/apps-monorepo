import { expect, test } from '../fixtures.ts'

test('routes an ENSv1 name to visitor renewal', async ({ page }) => {
  await page.goto('/renew/vitalik.eth', { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL('/renew-v1/vitalik.eth')
  await expect(page.getByText('ENSv1 only')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'vitalik.eth' })).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Connect to renew' }),
  ).toBeVisible()
  await expect(page.locator('main')).toContainText(/Renewing for\s*1 year/)
  for (const name of [/Starter/, /Committed/, /Long-term identity/]) {
    await expect(page.getByRole('button', { name })).toBeVisible()
  }
})

test('routes an available name to registration', async ({ page }) => {
  const name = `verifymgr${Date.now()}.eth`
  await page.goto(`/renew/${name}`, { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL(`/register/${name}`)
  await expect(
    page.getByRole('button', { name: /connect to register/i }),
  ).toBeVisible()
})

test('explains renewal refusal and links back to the profile', async ({
  page,
}) => {
  await page.goto('/renew/foo.com', { waitUntil: 'domcontentloaded' })
  await expect(
    page.getByRole('heading', { name: /can.t be renewed here/ }),
  ).toBeVisible()
  await expect(page.getByText(/Only .eth names are supported/)).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Back to profile' }),
  ).toHaveAttribute('href', '/foo.com')
})
