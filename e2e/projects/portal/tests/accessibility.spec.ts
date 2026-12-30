/**
 * Heading order and landmark structure of the Explorer's main pages: the home
 * page, a free name's registration page and a registered name's page. Both
 * show only on the rendered page, so axe checks them here rather than a lint
 * rule on the source.
 */

import { expect, test } from '../../../fixtures/playwright.portal.fixture.js'
import {
  EXPLORER_NAME_KNOWN_FAULTS,
  EXPLORER_REGISTRATION_KNOWN_FAULTS,
  findChangedFaults,
  findHeadingAndLandmarkViolations,
} from '../../../helpers/accessibility.js'

const PORTAL_APP_URL = process.env.PORTAL_APP_URL ?? 'http://localhost:3001'

test.describe('Explorer heading order and landmarks', () => {
  test('the home page', { tag: ['@smoke'] }, async ({ page }) => {
    await page.goto(`${PORTAL_APP_URL}/`)
    await expect(page.getByText('Explore the source of truth')).toBeVisible({
      timeout: 30_000,
    })

    expect(await findHeadingAndLandmarkViolations(page)).toEqual([])
  })

  test('the registration page of a free name', {
    tag: ['@smoke'],
  }, async ({ page }) => {
    const name = `axe-free-${Date.now().toString(36)}.eth`
    await page.goto(`${PORTAL_APP_URL}/register?name=${name}`)
    await expect(page.getByText(name).first()).toBeVisible({ timeout: 30_000 })

    expect(
      await findChangedFaults(
        page,
        'the registration page of a free name',
        EXPLORER_REGISTRATION_KNOWN_FAULTS,
      ),
    ).toEqual([])
  })

  test('the page of a registered name', {
    tag: ['@smoke'],
  }, async ({ page, makeName }) => {
    const name = await makeName({ label: 'axe-name', owner: 'user' })
    await page.goto(`${PORTAL_APP_URL}/${name}`)
    // The sidebar shows the name before the main content does.
    await expect(
      page.getByRole('heading', { level: 1, name, exact: true }),
    ).toBeVisible({ timeout: 60_000 })

    expect(
      await findChangedFaults(
        page,
        'the page of a registered name',
        EXPLORER_NAME_KNOWN_FAULTS,
      ),
    ).toEqual([])
  })
})
