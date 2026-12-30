// Discovery tool, driven with pnpm verify drive <session> <this file> --path </url/path>: opens the
// page, waits for it to settle, and saves its screenshot and ARIA snapshot
// (steps/01-open-<path>.png and .aria.yml). Read the .aria.yml to choose roles and accessible
// names for your own script. Proves nothing about the page.
export const meta = {
  title: 'Screenshot and ARIA snapshot of one page',
}

const LOADING = /^(Loading\b.*|Surfacing everything you need\.)$/

export default async function snapshot({
  page,
  expect,
  step,
  note,
  baseURL,
  path,
}) {
  if (!path) {
    throw new Error(
      'snapshot.mjs needs --path </url/path>, for example --path /tld/eth',
    )
  }
  await step(`open ${path}`, async () => {
    await page.goto(`${baseURL}${path}`)
    await page
      .waitForLoadState('networkidle', { timeout: 15_000 })
      .catch(() => note('the network did not go idle within 15 s'))
    await expect(page.getByText(LOADING).filter({ visible: true }))
      .toHaveCount(0, { timeout: 15_000 })
      .catch(() => note('a loading message was still visible after 15 s'))
    note(`title: ${await page.title()}`)
    const h1 = page.getByRole('heading', { level: 1 }).filter({ visible: true })
    note(`h1: ${(await h1.count()) ? await h1.first().innerText() : 'none'}`)
    note(`final URL: ${page.url()}`)
  })
}
