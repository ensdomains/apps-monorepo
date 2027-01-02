import { expect, test } from '../fixtures.ts'
import { openTab } from './navigation.ts'

test('filter subnames and open a child overview', async ({
  page,
  isMobile,
}) => {
  await openTab(page, isMobile, 'subnames')
  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { level: 1 })).toContainText(
    /Subnames\s*\([1-9]\d*\)/,
  )
  const name = 'testing.gregskril.eth'
  const child = main
    .getByRole('link', { name, exact: true })
    .filter({ visible: true })
  await expect(child).toBeVisible()
  await expect(
    main.getByRole('link', { name: 'Wallet Address' }).first(),
  ).toHaveAttribute('href', /^\/addr\/0x[\da-f]{40}$/i)
  const input = main.getByRole('textbox', { name: 'Search...' })
  await input.fill('testing')
  await expect(child).toBeVisible()
  await input.fill('zz-no-such-subname')
  await expect(child).toBeHidden()
  await expect(
    main.getByText('No subnames found.').filter({ visible: true }),
  ).toBeVisible()
  await input.clear()
  await child.click()
  await expect(page).toHaveURL(`/${name}`)
  await expect(main.getByRole('heading', { name, level: 1 })).toBeVisible()
  await expect(
    main.getByRole('link', { name: 'gregskril.eth', exact: true }).first(),
  ).toHaveAttribute('href', '/gregskril.eth')
})

test('a childless name shows the empty state', async ({ page }) => {
  await page.goto('/alice.eth/subnames')
  await expect(
    page.getByRole('heading', { name: 'No subnames yet' }),
  ).toBeVisible()
})
