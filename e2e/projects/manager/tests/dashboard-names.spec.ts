import type { Page } from '@playwright/test'
import { expect, test } from '../../../fixtures/playwright.manager.fixture.js'
import { isRealBigname } from '../../../helpers/bigname-sync.js'
import { waitForIndexedName } from '../../../helpers/indexer-sync.js'
import type { MockDomain } from '../../../helpers/mock-bigname.js'
import { readNameRoles } from '../../../helpers/role-assertions.js'
import { hcaOf } from '../../../helpers/v2-reads.js'

const MANAGER_APP_URL = process.env.MANAGER_APP_URL ?? 'http://localhost:3000'
const PORTAL_APP_URL = process.env.PORTAL_APP_URL ?? 'http://localhost:3001'
const DAY = 24 * 60 * 60

// Names here exist only in the bigname mock: these tests cover how the
// manager reads bigname, not the chain. Each test searches for its own prefix,
// so names other tests added to the shared mock never show up.
const uniquePrefix = (tag: string) => `${tag}${Date.now().toString(36)}`
const nowSeconds = () => Math.floor(Date.now() / 1000)

type MockBigname = {
  readonly addName: (domain: MockDomain) => void
}
const added: string[] = []
const addName = (mockBigname: MockBigname, domain: MockDomain) => {
  mockBigname.addName(domain)
  added.push(domain.name)
}

const openDashboard = async (page: Page, search: string) => {
  await page.goto(`${MANAGER_APP_URL}/dashboard`)
  await page.waitForLoadState('networkidle')
  await page.getByPlaceholder('Search my names').fill(search)
}

// More than one bigname read (50 rows), so the last page needs the cursor.
const NAME_COUNT = 55
const LAST_PAGE = 11
// The dashboard pages 25 names; someone else's profile still pages five.
const DASHBOARD_PAGE_SIZE = 25
const DASHBOARD_LAST_PAGE = 3
const numberedNames = (prefix: string) =>
  Array.from(
    { length: NAME_COUNT },
    (_, index) => `${prefix}${String(index).padStart(2, '0')}.eth`,
  )

/** The page's rows, in order, are exactly these names. */
const expectRows = async (
  page: Page,
  prefix: string,
  names: readonly string[],
) => {
  const rows = page
    .getByText(new RegExp(`^${prefix}\\d+\\.eth$`))
    .filter({ visible: true })
  await expect
    .poll(
      async () => {
        const texts = await rows.allTextContents()
        // A row can render its name more than once for different screen sizes.
        return texts.filter((text, index) => text !== texts[index - 1])
      },
      { timeout: 20_000 },
    )
    .toEqual(names)
}

const expectListed = async (
  page: Page,
  shown: readonly string[],
  hidden: readonly string[] = [],
) => {
  // A row can render its name more than once for different screen sizes.
  const visible = (name: string) =>
    page.getByText(name, { exact: true }).filter({ visible: true })
  for (const name of shown) {
    await expect(visible(name).first()).toBeVisible({ timeout: 20_000 })
  }
  for (const name of hidden) {
    await expect(visible(name)).toHaveCount(0)
  }
}

test.describe('Names read from bigname', () => {
  test.beforeEach(({ mockBigname }) => {
    test.skip(!mockBigname.enabled, 'Names here exist only in the mock')
  })

  // The mock is shared by every test in a worker; later tests must not see
  // these names on their dashboard.
  test.afterEach(({ mockBigname }) => {
    for (const name of added.splice(0)) mockBigname.removeName(name)
  })

  test('the dashboard pages and sorts the names bigname lists', {
    tag: ['@smoke'],
  }, async ({ connectedPage: page, mockBigname, accounts }) => {
    const prefix = uniquePrefix('pg')
    const names = numberedNames(prefix)
    // The later the name, the sooner it expires.
    names.forEach((name, index) => {
      addName(mockBigname, {
        name,
        owner: accounts.getAddress('user'),
        expiryDate: nowSeconds() + (600 - index * 5) * DAY,
      })
    })

    await openDashboard(page, prefix)
    await expectRows(page, prefix, names.slice(0, DASHBOARD_PAGE_SIZE))

    await page
      .getByRole('button', { name: `Go to page ${DASHBOARD_LAST_PAGE}` })
      .click()
    await expectRows(page, prefix, names.slice(50))

    await page.getByRole('button', { name: /^Sort by/ }).click()
    await page.getByRole('menuitemradio', { name: 'Expiry Date' }).click()
    // Sorting returns to the first page, soonest expiry first.
    await expectRows(page, prefix, names.slice(-DASHBOARD_PAGE_SIZE).reverse())
  })

  test('the version chips list only ENSv1 or only ENSv2 names', {
    tag: ['@smoke'],
  }, async ({ connectedPage: page, mockBigname, accounts }) => {
    const prefix = uniquePrefix('ver')
    const v1Name = `${prefix}one.eth`
    const v2Name = `${prefix}two.eth`
    const owner = accounts.getAddress('user')
    addName(mockBigname, { name: v1Name, owner, protocol: 'v1' })
    addName(mockBigname, { name: v2Name, owner })

    await openDashboard(page, prefix)
    await expectListed(page, [v1Name, v2Name])

    await page.getByRole('button', { name: /^V1/ }).click()
    await expectListed(page, [v1Name], [v2Name])

    await page.getByRole('button', { name: /^V2/ }).click()
    await expectListed(page, [v2Name], [v1Name])

    // Clicking the active chip lists both again.
    await page.getByRole('button', { name: /^V2/ }).click()
    await expectListed(page, [v1Name, v2Name])
  })

  test('the dashboard keeps an ENSv2 name in grace', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const prefix = uniquePrefix('grace')
    const lapsed = `${prefix}lapsed.eth`
    const held = `${prefix}held.eth`
    const owner = accounts.getAddress('user')
    addName(mockBigname, {
      name: lapsed,
      owner,
      expiryDate: nowSeconds() - 3 * DAY,
    })
    addName(mockBigname, { name: held, owner })

    await openDashboard(page, prefix)
    await expectListed(page, [held, lapsed])
  })

  test('the grace banner names the ENSv2 name that expired first, with its grace end and a Renew link', {
    tag: ['@scenario:B7', '@scenario:B6'],
  }, async ({ connectedPage: page, mockBigname, accounts }) => {
    const prefix = uniquePrefix('graceb')
    const owner = accounts.getAddress('user')
    const first = `${prefix}first.eth`
    const second = `${prefix}second.eth`
    const active = `${prefix}active.eth`
    const v1 = `${prefix}vone.eth`
    const firstExpiry = nowSeconds() - 10 * DAY
    addName(mockBigname, {
      name: second,
      owner,
      expiryDate: nowSeconds() - 3 * DAY,
    })
    addName(mockBigname, { name: first, owner, expiryDate: firstExpiry })
    addName(mockBigname, { name: active, owner })
    // An ENSv1 name in grace that expired even earlier: the dashboard banner
    // renews ENSv2 names only, so it must not win.
    addName(mockBigname, {
      name: v1,
      owner,
      expiryDate: nowSeconds() - 20 * DAY,
      protocol: 'v1',
    })

    await openDashboard(page, prefix)
    await expectListed(page, [first, second, active, v1])

    // One banner, for the name that expired first.
    await expect(page.getByText('One of your names expired.')).toBeVisible({
      timeout: 20_000,
    })
    const renew = page.getByRole('link', { name: 'Renew', exact: true })
    await expect(renew).toHaveCount(1)
    await expect(renew).toHaveAttribute('href', `/renew/${first}`)
    const graceEnd = new Date(
      (firstExpiry + 28 * DAY) * 1000,
    ).toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    })
    await expect(
      page.getByText(/now in its 28-day grace period/),
      "the grace end is the first name's expiry + 28 days",
    ).toContainText(graceEnd.replace(/^(\w+) /, (m) => m))

    // The badge marks every name in grace — ENSv1 too (the banner skips
    // those; the badge does not) — and never an active one. A row is the
    // outermost element holding exactly one "More options" control.
    const rowOf = (name: string) =>
      page
        .getByRole('button', { name: `More options for ${name}`, exact: true })
        .locator(
          'xpath=ancestor::div[count(.//button[starts-with(@aria-label,"More options for")])=1][last()]',
        )
    for (const name of [first, second, v1])
      await expect(
        rowOf(name).getByText('Grace period').first(),
        `${name} carries the grace badge`,
      ).toBeVisible()
    await expect(rowOf(active).getByText('Grace period')).toHaveCount(0)
  })

  test('your profile splits the names you own from the ones you manage', async ({
    profileConnectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const prefix = uniquePrefix('role')
    const owned = `${prefix}own.eth`
    const managed = `${prefix}mgd.eth`
    const address = accounts.getAddress('user')
    addName(mockBigname, { name: owned, owner: address })
    addName(mockBigname, {
      name: managed,
      owner: address,
      relations: ['manager'],
    })

    await page.goto(`${MANAGER_APP_URL}/${address}`)
    await page.waitForLoadState('networkidle')
    await page.getByPlaceholder('Search names').fill(prefix)
    await expectListed(page, [owned], [managed])

    await page.getByRole('button', { name: /^Managed/ }).click()
    await expectListed(page, [managed], [owned])
  })

  test("someone else's profile pages their names, newest first", async ({
    profileConnectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const prefix = uniquePrefix('prof')
    const address = accounts.getAddress('user2')
    const names = numberedNames(prefix)
    // The later the name, the newer it is.
    names.forEach((name, index) => {
      addName(mockBigname, {
        name,
        owner: address,
        createdAt: nowSeconds() - (100 - index) * DAY,
      })
    })
    const newestFirst = [...names].reverse()

    await page.goto(`${MANAGER_APP_URL}/${address}`)
    await page.waitForLoadState('networkidle')
    await page.getByPlaceholder('Search names').fill(prefix)
    await expectRows(page, prefix, newestFirst.slice(0, 5))

    await page.getByRole('button', { name: `Go to page ${LAST_PAGE}` }).click()
    await expectRows(page, prefix, newestFirst.slice(50))
  })
})

// The unsearched list already shows these names; acting on a row before
// the searched read lands would act on a row that is about to be replaced.
const searchDashboard = async (page: Page, search: string) => {
  const searched = page.waitForResponse(
    (response) =>
      response.url().includes('/names?') &&
      new URL(response.url()).searchParams.get('q') === search,
  )
  await openDashboard(page, search)
  await searched
}

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The one dashboard or profile row for `name`, not the list around it. */
const rowOf = (page: Page, name: string, others: readonly string[] = []) => {
  const holders = page
    .locator('main div')
    .filter({ has: page.getByText(name, { exact: true }) })
  return (
    others.length > 0
      ? holders.filter({
          hasNotText: new RegExp(others.map(escapeRegExp).join('|')),
        })
      : holders
  ).first()
}

const pill = (row: ReturnType<typeof rowOf>, text: string) =>
  row.getByText(text, { exact: true })

/** The popover's roles, as `Role: grants`, in any order. */
const listedRoles = async (page: Page) => {
  const popover = page.getByRole('dialog', { name: 'Roles on this name' })
  await expect(popover).toBeVisible()
  const items = popover.getByRole('listitem')
  const texts = await items.evaluateAll((elements) =>
    elements.map((element) =>
      Array.from(element.children, (child) => child.textContent).join(': '),
    ),
  )
  return texts.toSorted()
}

// What bigname reports for an ENSv2 owner (seen on a real registration):
// `manager` included, so the no-Manager assertions cover that relation too.
const V2_OWNER_RELATIONS = ['owner', 'manager', 'role_holder'] as const

// One power is one role on Explorer: admin and user grants count apart.
const OWNER_POWERS = [
  'renew',
  'set_resolver',
  'admin_set_resolver',
  'can_transfer_admin',
]
const OWNER_ROLES = [
  'Can Transfer: Admin',
  'Renew: User',
  'Set Resolver: Admin, User',
]

// WEB-2322 (#1871). My Names labelled every ENSv2 role holder "Manager",
// ENSv1's word for the registry controller: an ENSv2 owner read Owner +
// Manager, and a wallet holding one role looked like it had full control.
// Now an ENSv2 name shows a Roles pill with Explorer's count, read apart from
// the names list (bigname `include=role_summary`), and lists each role with
// Admin, User or both on hover or tap. ENSv1 names keep Owner and Manager.
// The unit tests pin the mapping; these reach the real bigname request, the
// row rendering, the Radix popover by mouse, touch and keyboard, a role read
// that never answers, the merge of one name listed under both protocols,
// roles split between the wallet and its smart account, and the profile list
// that shares the labels. The last describe reads the local bigname instead of
// the mock, and checks the count against the chain and Explorer.
test.describe('WEB-2322: ENSv2 names show roles, not Manager', () => {
  test.beforeEach(({ mockBigname }) => {
    test.skip(!mockBigname.enabled, 'Names here exist only in the mock')
  })

  test.afterEach(({ mockBigname }) => {
    for (const name of added.splice(0)) mockBigname.removeName(name)
  })

  test('an ENSv2 owner reads Owner and its role count, an ENSv1 owner still Owner and Manager', {
    tag: ['@smoke'],
  }, async ({ connectedPage: page, mockBigname, accounts }) => {
    const prefix = uniquePrefix('r2o')
    const v2Name = `${prefix}two.eth`
    const v1Name = `${prefix}one.eth`
    const owner = accounts.getAddress('user')
    addName(mockBigname, {
      name: v2Name,
      owner,
      relations: V2_OWNER_RELATIONS,
      heldPowers: OWNER_POWERS,
    })
    addName(mockBigname, { name: v1Name, owner, protocol: 'v1' })

    await searchDashboard(page, prefix)
    await expectListed(page, [v1Name, v2Name])
    const v2Row = rowOf(page, v2Name, [v1Name])
    const v1Row = rowOf(page, v1Name, [v2Name])

    // Positive control: ENSv1's Manager still shows where it means something.
    await expect(pill(v1Row, 'Owner')).toBeVisible()
    await expect(pill(v1Row, 'Manager')).toBeVisible()

    await expect(pill(v2Row, 'Owner')).toBeVisible()
    const roles = v2Row.getByRole('button', {
      name: `${OWNER_POWERS.length} Roles`,
    })
    await expect(roles).toBeVisible({ timeout: 20_000 })
    await expect(pill(v2Row, 'Manager')).toHaveCount(0)

    await roles.hover()
    expect(await listedRoles(page)).toEqual(OWNER_ROLES)
  })

  test.describe('on a phone', () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

    // My Names lists an ENSv2 name the wallet does not own only when it can
    // write the name's records (dashboardNameVisibility.ts), which the mock
    // cannot show; the profile test below covers a role holder alone.
    test('an owner holding one role reads 1 Role, and a tap lists it', async ({
      connectedPage: page,
      mockBigname,
      accounts,
    }) => {
      const prefix = uniquePrefix('r2h')
      const name = `${prefix}one.eth`
      addName(mockBigname, {
        name,
        owner: accounts.getAddress('user'),
        relations: V2_OWNER_RELATIONS,
        heldPowers: ['set_resolver'],
      })

      await searchDashboard(page, prefix)
      await expectListed(page, [name])
      const row = rowOf(page, name)

      await expect(pill(row, 'Owner')).toBeVisible()
      const roles = row.getByRole('button', { name: '1 Role' })
      await expect(roles).toBeVisible({ timeout: 20_000 })
      await expect(pill(row, 'Manager')).toHaveCount(0)

      await roles.tap()
      expect(await listedRoles(page)).toEqual(['Set Resolver: User'])
      // The tap's click opened it; nothing after it may toggle it shut.
      await page.waitForTimeout(500)
      await expect(
        page.getByRole('dialog', { name: 'Roles on this name' }),
      ).toBeVisible()
    })
  })

  test('a role read that never answers leaves the names listed, with Roles and no count', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const prefix = uniquePrefix('r2s')
    const v2Name = `${prefix}two.eth`
    const v1Name = `${prefix}one.eth`
    const owner = accounts.getAddress('user')
    addName(mockBigname, {
      name: v2Name,
      owner,
      relations: V2_OWNER_RELATIONS,
      heldPowers: OWNER_POWERS,
    })
    addName(mockBigname, { name: v1Name, owner, protocol: 'v1' })
    // Added after the fixture's mock, so it answers these reads first.
    let roleReads = 0
    await page.route(/\/v1\/addresses\/[^?]+\/names\?.*role_summary/, () => {
      roleReads += 1
    })

    await searchDashboard(page, prefix)
    await expectListed(page, [v1Name, v2Name])
    const v2Row = rowOf(page, v2Name, [v1Name])

    await expect(pill(v2Row, 'Owner')).toBeVisible()
    await expect(pill(v2Row, 'Roles')).toBeVisible()
    await expect(pill(v2Row, 'Manager')).toHaveCount(0)
    await expect(pill(rowOf(page, v1Name, [v2Name]), 'Manager')).toBeVisible()
    // The list above rendered while the role read was still open.
    await expect.poll(() => roleReads).toBeGreaterThan(0)
    await expect(v2Row.getByRole('button', { name: /Roles?$/ })).toHaveCount(0)
  })

  test('a name held under both protocols takes roles only from its ENSv2 row', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const prefix = uniquePrefix('r2m')
    const name = `${prefix}both.eth`
    const owner = accounts.getAddress('user')
    // Migrated: still the ENSv1 owner and manager, and the ENSv2 owner.
    addName(mockBigname, { name, owner, protocol: 'v1' })
    addName(mockBigname, { name, owner, relations: ['owner'] })

    await searchDashboard(page, prefix)
    await expectListed(page, [name])
    await expect(
      page
        .getByRole('button', { name: /^More options for / })
        .filter({ visible: true }),
    ).toHaveCount(1)
    const row = rowOf(page, name)

    await expect(pill(row, 'Owner')).toBeVisible()
    await expect(pill(row, 'Manager')).toHaveCount(0)
    await expect(pill(row, 'Roles')).toHaveCount(0)
  })

  test('a hovered pill stays open on click, closes when the pointer leaves, and opens from the keyboard', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const prefix = uniquePrefix('r2k')
    const name = `${prefix}two.eth`
    addName(mockBigname, {
      name,
      owner: accounts.getAddress('user'),
      relations: V2_OWNER_RELATIONS,
      heldPowers: OWNER_POWERS,
    })

    await searchDashboard(page, prefix)
    await expectListed(page, [name])
    const roles = rowOf(page, name).getByRole('button', {
      name: `${OWNER_POWERS.length} Roles`,
    })
    await expect(roles).toBeVisible({ timeout: 20_000 })
    const popover = page.getByRole('dialog', { name: 'Roles on this name' })

    await roles.hover()
    await expect(popover).toBeVisible()
    // Hover opened it, so the click that follows must not toggle it shut.
    await roles.click()
    // Longer than the hook's 150ms close delay.
    await page.waitForTimeout(300)
    await expect(popover).toBeVisible()

    await page.mouse.move(0, 0)
    await expect(popover).toBeHidden()

    await roles.focus()
    await page.keyboard.press('Enter')
    expect(await listedRoles(page)).toEqual(OWNER_ROLES)
    await page.keyboard.press('Escape')
    await expect(popover).toBeHidden()
  })

  test('roles held by the wallet and its smart account count once each', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const prefix = uniquePrefix('r2a')
    const name = `${prefix}two.eth`
    const wallet = accounts.getAddress('user')
    // The dashboard reads the wallet and its smart account. Shared `renew`
    // counts once: 3 here, where a sum reads 4 and either address alone 2.
    addName(mockBigname, {
      name,
      owner: wallet,
      relations: V2_OWNER_RELATIONS,
      heldPowers: ['renew', 'admin_renew'],
    })
    addName(mockBigname, {
      name,
      owner: await hcaOf(wallet),
      relations: ['role_holder'],
      heldPowers: ['renew', 'set_resolver'],
    })

    await searchDashboard(page, prefix)
    await expectListed(page, [name])
    const row = rowOf(page, name)
    const roles = row.getByRole('button', { name: '3 Roles' })
    await expect(roles).toBeVisible({ timeout: 20_000 })
    await expect(pill(row, 'Manager')).toHaveCount(0)

    await roles.hover()
    expect(await listedRoles(page)).toEqual([
      'Renew: Admin, User',
      'Set Resolver: User',
    ])
  })

  test('the profile list reads Roles for ENSv2 names, owned or held, and Manager for an ENSv1 one', async ({
    profileConnectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const prefix = uniquePrefix('r2p')
    const v2Name = `${prefix}two.eth`
    const v1Name = `${prefix}one.eth`
    const heldName = `${prefix}held.eth`
    const address = accounts.getAddress('user')
    addName(mockBigname, {
      name: v2Name,
      owner: address,
      relations: V2_OWNER_RELATIONS,
      heldPowers: OWNER_POWERS,
    })
    addName(mockBigname, { name: v1Name, owner: address, protocol: 'v1' })
    addName(mockBigname, {
      name: heldName,
      owner: address,
      relations: ['role_holder'],
      heldPowers: ['set_resolver'],
    })

    await page.goto(`${MANAGER_APP_URL}/${address}`)
    await page.waitForLoadState('networkidle')
    await page.getByPlaceholder('Search names').fill(prefix)
    await expectListed(page, [v1Name, v2Name])
    const v2Row = rowOf(page, v2Name, [v1Name])
    const v1Row = rowOf(page, v1Name, [v2Name])

    await expect(pill(v1Row, 'Manager')).toBeVisible()
    await expect(pill(v2Row, 'Owner')).toBeVisible()
    await expect(pill(v2Row, 'Roles')).toBeVisible()
    await expect(pill(v2Row, 'Manager')).toHaveCount(0)

    // A role and no ownership: Managed, with neither Owner nor Manager.
    await page.getByRole('button', { name: /^Managed/ }).click()
    await expectListed(page, [heldName], [v1Name, v2Name])
    const heldRow = rowOf(page, heldName)
    await expect(pill(heldRow, 'Roles')).toBeVisible()
    await expect(pill(heldRow, 'Owner')).toHaveCount(0)
    await expect(pill(heldRow, 'Manager')).toHaveCount(0)
  })
})

test.describe('WEB-2322: ENSv2 roles from the real index', () => {
  test.beforeEach(() => {
    test.skip(!isRealBigname, 'reads the roles the local bigname indexed')
  })

  // Every other test here serves bigname's role summary from the mock; this
  // one reads what the local bigname indexed for a name registered on the fork.
  test('an ENSv2 owner reads the role count the chain grants, as Explorer does', async ({
    connectedPage: page,
    makeV2Name,
    accounts,
  }) => {
    const owner = accounts.getAddress('user')
    const name = await makeV2Name({ label: `r2r${Date.now().toString(36)}` })
    const label = name.replace(/\.eth$/, '')
    // One role is one 4-bit slot of the owner's role bitmap, admin roles
    // included (RegistryRolesLib), so this counts what Explorer counts.
    const { raw } = await readNameRoles({ label }, owner)
    const slots = Array.from({ length: 64 }, (_, slot) =>
      (raw >> BigInt(slot * 4)) & 0xfn ? 1 : 0,
    )
    const held = slots.reduce<number>((sum, set) => sum + set, 0)
    expect(held).toBeGreaterThan(1)
    const count = `${held} Roles`
    await waitForIndexedName(name)

    await searchDashboard(page, label)
    await expectListed(page, [name])
    const row = rowOf(page, name)
    await expect(pill(row, 'Owner')).toBeVisible()
    const roles = row.getByRole('button', { name: count })
    await expect(roles).toBeVisible({ timeout: 30_000 })
    await expect(pill(row, 'Manager')).toHaveCount(0)
    await roles.hover()
    const grants = (await listedRoles(page)).flatMap((entry) =>
      entry.split(': ')[1].split(', '),
    )
    expect(grants).toHaveLength(held)

    await page.goto(`${PORTAL_APP_URL}/addr/${owner}/names`)
    await page.getByPlaceholder('Search names...').fill(label)
    await expect(
      page
        .getByRole('row')
        .filter({ hasText: name })
        .getByText(count, { exact: true }),
    ).toBeVisible({ timeout: 30_000 })
  })
})
