import { expect, hydrated, localTest as test } from './fixtures.ts'

test('landing search accepts a name', async ({ page }) => {
  await page.goto('/')
  const isManager = process.env.VERIFY_APP === 'manager'
  const input = isManager
    ? page.getByPlaceholder('.eth')
    : page.getByRole('combobox', {
        name: 'Search for a name, wallet, or contract',
      })
  await expect(input).toBeEditable()
  if (isManager) await hydrated(input)
  await input.fill('example.eth')
  await expect(input).toHaveValue('example.eth')
})
