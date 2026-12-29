// Part of pnpm verify doctor, never run on its own: the home page renders the Explorer with its
// hero search and no uncaught page error.
export const meta = {
  title: 'Doctor: home page loads with the hero search',
  failOnPageError: true,
}

export default async function doctorSmoke({ page, expect, step, baseURL }) {
  await step('open home', async () => {
    await page.goto(`${baseURL}/`)
    await expect(page).toHaveTitle(/ENS Explorer App$/)
    await expect(
      page.getByRole('combobox', {
        name: 'Search for a name, wallet, or contract',
      }),
    ).toBeVisible()
  })
}
