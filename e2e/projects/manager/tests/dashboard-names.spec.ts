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
  // The search is debounced (300ms) and resets the page when it lands: wait
  // for its read, or a page change made just after typing is undone.
  const searched = page.waitForResponse((response) => {
    const url = new URL(response.url())
    return (
      url.pathname.endsWith('/names') && url.searchParams.get('q') === search
    )
  })
  await page.getByPlaceholder('Search my names').fill(search)
  await searched
}

// More than one bigname read (50 rows), so the last page needs the cursor.
const NAME_COUNT = 55
const LAST_PAGE = 11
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
    await expectRows(page, prefix, names.slice(0, 25))

    await page
      .getByRole('button', { name: `Go to page ${DASHBOARD_LAST_PAGE}` })
      .click()
    await expectRows(page, prefix, names.slice(50))
    await expect(page).toHaveURL(/\/dashboard\?page=3$/)

    await page.getByRole('button', { name: /^Sort by/ }).click()
    await page.getByRole('menuitemradio', { name: 'Expiry Date' }).click()
    await expectRows(page, prefix, [...names].reverse().slice(0, 25))
    await expect(page).toHaveURL(/\/dashboard$/)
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

// WEB-2072 (#1841): the dashboard lists 25 names a page instead of 5, and the
// page lives in the URL (`?page=N`): page buttons push a history entry, a
// direct link or reload opens that page, and changing the list (sort, search,
// version chip) goes back to page 1 without a new entry. Unit tests cover the
// search validator and the hook with a memory router; these run the real route,
// real browser history and the bigname read that a linked page needs (page 3 of
// 55 sits past the first 50-row read). No search box here: the search is
// component state, so typing in it would itself reset the page.
test.describe('WEB-2072: My Names pages hold 25 names and live in the URL', () => {
  test.beforeEach(({ mockBigname }) => {
    test.skip(!mockBigname.enabled, 'Names here exist only in the mock')
  })
  test.afterEach(({ mockBigname }) => {
    for (const name of added.splice(0)) mockBigname.removeName(name)
  })

  const seed = (
    mockBigname: MockBigname,
    owner: `0x${string}`,
    tag: string,
  ) => {
    const prefix = uniquePrefix(tag)
    const names = numberedNames(prefix)
    for (const name of names) addName(mockBigname, { name, owner })
    return { prefix, names }
  }

  /** The rows and the range line: the range pins the total, so a stray name in the mock fails here. */
  const expectPage = async (
    page: Page,
    prefix: string,
    rows: readonly string[],
    range: string,
  ) => {
    await expectRows(page, prefix, rows)
    await expect(
      page.getByRole('main').getByText(`Showing ${range} of ${NAME_COUNT}`),
    ).toBeVisible()
  }

  test('a dashboard link to page 3 opens the last 5 names, and a reload keeps them', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const { prefix, names } = seed(
      mockBigname,
      accounts.getAddress('user'),
      'lnk',
    )

    await page.goto(`${MANAGER_APP_URL}/dashboard?page=3`)
    await expectPage(page, prefix, names.slice(50), '51-55')
    await expect(page).toHaveURL(/\/dashboard\?page=3$/)

    await page.reload()
    await expectPage(page, prefix, names.slice(50), '51-55')
    await expect(page).toHaveURL(/\/dashboard\?page=3$/)

    // Positive control for the other pages: the middle page is a full 25.
    await page.goto(`${MANAGER_APP_URL}/dashboard?page=2`)
    await expectPage(page, prefix, names.slice(25, 50), '26-50')
  })

  test('Back and Forward step through the pages the buttons opened', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const { prefix, names } = seed(
      mockBigname,
      accounts.getAddress('user'),
      'hist',
    )

    await page.goto(`${MANAGER_APP_URL}/dashboard`)
    await expectPage(page, prefix, names.slice(0, 25), '1-25')

    await page.getByRole('button', { name: 'Go to page 2' }).click()
    await expectPage(page, prefix, names.slice(25, 50), '26-50')
    await expect(page).toHaveURL(/\/dashboard\?page=2$/)
    await page.getByRole('button', { name: 'Go to page 3' }).click()
    await expectPage(page, prefix, names.slice(50), '51-55')

    await page.goBack()
    await expect(page).toHaveURL(/\/dashboard\?page=2$/)
    await expectPage(page, prefix, names.slice(25, 50), '26-50')
    await page.goBack()
    await expect(page).toHaveURL(/\/dashboard$/)
    await expectPage(page, prefix, names.slice(0, 25), '1-25')
    await page.goForward()
    await expect(page).toHaveURL(/\/dashboard\?page=2$/)
    await expectPage(page, prefix, names.slice(25, 50), '26-50')
  })

  test('changing the list goes back to page 1 without a history entry', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    // Every seeded name is ENSv2 and shares the prefix, so the V2 chip and the
    // search keep all 55: only the page changes.
    const { prefix, names } = seed(
      mockBigname,
      accounts.getAddress('user'),
      'rst',
    )
    const historyLength = () => page.evaluate(() => window.history.length)

    for (const change of [
      () => page.getByRole('button', { name: /^V2/ }).click(),
      () => page.getByPlaceholder('Search my names').fill(prefix),
    ]) {
      await page.goto(`${MANAGER_APP_URL}/dashboard?page=2`)
      await expectPage(page, prefix, names.slice(25, 50), '26-50')
      const before = await historyLength()

      await change()
      await expect(page).toHaveURL(/\/dashboard$/)
      await expectPage(page, prefix, names.slice(0, 25), '1-25')
      expect(await historyLength()).toBe(before)
    }
  })

  // Row and bulk actions on a later page. The first is new with the URL page:
  // leaving the dashboard from a row and coming Back lands on the same page.
  // The selection ones are guards: the selection lives in NamesTable state, and
  // a page change is now a router navigation, which must not drop it.
  const visibleButton = (page: Page, name: string) =>
    page.getByRole('button', { name, exact: true }).filter({ visible: true })

  test('Back from a row action on page 2 returns to page 2', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const { prefix, names } = seed(
      mockBigname,
      accounts.getAddress('user'),
      'act',
    )
    const target = names[30]

    await page.goto(`${MANAGER_APP_URL}/dashboard`)
    await expectPage(page, prefix, names.slice(0, 25), '1-25')
    await page.getByRole('button', { name: 'Go to page 2' }).click()
    await expectPage(page, prefix, names.slice(25, 50), '26-50')

    await visibleButton(page, `More options for ${target}`).first().click()
    await page.getByRole('menuitem', { name: /Renew name/ }).click()
    await expect(page).toHaveURL(new RegExp(`/renew/${target}$`))

    await page.goBack()
    await expect(page).toHaveURL(/\/dashboard\?page=2$/)
    await expectPage(page, prefix, names.slice(25, 50), '26-50')
  })

  test('names picked on different pages stay picked across paging and Back, and all go to Renew', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const { prefix, names } = seed(
      mockBigname,
      accounts.getAddress('user'),
      'sel',
    )
    const [onPage1, onPage2] = [names[3], names[40]]
    const main = page.getByRole('main')

    await page.goto(`${MANAGER_APP_URL}/dashboard`)
    await expectPage(page, prefix, names.slice(0, 25), '1-25')
    await visibleButton(page, `Select ${onPage1}`).first().click()
    await page.getByRole('button', { name: 'Go to page 2' }).click()
    await expectPage(page, prefix, names.slice(25, 50), '26-50')
    await visibleButton(page, `Select ${onPage2}`).first().click()
    await expect(main.getByText('2 selected')).toBeVisible()

    await page.goBack()
    await expectPage(page, prefix, names.slice(0, 25), '1-25')
    await expect(main.getByText('2 selected')).toBeVisible()
    await expect(
      visibleButton(page, `Deselect ${onPage1}`).first(),
    ).toBeVisible()

    await main.getByRole('button', { name: 'Renew', exact: true }).click()
    const dialog = page.getByRole('dialog')
    for (const name of [onPage1, onPage2])
      await expect(dialog.getByText(name).first()).toBeVisible()
    await expect(dialog.getByText(names[0], { exact: true })).toHaveCount(0)
  })

  test('select all picks every renewable name, not only the 25 on the page', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const { prefix, names } = seed(
      mockBigname,
      accounts.getAddress('user'),
      'all',
    )
    const main = page.getByRole('main')

    await page.goto(`${MANAGER_APP_URL}/dashboard?page=2`)
    await expectPage(page, prefix, names.slice(25, 50), '26-50')
    await main.getByRole('button', { name: /^Select all names$/ }).click()
    await expect(main.getByText(`${NAME_COUNT} selected`)).toBeVisible({
      timeout: 30_000,
    })
    // A page change keeps the whole selection, and the rows of the new page
    // read as selected.
    await page.getByRole('button', { name: 'Go to page 3' }).click()
    await expectPage(page, prefix, names.slice(50), '51-55')
    await expect(main.getByText(`${NAME_COUNT} selected`)).toBeVisible()
    await expect(
      visibleButton(page, `Deselect ${names[54]}`).first(),
    ).toBeVisible()
  })

  test('a page value that is not a later page opens page 1 and drops it from the URL', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const { prefix, names } = seed(
      mockBigname,
      accounts.getAddress('user'),
      'bad',
    )

    for (const value of ['0', '1', '-2', '2.5', 'abc']) {
      await page.goto(`${MANAGER_APP_URL}/dashboard?page=${value}`)
      await expect(page).toHaveURL(/\/dashboard$/)
      await expectPage(page, prefix, names.slice(0, 25), '1-25')
    }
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

// WEB-2010 (#1880). Each My Names row now shows how many names the connected
// accounts own below it, at any depth, as a pill: a skeleton while it loads,
// "Subname count unavailable" if the read fails, nothing at zero. bigname has
// no such count, so the app reads every name the wallet and its smart account
// own (`relation=owner`, 200 a page) and counts by label ancestry. The unit
// tests cover the counting and the pill states; these reach the real bigname
// requests from both accounts, its cursor past 200 names, the pill on each
// rendered row, a manager-only child and a lookalike name, one subname listed
// under both protocols and both accounts, the list's version chip and pages,
// a held and a failed read, and the row at phone width.
test.describe('WEB-2010: My Names counts the subnames you own', () => {
  test.beforeEach(({ mockBigname }) => {
    test.skip(!mockBigname.enabled, 'Names here exist only in the mock')
  })

  test.afterEach(({ mockBigname }) => {
    for (const name of added.splice(0)) mockBigname.removeName(name)
  })

  /** One connected account's read of every name it owns. */
  const isCountRead = (url: URL) =>
    /\/v1\/addresses\/[^/]+\/names$/.test(url.pathname) &&
    url.searchParams.get('relation') === 'owner' &&
    url.searchParams.get('page_size') === '200'

  /** Exactly the row for `name`: the one holding its options button. */
  const nameRow = (page: Page, name: string) =>
    page
      .locator('main')
      .getByRole('button', { name: `More options for ${name}`, exact: true })
      .locator(
        'xpath=ancestor::div[count(.//button[starts-with(@aria-label,"More options for")])=1][last()]',
      )

  const countPill = (row: ReturnType<typeof nameRow>) =>
    row.getByText(/^\d+ subnames?$/)

  test('a row counts the names you own below it at any depth, not ones you only manage or that only look alike', {
    tag: ['@smoke'],
  }, async ({ connectedPage: page, mockBigname, accounts }) => {
    const prefix = uniquePrefix('sc')
    const owner = accounts.getAddress('user')
    const parent = `${prefix}.eth`
    const child = `a.${parent}`
    const grandchild = `b.${child}`
    // A text match on ".<parent>" would count this one too.
    const lookalike = `d.x${parent}`
    for (const name of [parent, child, grandchild, lookalike])
      addName(mockBigname, { name, owner })
    // bigname lists it for the wallet, but not as its owner.
    addName(mockBigname, { name: `c.${parent}`, owner, relations: ['manager'] })

    await searchDashboard(page, prefix)
    await expectListed(page, [parent, child, grandchild, lookalike])

    await expect(countPill(nameRow(page, parent))).toHaveText('2 subnames', {
      timeout: 20_000,
    })
    await expect(countPill(nameRow(page, child))).toHaveText('1 subname')
    // The counts above are in, so these rows read zero, which shows nothing.
    for (const name of [grandchild, lookalike]) {
      await expect(nameRow(page, name).getByText('Owner')).toBeVisible()
      await expect(nameRow(page, name).getByText(/subname/)).toHaveCount(0)
    }
  })

  test('a subname held by the wallet and its smart account, under both protocols, counts once', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const prefix = uniquePrefix('scd')
    const wallet = accounts.getAddress('user')
    const smartAccount = await hcaOf(wallet)
    const parent = `${prefix}.eth`
    const migrated = `a.${parent}`
    const reads: string[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (isCountRead(url)) reads.push(url.pathname.split('/')[3].toLowerCase())
    })
    addName(mockBigname, { name: parent, owner: wallet })
    // Migrated to the smart account: ENSv1 still lists the wallet.
    addName(mockBigname, { name: migrated, owner: wallet, protocol: 'v1' })
    addName(mockBigname, {
      name: migrated,
      owner: smartAccount,
      relations: ['owner'],
    })
    addName(mockBigname, {
      name: `b.${parent}`,
      owner: smartAccount,
      relations: ['owner'],
    })

    await searchDashboard(page, prefix)
    await expectListed(page, [parent])
    // 2 here; a sum over the three listings reads 3, the wallet alone 1.
    await expect(countPill(nameRow(page, parent))).toHaveText('2 subnames', {
      timeout: 20_000,
    })
    expect(new Set(reads)).toEqual(
      new Set([wallet.toLowerCase(), smartAccount.toLowerCase()]),
    )
  })

  test('the count reads past bigname’s first 200 names and ignores the list’s pages and version chip', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    test.slow()
    const prefix = uniquePrefix('scp')
    const owner = accounts.getAddress('user')
    const parent = `${prefix}.eth`
    // Upgraded to ENSv2; its subnames are still ENSv1 names.
    addName(mockBigname, { name: parent, owner, protocol: 'v1' })
    addName(mockBigname, { name: parent, owner })
    const SUBNAMES = 205
    for (let index = 0; index < SUBNAMES; index += 1)
      addName(mockBigname, {
        name: `z${String(index).padStart(3, '0')}.${parent}`,
        owner,
        protocol: 'v1',
      })
    const cursors: (string | null)[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (isCountRead(url)) cursors.push(url.searchParams.get('cursor'))
    })

    await searchDashboard(page, prefix)
    await expectListed(page, [parent])
    const row = nameRow(page, parent)
    await expect(countPill(row)).toHaveText(`${SUBNAMES} subnames`, {
      timeout: 20_000,
    })
    // The wallet's names took a second page, so the count followed the cursor.
    expect(cursors).toContain('200')
    await expect(
      page.getByText(`Showing 1-25 of ${SUBNAMES + 1}`),
    ).toBeVisible()

    // ENSv2 lists the parent alone; the count still sees its ENSv1 subnames.
    await page.getByRole('button', { name: /^V2/ }).click()
    await expect(page.getByText(/^z\d{3}\./)).toHaveCount(0)
    await expect(countPill(row)).toHaveText(`${SUBNAMES} subnames`)
  })

  test('rows hold a skeleton while the count loads, then show it', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const prefix = uniquePrefix('scl')
    const owner = accounts.getAddress('user')
    const parent = `${prefix}.eth`
    const leaf = `a.${parent}`
    addName(mockBigname, { name: parent, owner })
    addName(mockBigname, { name: leaf, owner })
    let release = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    // Added after the fixture's mock, so it sees these reads first.
    await page.route(isCountRead, async (route) => {
      await released
      await route.fallback()
    })

    await searchDashboard(page, prefix)
    await expectListed(page, [parent, leaf])
    for (const name of [parent, leaf]) {
      const row = nameRow(page, name)
      await expect(row.getByText('Owner')).toBeVisible()
      // Loading is not zero: even the leaf holds the pill's place.
      await expect(row.getByText('Counting subnames')).toBeAttached()
      await expect(countPill(row)).toHaveCount(0)
    }

    release()
    await expect(countPill(nameRow(page, parent))).toHaveText('1 subname', {
      timeout: 20_000,
    })
    await expect(page.getByText('Counting subnames')).toHaveCount(0)
    await expect(nameRow(page, leaf).getByText(/subname/)).toHaveCount(0)
  })

  test('a failed count read marks every row unavailable, never zero, and leaves the names listed', async ({
    connectedPage: page,
    mockBigname,
    accounts,
  }) => {
    const prefix = uniquePrefix('scf')
    const owner = accounts.getAddress('user')
    const parent = `${prefix}.eth`
    const leaf = `a.${parent}`
    addName(mockBigname, { name: parent, owner })
    addName(mockBigname, { name: leaf, owner })
    let failedReads = 0
    await page.route(isCountRead, async (route) => {
      failedReads += 1
      await route.fulfill({
        status: 500,
        json: { error: { code: 'internal', message: 'down', details: {} } },
      })
    })

    await searchDashboard(page, prefix)
    await expectListed(page, [parent, leaf])
    for (const name of [parent, leaf]) {
      const row = nameRow(page, name)
      await expect(row.getByText('Subname count unavailable')).toBeVisible({
        timeout: 60_000,
      })
      await expect(countPill(row)).toHaveCount(0)
    }
    expect(failedReads).toBeGreaterThan(0)
  })

  test.describe('on a phone', () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

    test('the count pill fits beside the role pills without sideways scroll', async ({
      connectedPage: page,
      mockBigname,
      accounts,
    }) => {
      const prefix = uniquePrefix('scm')
      const owner = accounts.getAddress('user')
      const parent = `${prefix}.eth`
      addName(mockBigname, {
        name: parent,
        owner,
        relations: V2_OWNER_RELATIONS,
        heldPowers: OWNER_POWERS,
      })
      for (const label of ['a', 'b', 'c'])
        addName(mockBigname, { name: `${label}.${parent}`, owner })

      await searchDashboard(page, prefix)
      await expectListed(page, [parent])
      const row = nameRow(page, parent)
      await expect(
        row.getByRole('button', { name: `${OWNER_POWERS.length} Roles` }),
      ).toBeVisible({ timeout: 20_000 })
      const count = countPill(row)
      await expect(count).toHaveText('3 subnames', { timeout: 20_000 })
      await count.scrollIntoViewIfNeeded()
      // Whole, not clipped or pushed past the right edge.
      await expect(count).toBeInViewport({ ratio: 1 })
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true)
    })
  })
})
