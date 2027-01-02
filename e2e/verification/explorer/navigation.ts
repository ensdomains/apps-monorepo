import type { Page } from '@playwright/test'
import { expect } from '../fixtures.ts'

export const ADDRESS = '0x179A862703a4adfb29896552DF9e307980D19285'

export async function openTab(
  page: Page,
  isMobile: boolean,
  tab: 'records' | 'subnames',
) {
  await page.goto('/gregskril.eth')
  const link = isMobile
    ? page.getByRole('main').getByRole('link', {
        name: tab === 'records' ? /Records set \d+/ : /Subnames \d+/,
      })
    : page
        .getByRole('listitem')
        .getByRole('link', { name: new RegExp(`(^|\\s)${tab}$`, 'i') })
  await link.click()
  await expect(page).toHaveURL(`/gregskril.eth/${tab}`)
}
