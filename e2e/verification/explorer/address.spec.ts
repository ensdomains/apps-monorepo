import { expect, test } from '../fixtures.ts'
import { ADDRESS } from './navigation.ts'

test('open the owner badge, navigate to Names and filter the list', async ({
  page,
  isMobile,
}) => {
  await page.goto('/gregskril.eth')
  const main = page.getByRole('main')
  const chip = main.getByRole('link', { name: 'Wallet Address' }).first()
  await expect(chip).toHaveAttribute('href', /^\/addr\/0x[\da-f]{40}$/i)
  const path = await chip.getAttribute('href')
  if (!path) throw Error('Missing owner link')
  const badge = main
    .locator('[data-entity-chips]')
    .filter({ has: page.getByRole('link', { name: 'Wallet Address' }) })
    .first()
    .locator('..')
  if (isMobile) await badge.tap()
  else await badge.hover()
  await chip.click()
  await expect(page).toHaveURL(path)
  await expect(main.getByRole('heading', { level: 1 })).toContainText(
    path.slice('/addr/'.length),
  )
  await expect(
    main.getByRole('heading', { name: 'Names', level: 2 }),
  ).toBeVisible()
  await expect(main.getByRole('link', { name: /\.eth$/ }).first()).toBeVisible()
  if (isMobile)
    await page.getByRole('button', { name: 'Open navigation' }).click()
  const nav = isMobile
    ? page.getByRole('dialog', { name: 'Sidebar' })
    : page.getByRole('listitem')
  await nav.getByRole('link', { name: 'Names', exact: true }).click()
  await expect(page).toHaveURL(`${path}/names`)
  const heading = main.getByRole('heading', { level: 1 })
  await expect(heading).toContainText(/Names\s*\([1-9]\d*\)/)
  const name = main
    .getByRole('link', { name: 'gregskril.eth', exact: true })
    .filter({ visible: true })
  await expect(name).toBeVisible()
  await main.getByRole('textbox', { name: 'Search names...' }).fill('gregskril')
  await expect(heading).toContainText(/matching/)
  await expect(name).toBeVisible()
  await expect(
    main.getByRole('link', { name: 'test.eth', exact: true }),
  ).toBeHidden()
})

test('an address without names shows the empty state', async ({ page }) => {
  await page.goto(`/addr/${ADDRESS}/names`)
  await expect(
    page.getByRole('heading', { name: 'No names yet' }),
  ).toBeVisible()
})
