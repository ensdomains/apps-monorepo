// Launch warm-up, internal to `pnpm verify manager start`: loads the landing page once
// so Vite's dependency optimiser settles. Not a drive script; never drive it.
export default async ({ page, step, expect, hydrated }) => {
  await step('landing input is visible, enabled and hydrated', async () => {
    await page.goto('/')
    const input = page.getByPlaceholder('.eth')
    await expect(input).toBeVisible({ timeout: 150_000 })
    await expect(input).toBeEnabled({ timeout: 150_000 })
    await hydrated(input, { timeout: 150_000 })
  })
}
