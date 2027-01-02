import type { Page } from '@playwright/test'
import { getAddress, keccak256, slice, toHex } from 'viem'
import { expect } from '../fixtures.ts'

// A stable synthetic address for visitor checks that need no owned names.
export const ADDRESS = getAddress(
  slice(keccak256(toHex('explorer visitor')), 12),
)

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
