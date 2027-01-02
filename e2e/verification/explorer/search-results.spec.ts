import { expect, test } from '../fixtures.ts'
import { ADDRESS } from './navigation.ts'

test('home search distinguishes short, available and registered names', async ({
  page,
}) => {
  await page.goto('/')
  const input = page.getByRole('combobox', {
    name: 'Search for a name, wallet, or contract',
  })
  await input.fill('ab')
  await expect(page.getByText('Names are at least 3 characters')).toBeVisible()
  const label = `verify${Date.now()}`
  await input.fill(label)
  const option = page
    .getByRole('option')
    .filter({ hasText: 'Available to register' })
  await expect(
    option.getByRole('link', { name: 'Register' }).first(),
  ).toHaveAttribute('href', `/register?name=${label}.eth`)
  await input.fill('gregskril.eth')
  const result = page.getByRole('option', { name: /gregskril\.eth/ }).first()
  await expect(result).toContainText('View ENS name details')
  await result.click()
  await expect(page).toHaveURL('/gregskril.eth')
  await expect(
    page.getByRole('heading', { level: 1, name: 'gregskril.eth' }),
  ).toBeVisible()
})

test('Enter opens an address result', async ({ page }) => {
  await page.goto('/')
  const input = page.getByRole('combobox', {
    name: 'Search for a name, wallet, or contract',
  })
  await input.fill(ADDRESS)
  await expect(page.getByRole('option').first()).toContainText(
    'View address details',
  )
  await input.press('Enter')
  await expect(page).toHaveURL(`/addr/${ADDRESS}`)
  await expect(page.getByRole('heading', { level: 1 })).toContainText(ADDRESS)
})

test('search from the sidebar and desktop keyboard dialog', async ({
  page,
  isMobile,
}) => {
  await page.goto('/gregskril.eth')
  await expect(
    page.getByRole('heading', { level: 1, name: 'gregskril.eth' }),
  ).toBeVisible()
  if (isMobile)
    await page.getByRole('button', { name: 'Open navigation' }).click()
  await page.getByRole('combobox', { name: 'Search...' }).fill('nick.eth')
  await page
    .getByRole('option')
    .filter({ hasText: 'View ENS name details' })
    .first()
    .click()
  await expect(page).toHaveURL('/nick.eth')
  if (isMobile) {
    await expect(
      page.getByRole('dialog', { name: 'Sidebar' }),
      'Selecting a result should close the mobile sidebar',
    ).toBeHidden()
  }
  await expect(
    page.getByRole('heading', { level: 1, name: 'nick.eth' }),
  ).toBeVisible()
  if (isMobile) return
  await page.keyboard.press('ControlOrMeta+k')
  const dialog = page.getByRole('dialog', { name: 'Search' })
  await dialog.getByRole('combobox').fill('gregskril.eth')
  await dialog
    .getByRole('option')
    .filter({ hasText: 'View ENS name details' })
    .first()
    .click()
  await expect(page).toHaveURL('/gregskril.eth')
})
