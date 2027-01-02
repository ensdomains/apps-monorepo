import { expect, test } from '../fixtures.ts'

test('normalizes the name and updates the registration duration before connection', async ({
  page,
}) => {
  const name = `VerifyMgr${Date.now()}.eth`
  await page.goto(`/register/${name}`, { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL(`/register/${name.toLowerCase()}`)
  await expect(
    page.getByRole('heading', { level: 1, name: name.toLowerCase() }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: /connect to register/i }),
  ).toBeVisible()
  for (const [plan, years] of [
    ['Long-term identity', 6],
    ['Committed', 3],
    ['Starter', 1],
  ] as const) {
    const option = page.getByRole('button', { name: new RegExp(plan) })
    await option.click()
    await expect(option).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('main')).toContainText(
      new RegExp(`Registering for\\s*${years} year`),
    )
  }
})

test('registered names redirect to their profile', async ({ page }) => {
  await page.goto('/register/vitalik.eth', { waitUntil: 'domcontentloaded' })
  await expect(page).toHaveURL('/vitalik.eth')
  await expect(
    page.getByRole('button', { name: 'Share profile' }),
  ).toBeVisible()
})

for (const [name, reason, action] of [
  ['ab.eth', /is too short to register/, /Return to Dashboard/],
  ['foo.com', /uses an unsupported TLD/, /Supported TLD documentation/],
  ['a.verifymgr9999999998.eth', /Subnames are not supported/, /Try again/],
] as const) {
  test(`explains why ${name} cannot be registered`, async ({ page }) => {
    await page.goto(`/register/${name}`, { waitUntil: 'domcontentloaded' })
    await expect(page).toHaveURL(
      name === 'ab.eth' ? '/ab.eth' : `/register/${name}`,
    )
    await expect(page.getByText(reason)).toBeVisible()
    await expect(
      page.getByRole(name.startsWith('a.') ? 'button' : 'link', {
        name: action,
      }),
    ).toBeVisible()
  })
}
