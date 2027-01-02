import { expect, hydrated, test } from '../fixtures.ts'

test('landing results lead to registration or a registered profile', async ({
  page,
}) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: 'Find your name' }),
  ).toBeVisible()
  const input = page.getByPlaceholder('.eth')
  await hydrated(input)
  const label = `verifymgr${Date.now()}`
  await input.fill(label)
  const path = `/register/${label}.eth`
  await page.locator(`a[href="${path}"]`).click()
  await expect(page).toHaveURL(path)
  await expect(
    page.getByRole('button', { name: /connect to register/i }),
  ).toBeVisible()
  await page.goBack()
  await hydrated(input)
  await input.fill('vitalik')
  const registered = page.locator('a[href="/vitalik.eth"]')
  await expect(registered).toContainText('Registered')
  await registered.click()
  await expect(page).toHaveURL('/vitalik.eth')
  await expect(
    page.getByRole('button', { name: 'Share profile' }),
  ).toBeVisible()
})

test('header search clears results and closes the mobile panel', async ({
  page,
  isMobile,
}) => {
  await page.goto('/debug.example')
  const input = page.getByRole('textbox', {
    name: 'Search for a name or address',
  })
  if (isMobile)
    await page.getByRole('button', { name: 'Search', exact: true }).click()
  await hydrated(input)
  await input.fill('vitalik')
  const result = page.locator('a[href="/vitalik.eth"]')
  await expect(result).toBeVisible()
  await page.getByRole('button', { name: 'Clear search' }).click()
  await expect(result).toBeHidden()
  if (isMobile) await expect(input).toBeHidden()
  else {
    await expect(input).toBeVisible()
    await expect(input).toHaveValue('')
  }
})
