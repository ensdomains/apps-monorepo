/**
 * Heading order and landmark structure of the Manager's main pages: the home
 * page, a free name's registration page and a registered name's profile. Both
 * show only on the rendered page, so axe checks them here rather than a lint
 * rule on the source.
 */

import { expect, test } from '../../../fixtures/playwright.manager.fixture.js'
import { findHeadingAndLandmarkViolations } from '../../../helpers/accessibility.js'

const MANAGER_APP_URL = process.env.MANAGER_APP_URL ?? 'http://localhost:3000'

test.describe('Manager heading order and landmarks', () => {
  test('the home page', { tag: ['@smoke'] }, async ({ page }) => {
    await page.goto(MANAGER_APP_URL)
    await expect(page.getByText('Find your')).toBeVisible({ timeout: 30_000 })

    expect(await findHeadingAndLandmarkViolations(page)).toEqual([])
  })

  test('the registration page of a free name', {
    tag: ['@smoke'],
  }, async ({ page }) => {
    const label = `axe${Date.now().toString(36)}`
    await page.goto(`${MANAGER_APP_URL}/register/${label}`)
    await expect(
      page.getByRole('button', { name: /connect to register/i }),
    ).toBeVisible({ timeout: 30_000 })

    expect(await findHeadingAndLandmarkViolations(page)).toEqual([])
  })

  test('the profile of a registered name', {
    tag: ['@smoke'],
  }, async ({ page, makeV2Name }) => {
    const name = await makeV2Name({ label: 'axe-profile' })
    await page.goto(`${MANAGER_APP_URL}/${name}`)
    await expect(page.getByText(name).first()).toBeVisible({ timeout: 60_000 })

    expect(await findHeadingAndLandmarkViolations(page)).toEqual([])
  })
})
