import { expect, test } from '../fixtures.ts'
import { openTab } from './navigation.ts'

test('record count, filtering and details agree with the table', async ({
  page,
  isMobile,
}) => {
  await openTab(page, isMobile, 'records')
  await expect(page).toHaveTitle('gregskril.eth > records — ENS Explorer App')
  const main = page.getByRole('main')
  const heading = main.getByRole('heading', { level: 1 })
  await expect(heading).toContainText(/Records\s*\([1-9]\d*\)/)
  const count = Number((await heading.innerText()).match(/\((\d+)\)/)?.[1])
  const rows = main
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: 'More' }) })
  await expect(rows).toHaveCount(count)
  await expect(main.getByRole('row', { name: /^address 60 /i })).toContainText(
    /0x[\da-f]{40}/i,
  )
  const avatar = main.getByRole('row', { name: /^text avatar /i })
  await expect(avatar).toContainText(/https?:\/\//)
  const url = (await avatar.innerText()).match(/https?:\/\/\S+/)?.[0]
  if (!url) throw Error('Missing avatar URL')
  const input = main.getByRole('textbox', { name: 'Search records...' })
  await input.fill('avatar')
  await expect(rows).toHaveCount(1)
  await expect(avatar).toContainText(url)
  await input.fill('zz-no-such-record')
  await expect(rows).toHaveCount(0)
  await expect(main.getByText('No results.')).toBeVisible()
  await input.clear()
  await expect(rows).toHaveCount(count)
  await avatar.getByRole('button', { name: 'More' }).click()
  const details = page.getByRole('dialog', { name: /text record/i })
  await expect(details).toContainText('avatar')
  await expect(details).toContainText(url)
})
