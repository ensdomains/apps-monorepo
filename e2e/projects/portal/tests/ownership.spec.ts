/**
 * Changing an ENSv1 name's manager, and showing whether it is wrapped — WEB-2177 (#1788).
 *
 * Before: an unwrapped `.eth` 2LD's manager (its legacy-registry owner) could
 * only be taken back by the registrant ("Reclaim manager"). A wallet that only
 * managed the name had no way to hand the role on, and the registrant could not
 * hand it to anyone but themselves. The Explorer's names list also showed a
 * wrapped name as Owner AND Manager, because bigname reports the NameWrapper
 * owner in both fields, and the profile never said whether a name was wrapped.
 *
 * The change: a Change manager page under Ownership. The registrant moves the
 * role with `BaseRegistrar.reclaim(id, newManager)`, a manager-only wallet with
 * `ENSRegistry.setOwner`, and the token never moves. It is offered only for an
 * active unwrapped `.eth` 2LD, to its registrant or manager. Reclaim and the
 * new link share one `ManagerActions` component, and a finished reclaim now
 * keeps its modal until Done. The names list drops `manager` for rows bigname
 * marks wrapped (`ens_v1.wrapper_state`), and the profile gains a
 * "Name Wrapper" row.
 *
 * What these reach that the unit tests don't: both writes landing on the
 * real V1 contracts (the oracle is `BaseRegistrar.ownerOf` and
 * `ENSRegistry.owner`, not a prepared calldata), the gate resolved from a real
 * chain read for each V1 shape, real routing between Ownership and the new
 * page, the app-wide modal across a dismissed change and a reclaim, and the
 * names-list badges and filter fed a bigname row shaped like hosted bigname's.
 */
import type { Web3ProviderBackend } from '@ensdomains/headless-web3-provider'
import { Web3RequestKind } from '@ensdomains/headless-web3-provider'
import type { Page } from '@playwright/test'
import {
  type Address,
  createWalletClient,
  encodeFunctionData,
  type Hash,
  http,
  labelhash,
  namehash,
  parseAbi,
  zeroAddress,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import {
  makeGraceV1Name,
  syncBrowserToChain,
} from '../../../fixtures/makeGraceV1Name.js'
import {
  CERTIFIED_V1_RESOLVER,
  createMakeV1Name,
  V1_BASE_REGISTRAR,
  V1_ENS_REGISTRY,
} from '../../../fixtures/makeV1Name.js'
import { makeV1RegistrySubname } from '../../../fixtures/makeV1RegistrySubname.js'
import {
  connectWithHeadlessWallet,
  expect,
  portalBignameMock,
  test,
} from '../../../fixtures/playwright.portal.fixture.js'
import { publicClient, walletClient } from '../../../helpers/anvil-client.js'
import { driveTransactionsToSuccess } from '../../../helpers/transaction-modal.js'
import { serveV1Names } from '../../../helpers/v1-names.js'

const PORTAL_APP_URL = process.env.PORTAL_APP_URL ?? 'http://localhost:3001'
const ANVIL_RPC_URL = process.env.ANVIL_RPC_URL ?? 'http://127.0.0.1:8545'

/** The ERC-721 registrant: who owns the name in `BaseRegistrar`. */
const readRegistrant = (name: string) =>
  publicClient.readContract({
    address: V1_BASE_REGISTRAR,
    abi: parseAbi(['function ownerOf(uint256 id) view returns (address)']),
    functionName: 'ownerOf',
    args: [BigInt(labelhash(name.replace(/\.eth$/, '')))],
  }) as Promise<Address>

/** The manager: the legacy `ENSRegistry` owner of the node. */
const readManager = (name: string) =>
  publicClient.readContract({
    address: V1_ENS_REGISTRY,
    abi: parseAbi(['function owner(bytes32 node) view returns (address)']),
    functionName: 'owner',
    args: [namehash(name)],
  }) as Promise<Address>

/** Hands the registry slot to `manager` as `holderKey`, outside the app. */
async function setManager(holderKey: Hash, name: string, manager: Address) {
  const client = createWalletClient({
    account: privateKeyToAccount(holderKey),
    chain: walletClient.chain,
    transport: http(ANVIL_RPC_URL),
  })
  const hash = await client.sendTransaction({
    to: V1_ENS_REGISTRY,
    data: encodeFunctionData({
      abi: parseAbi(['function setOwner(bytes32 node, address owner)']),
      functionName: 'setOwner',
      args: [namehash(name), manager],
    }),
  })
  await publicClient.waitForTransactionReceipt({ hash })
}

const changeManagerLink = (page: Page) =>
  page.locator('main').getByRole('link', { name: 'Change manager' })
const reclaimButton = (page: Page) =>
  page.locator('main').getByRole('button', { name: /Reclaim manager$/ })
const managerInput = (page: Page) =>
  page.getByRole('textbox', { name: 'New manager' })
const submitButton = (page: Page) =>
  page
    .locator('main')
    .getByRole('button', { name: 'Change manager', exact: true })
const transactionDialog = (page: Page) =>
  page.locator('[data-slot="dialog-content"]')
const REFUSAL = 'You can’t change this name’s manager'

const changeManagerTxId = (name: string) => `change-manager-${name}`

/**
 * Drives the open modal to its final Done without pressing it, so a test can
 * check the modal is still there once the transaction has landed. Also returns
 * once a wallet request was answered and the modal has gone: the caller's
 * assertion on Done then reports a modal that closed by itself.
 */
async function driveUntilDone(page: Page, wallet: Web3ProviderBackend) {
  const dialog = transactionDialog(page)
  const done = dialog.getByRole('button', { name: /^Done$/ })
  const deadline = Date.now() + 120_000
  let hasAuthorized = false
  while (Date.now() < deadline) {
    if (await done.isVisible().catch(() => false)) return done
    if (wallet.getPendingRequestCount(Web3RequestKind.SendTransaction) > 0) {
      await wallet.authorize(Web3RequestKind.SendTransaction)
      hasAuthorized = true
      continue
    }
    if (hasAuthorized && (await dialog.count()) === 0) return done
    // Open wallet re-sends the prompt the headless wallet answers above.
    const step = dialog.getByRole('button', {
      name: /^(Start|Next|Open wallet)$/i,
    })
    if (await step.isVisible().catch(() => false)) {
      await step.click({ timeout: 5_000 }).catch(() => {})
    }
    await page.waitForTimeout(500)
  }
  throw new Error('the transaction modal never reached Done')
}

test.describe('Change a V1 name’s manager, show wrapped status (WEB-2177)', () => {
  test('the registrant hands the manager role to another wallet and stays the owner', {
    tag: ['@smoke'],
  }, async ({ portalPage: page, wallet, accounts }) => {
    test.setTimeout(240_000)
    await connectWithHeadlessWallet(page, wallet)
    const owner = accounts.getAddress('user')
    const newManager = accounts.getAddress('user3')
    const makeV1Name = createMakeV1Name({
      userAccount: privateKeyToAccount(accounts.getPrivateKey('user')),
    })
    const name = await makeV1Name({ label: 'cm-reg', type: 'unwrapped' })

    await page.goto(`${PORTAL_APP_URL}/${name}/ownership`)
    await expect(
      changeManagerLink(page),
      'the Ownership page must offer the registrant a manager change',
    ).toBeVisible({ timeout: 60_000 })
    await changeManagerLink(page).click()
    await expect(page).toHaveURL(
      `${PORTAL_APP_URL}/${name}/ownership/change-manager`,
    )
    await expect(
      page.getByText(
        'You stay the owner and can take the role back at any time.',
      ),
      'the registrant is told the role can be taken back',
    ).toBeVisible({ timeout: 30_000 })

    await managerInput(page).fill(newManager)
    await expect(submitButton(page)).toBeEnabled({ timeout: 30_000 })
    await submitButton(page).click()
    await driveTransactionsToSuccess(page, wallet, [changeManagerTxId(name)])

    // THE ORACLE: the registry slot moved and the token did not.
    await expect
      .poll(async () => (await readManager(name)).toLowerCase(), {
        message: 'the manager must move to the chosen wallet',
        timeout: 60_000,
      })
      .toBe(newManager.toLowerCase())
    expect(
      (await readRegistrant(name)).toLowerCase(),
      'the owner (ERC-721 registrant) must not move',
    ).toBe(owner.toLowerCase())
    await expect(page, 'Done returns to the Ownership page').toHaveURL(
      `${PORTAL_APP_URL}/${name}/ownership`,
    )
  })

  test('a wallet that only manages the name hands it on, then loses the control', async ({
    portalPage: page,
    wallet,
    wallets,
    accounts,
  }) => {
    test.setTimeout(240_000)
    await connectWithHeadlessWallet(page, wallet)
    const owner = accounts.getAddress('user')
    const manager = accounts.getAddress('user2')
    const nextManager = accounts.getAddress('user3')
    const ownerKey = accounts.getPrivateKey('user')
    const makeV1Name = createMakeV1Name({
      userAccount: privateKeyToAccount(ownerKey),
    })
    const name = await makeV1Name({ label: 'cm-mgr', type: 'unwrapped' })
    await setManager(ownerKey, name, manager)

    await wallets.switchTo('user2')
    await page.goto(`${PORTAL_APP_URL}/${name}/ownership`)
    await expect(
      changeManagerLink(page),
      'a manager-only wallet must be offered the manager change',
    ).toBeVisible({ timeout: 60_000 })
    await expect(
      reclaimButton(page),
      'Reclaim is the registrant’s, so the manager-only wallet must not see it',
    ).toHaveCount(0)

    await changeManagerLink(page).click()
    await expect(
      page.getByText(
        /Once you hand the role on, only the new manager or the owner/,
      ),
      'a manager-only wallet is warned it cannot take the role back',
    ).toBeVisible({ timeout: 30_000 })
    await managerInput(page).fill(nextManager)
    await expect(submitButton(page)).toBeEnabled({ timeout: 30_000 })
    await submitButton(page).click()
    await driveTransactionsToSuccess(page, wallet, [changeManagerTxId(name)])

    // `reclaim` from this wallet would revert (it is not the registrant), so
    // a moved slot with an unmoved token is the `setOwner` path landing.
    await expect
      .poll(async () => (await readManager(name)).toLowerCase(), {
        message: 'the manager must move to the next wallet',
        timeout: 60_000,
      })
      .toBe(nextManager.toLowerCase())
    expect(
      (await readRegistrant(name)).toLowerCase(),
      'the owner must not move',
    ).toBe(owner.toLowerCase())

    // Having handed the role on, this wallet holds neither role.
    await page.goto(`${PORTAL_APP_URL}/${name}/ownership/change-manager`)
    await expect(
      page.getByText(REFUSAL),
      'the former manager must be refused',
    ).toBeVisible({ timeout: 60_000 })
    await page.getByRole('link', { name: 'Go to ownership' }).click()
    await expect(page.getByText('Parent', { exact: true })).toBeVisible({
      timeout: 30_000,
    })
    await expect(changeManagerLink(page)).toHaveCount(0)
  })

  test('the form refuses the zero address and the current manager, and accepts another wallet', async ({
    portalPage: page,
    wallet,
    accounts,
  }) => {
    test.setTimeout(180_000)
    await connectWithHeadlessWallet(page, wallet)
    const makeV1Name = createMakeV1Name({
      userAccount: privateKeyToAccount(accounts.getPrivateKey('user')),
    })
    const name = await makeV1Name({ label: 'cm-cand', type: 'unwrapped' })

    await page.goto(`${PORTAL_APP_URL}/${name}/ownership/change-manager`)
    await expect(managerInput(page)).toBeVisible({ timeout: 60_000 })

    await managerInput(page).fill(zeroAddress)
    await expect(
      page.getByText('The manager can’t be the zero address.'),
    ).toBeVisible({
      timeout: 30_000,
    })
    await expect(submitButton(page)).toBeDisabled()

    // The registrant also holds the registry slot on a fresh name.
    await managerInput(page).fill(accounts.getAddress('user'))
    await expect(
      page.getByText('This address already manages this name.'),
    ).toBeVisible({ timeout: 30_000 })
    await expect(submitButton(page)).toBeDisabled()

    // Control: the button is not simply always disabled.
    await managerInput(page).fill(accounts.getAddress('user3'))
    await expect(submitButton(page)).toBeEnabled({ timeout: 30_000 })
  })

  test('refuses a non-normalized spelling and asks a disconnected visitor to connect', async ({
    portalPage: page,
    accounts,
  }) => {
    test.setTimeout(180_000)
    const makeV1Name = createMakeV1Name({
      userAccount: privateKeyToAccount(accounts.getPrivateKey('user')),
    })
    const name = await makeV1Name({ label: 'cm-guard', type: 'unwrapped' })

    // `CM-GUARD-….eth` normalises to the name above, so a write keyed on the
    // normalised label would change it. The `$name` layout refuses it before
    // the page's own guard is reached; either way no form may render.
    await page.goto(
      `${PORTAL_APP_URL}/${name.toUpperCase()}/ownership/change-manager`,
    )
    await expect(
      page.getByRole('heading', { level: 1 }).filter({ hasText: /not valid/ }),
    ).toBeVisible({ timeout: 60_000 })
    await expect(managerInput(page)).toHaveCount(0)

    await page.goto(`${PORTAL_APP_URL}/${name}/ownership/change-manager`)
    await expect(
      page.locator('main').getByText('Wallet not connected'),
    ).toBeVisible({
      timeout: 60_000,
    })
    await expect(managerInput(page)).toHaveCount(0)
  })

  // The negatives are guards: the pre-fix build had no Change manager at all.
  // The closing control is what fails pre-fix. Each name is opened at the
  // page URL first: the refusal there needs the same chain read the Ownership
  // page's link waits on, so following "Go to ownership" in-app lands on a
  // page whose gate has already been decided.
  test('offers no manager change for a wrapped name, a registry subname or a stranger', async ({
    portalPage: page,
    wallet,
    wallets,
    accounts,
  }) => {
    test.setTimeout(300_000)
    await connectWithHeadlessWallet(page, wallet)
    const owner = accounts.getAddress('user')
    const ownerAccount = privateKeyToAccount(accounts.getPrivateKey('user'))
    const makeV1Name = createMakeV1Name({ userAccount: ownerAccount })
    const wrapped = await makeV1Name({ label: 'cm-wr', type: 'wrapped' })
    const parent = await makeV1Name({ label: 'cm-par', type: 'unwrapped' })
    const subname = await makeV1RegistrySubname({
      parentName: parent.replace(/\.eth$/, ''),
      childLabel: 'sub',
      ownerAddress: owner,
      parentOwnerAccount: ownerAccount,
    })

    const expectRefused = async (name: string, why: string) => {
      await page.goto(`${PORTAL_APP_URL}/${name}/ownership/change-manager`)
      await expect(page.getByText(REFUSAL), why).toBeVisible({
        timeout: 60_000,
      })
      await expect(managerInput(page)).toHaveCount(0)
      await page.getByRole('link', { name: 'Go to ownership' }).click()
      await expect(page).toHaveURL(`${PORTAL_APP_URL}/${name}/ownership`)
      await expect(page.getByText('Parent', { exact: true })).toBeVisible({
        timeout: 30_000,
      })
      await expect(changeManagerLink(page), why).toHaveCount(0)
    }

    await expectRefused(
      wrapped,
      'a wrapped name has one role, so no manager change',
    )
    await expectRefused(subname, 'moving a subname’s manager is a transfer')

    // Control: the same wallet's unwrapped 2LD is offered it.
    await page.goto(`${PORTAL_APP_URL}/${parent}/ownership`)
    await expect(changeManagerLink(page)).toBeVisible({ timeout: 60_000 })

    await wallets.switchTo('user3')
    await expectRefused(parent, 'a wallet holding neither role must be refused')
  })

  test('offers no manager change for a name in its grace period', async ({
    portalPage: page,
    wallet,
    accounts,
  }) => {
    test.setTimeout(240_000)
    // The fixture steps the shared clock just past expiry (about 90 s).
    const grace = await makeGraceV1Name({
      label: `cm-grace-${Date.now().toString(36)}`,
      owner: privateKeyToAccount(accounts.getPrivateKey('user')),
    })
    await syncBrowserToChain(page)
    await connectWithHeadlessWallet(page, wallet)

    await page.goto(`${PORTAL_APP_URL}/${grace.name}/ownership/change-manager`)
    await expect(
      page.getByText(REFUSAL),
      'a name in grace must be renewed before its manager can change',
    ).toBeVisible({ timeout: 60_000 })
    await expect(managerInput(page)).toHaveCount(0)
  })

  test('a dismissed change followed by Reclaim opens exactly one modal', async ({
    portalPage: page,
    wallet,
    accounts,
  }) => {
    test.setTimeout(240_000)
    await connectWithHeadlessWallet(page, wallet)
    const ownerKey = accounts.getPrivateKey('user')
    const makeV1Name = createMakeV1Name({
      userAccount: privateKeyToAccount(ownerKey),
    })
    const name = await makeV1Name({ label: 'cm-dis', type: 'unwrapped' })
    // The registrant does not manage it, so Reclaim is offered too.
    await setManager(ownerKey, name, accounts.getAddress('user3'))

    await page.goto(`${PORTAL_APP_URL}/${name}/ownership`)
    await expect(reclaimButton(page)).toBeVisible({ timeout: 60_000 })
    await changeManagerLink(page).click()
    await managerInput(page).fill(accounts.getAddress('user2'))
    await expect(submitButton(page)).toBeEnabled({ timeout: 30_000 })
    await submitButton(page).click()
    await expect(transactionDialog(page)).toBeVisible({ timeout: 30_000 })
    await transactionDialog(page).getByRole('button', { name: 'Close' }).click()
    await expect(transactionDialog(page)).toHaveCount(0)

    await page.getByRole('link', { name: 'Back' }).click()
    await expect(reclaimButton(page)).toBeVisible({ timeout: 60_000 })
    await reclaimButton(page).click()
    await expect(
      transactionDialog(page).getByText('Reclaim manager role').first(),
    ).toBeVisible({ timeout: 30_000 })
    // Give a second modal time to mount before counting.
    await page.waitForTimeout(2_000)
    await expect(
      transactionDialog(page),
      'one reclaim must open one modal, not a leftover change plus the reclaim',
    ).toHaveCount(1)
    await expect(transactionDialog(page)).not.toContainText('Change manager')
  })

  test('a finished reclaim keeps its modal until Done', async ({
    portalPage: page,
    wallet,
    accounts,
  }) => {
    test.setTimeout(240_000)
    await connectWithHeadlessWallet(page, wallet)
    const owner = accounts.getAddress('user')
    const ownerKey = accounts.getPrivateKey('user')
    const makeV1Name = createMakeV1Name({
      userAccount: privateKeyToAccount(ownerKey),
    })
    const name = await makeV1Name({ label: 'cm-recl', type: 'unwrapped' })
    await setManager(ownerKey, name, accounts.getAddress('user3'))

    await page.goto(`${PORTAL_APP_URL}/${name}/ownership`)
    await expect(reclaimButton(page)).toBeVisible({ timeout: 60_000 })
    await reclaimButton(page).click()
    const done = await driveUntilDone(page, wallet)

    await expect
      .poll(async () => (await readManager(name)).toLowerCase(), {
        message: 'the reclaim must land',
        timeout: 60_000,
      })
      .toBe(owner.toLowerCase())
    // Long enough for the post-reclaim refetch that hides the Reclaim button.
    await expect(reclaimButton(page)).toHaveCount(0, { timeout: 30_000 })
    await expect(
      done,
      'the modal must wait for Done after the refetch hides Reclaim',
    ).toBeVisible()
    await done.click()
    await expect(transactionDialog(page)).toHaveCount(0)
    // The registrant keeps the gate, so Change manager stays.
    await expect(changeManagerLink(page)).toBeVisible()
  })

  test('the profile says whether an ENSv1 name is wrapped', async ({
    portalPage: page,
    accounts,
    makeName,
  }) => {
    test.setTimeout(240_000)
    const makeV1Name = createMakeV1Name({
      userAccount: privateKeyToAccount(accounts.getPrivateKey('user')),
    })
    const unwrapped = await makeV1Name({ label: 'cm-pu', type: 'unwrapped' })
    const wrapped = await makeV1Name({ label: 'cm-pw', type: 'wrapped' })
    const v2 = await makeName({
      label: `cm-pv2-${Date.now().toString(36)}`,
      owner: 'user',
    })
    const main = page.locator('main')

    for (const [name, value] of [
      [unwrapped, 'Unwrapped'],
      [wrapped, 'Wrapped'],
    ] as const) {
      await page.goto(`${PORTAL_APP_URL}/${name}`)
      await expect
        .poll(() => main.innerText(), {
          message: `${name} must read "Name Wrapper: ${value}"`,
          timeout: 60_000,
        })
        .toMatch(new RegExp(`(^|\\n)Name Wrapper\\n${value}\\n`))
    }

    // An ENSv2 name has no NameWrapper. Wait for its Protocol row first.
    await page.goto(`${PORTAL_APP_URL}/${v2}`)
    await expect(main.getByText('Protocol', { exact: true })).toBeVisible({
      timeout: 60_000,
    })
    await expect(main.getByText('Owner', { exact: true }).first()).toBeVisible()
    await expect(main.getByText('Name Wrapper', { exact: true })).toHaveCount(0)
  })

  test('the names list gives a wrapped name only the Owner badge, and the Manager filter agrees', async ({
    page,
    accounts,
  }) => {
    test.setTimeout(240_000)
    const owner = accounts.getAddress('user')
    const run = Date.now().toString(36)
    const makeV1Name = createMakeV1Name({
      userAccount: privateKeyToAccount(accounts.getPrivateKey('user')),
    })
    const unwrapped = await makeV1Name({
      label: `cmn${run}-u`,
      type: 'unwrapped',
    })
    const wrapped = await makeV1Name({ label: `cmn${run}-w`, type: 'wrapped' })
    await serveV1Names(
      page,
      [
        { name: unwrapped, ownerAddress: owner, type: 'unwrapped' },
        { name: wrapped, ownerAddress: owner, type: 'wrapped' },
      ],
      { indexer: portalBignameMock },
    )

    await page.goto(`${PORTAL_APP_URL}/addr/${owner}/names`)
    await page
      .locator('main')
      .getByPlaceholder('Search names...')
      .fill(`cmn${run}`)
    const row = (name: string) =>
      page.getByRole('row').filter({ hasText: name })
    const badge = (name: string, label: string) =>
      row(name).getByText(label, { exact: true })

    await expect(row(unwrapped)).toHaveCount(1, { timeout: 60_000 })
    await expect(row(wrapped)).toHaveCount(1)
    // Control: an unwrapped name can have both roles, and shows both.
    await expect(badge(unwrapped, 'Owner')).toBeVisible()
    await expect(badge(unwrapped, 'Manager')).toBeVisible()
    await expect(badge(wrapped, 'Owner')).toBeVisible()
    await expect(
      badge(wrapped, 'Manager'),
      'a wrapped name has one role; bigname’s manager is the owner again',
    ).toHaveCount(0)

    await page.getByRole('button', { name: /^Filters/ }).click()
    const filters = page.getByRole('dialog', { name: 'Name filters' })
    // Each section's trigger reads "<label> <summary>", e.g. "Roles All".
    await filters
      .getByText(/^Roles/)
      .first()
      .click()
    await filters.getByRole('checkbox', { name: 'Manager' }).click()
    await page.keyboard.press('Escape')
    await expect(row(unwrapped)).toHaveCount(1, { timeout: 30_000 })
    await expect(
      row(wrapped),
      'the ENSv1 Manager filter must agree with the badges',
    ).toHaveCount(0)
  })
})

/**
 * The manager's powers follow a manager change — WEB-2177 (#1788).
 *
 * The block above proves the registry slot moves. These prove the role that
 * slot carries moves with it, in the app: on an unwrapped `.eth` 2LD the
 * manager edits records (the V1 PublicResolver authorises the registry owner),
 * changes the resolver and creates subnames, and the registrant cannot until
 * they reclaim. Each gate reads the manager from the chain on its own, so the
 * risk is a cache the change or reclaim leaves stale: every first check runs
 * in the same page session as the write that moved the role, through in-app
 * links, before any reload. A link that is present when it must not be is
 * shown at once from a stale cache, so its absence is checked after the page's
 * own content has loaded, and the route guard is then checked by URL too.
 *
 * Guards rather than regressions: on the pre-fix build the same handover can
 * be made with a direct `setOwner`, and these gates did not change.
 */
const ENS_REGISTRY_RESOLVER_ABI = parseAbi([
  'function resolver(bytes32 node) view returns (address)',
])
const TEXT_ABI = parseAbi([
  'function text(bytes32 node, string key) view returns (string)',
])

const readResolver = (name: string) =>
  publicClient.readContract({
    address: V1_ENS_REGISTRY,
    abi: ENS_REGISTRY_RESOLVER_ABI,
    functionName: 'resolver',
    args: [namehash(name)],
  }) as Promise<Address>

/** A text record, read from the resolver the registry names for the node. */
const readText = async (name: string, key: string) =>
  publicClient.readContract({
    address: await readResolver(name),
    abi: TEXT_ABI,
    functionName: 'text',
    args: [namehash(name), key],
  }) as Promise<string>

/** A link whose accessible name ends with `title`: icons prefix their own name. */
const iconLink = (scope: Page | ReturnType<Page['locator']>, title: string) =>
  scope.getByRole('link', { name: new RegExp(`(^|\\s)${title}$`) })
/** A profile sidebar entry. */
const sidebarLink = (page: Page, title: string) => iconLink(page, title).first()

/** Drives the open modal to Done and closes it. */
async function finishTransaction(page: Page, wallet: Web3ProviderBackend) {
  const done = await driveUntilDone(page, wallet)
  if (await done.isVisible().catch(() => false)) await done.click()
  await expect(transactionDialog(page)).toHaveCount(0, { timeout: 30_000 })
}

/**
 * Walks Records, Resolver and Subnames through the sidebar and checks each
 * manager action is offered, or not, to the connected wallet.
 */
async function expectManagerActions(page: Page, offered: boolean, who: string) {
  const main = page.locator('main')
  const verdict = offered ? 'must be offered' : 'must not be offered'
  const check = async (link: string, why: string) => {
    const action = iconLink(main, link)
    if (offered) {
      await expect(action, `${why} ${verdict} to ${who}`).toBeVisible({
        timeout: 60_000,
      })
    } else {
      // A stale "yes" would already be on screen; give the gate's own reads a
      // moment so a late "yes" shows up too.
      await page.waitForTimeout(3_000)
      await expect(action, `${why} ${verdict} to ${who}`).toHaveCount(0)
    }
  }

  await sidebarLink(page, 'Records').click()
  await expect(main.getByText(/^Records \(\d+\)$/)).toBeVisible({
    timeout: 60_000,
  })
  await check('Edit records', 'editing records')

  await sidebarLink(page, 'Resolver').click()
  await expect(main.getByText('Namehash', { exact: true })).toBeVisible({
    timeout: 60_000,
  })
  await check('Change resolver', 'changing the resolver')

  await sidebarLink(page, 'Subnames').click()
  // An empty list has no table, only its heading and an empty state.
  await expect(
    main.getByRole('heading', { level: 1, name: /Subnames$/ }),
  ).toBeVisible({ timeout: 60_000 })
  await expect(
    main.getByText(/^No subnames yet$/).or(main.getByRole('table')),
  ).toBeVisible({ timeout: 60_000 })
  await check('Create subname', 'creating a subname')
}

/** Each manager route refuses the connected wallet when opened by URL. */
async function expectRoutesRefuse(page: Page, name: string, who: string) {
  await page.goto(`${PORTAL_APP_URL}/${name}/edit-records`)
  await expect(
    page.locator('main').getByText('Permission Denied'),
    `editing records must refuse ${who}`,
  ).toBeVisible({ timeout: 60_000 })
  await page.goto(`${PORTAL_APP_URL}/${name}/change-resolver`)
  await expect(
    page.locator('main').getByText('Permission Denied'),
    `changing the resolver must refuse ${who}`,
  ).toBeVisible({ timeout: 60_000 })
  await expect(page.locator('#resolver-address')).toHaveCount(0)
  await page.goto(`${PORTAL_APP_URL}/${name}/create-subname`)
  await expect(
    page.getByText('Only its owner can create subnames'),
    `creating a subname must refuse ${who}`,
  ).toBeVisible({ timeout: 60_000 })
  await expect(page.locator('#label')).toHaveCount(0)
}

/**
 * As the connected wallet, through the app: saves a text record, creates a
 * subname and changes the resolver, each checked on chain. Starts anywhere
 * under the name and uses the sidebar.
 */
async function useManagerActions(
  page: Page,
  wallet: Web3ProviderBackend,
  name: string,
  manager: Address,
) {
  const main = page.locator('main')
  const value = `set by ${manager.slice(0, 8)}`

  await sidebarLink(page, 'Records').click()
  await iconLink(main, 'Edit records').click()
  await page.getByLabel('Type').selectOption('text')
  await page.getByLabel('Key').fill('description')
  await page.getByLabel('Value').fill(value)
  await page.getByRole('button', { name: 'Add record' }).click()
  await page.getByRole('button', { name: /Save \d+ change/ }).click()
  await finishTransaction(page, wallet)
  // Each flow redirects on its own once Done is pressed; wait for it so the
  // redirect cannot land in the middle of the next form.
  await expect(page).toHaveURL(`${PORTAL_APP_URL}/${name}/records`, {
    timeout: 30_000,
  })
  await expect
    .poll(() => readText(name, 'description'), {
      message: 'the record the manager saved must be on the resolver',
      timeout: 60_000,
    })
    .toBe(value)

  const label = `sub${Date.now().toString(36)}`
  await sidebarLink(page, 'Subnames').click()
  await iconLink(main, 'Create subname').click()
  await page.locator('#label').fill(label)
  const create = main.getByRole('button', {
    name: 'Create subname',
    exact: true,
  })
  await expect(create).toBeEnabled({ timeout: 30_000 })
  await create.click()
  await finishTransaction(page, wallet)
  await expect
    .poll(async () => (await readManager(`${label}.${name}`)).toLowerCase(), {
      message: 'the subname the manager created must be in the registry',
      timeout: 60_000,
    })
    .toBe(manager.toLowerCase())
  // Created, the app opens the subname; its breadcrumb leads back in-app.
  await expect(page).toHaveURL(`${PORTAL_APP_URL}/${label}.${name}`, {
    timeout: 30_000,
  })
  await main.getByRole('link', { name, exact: true }).first().click()
  await expect(page).toHaveURL(`${PORTAL_APP_URL}/${name}`)

  await sidebarLink(page, 'Resolver').click()
  await iconLink(main, 'Change resolver').click()
  await page.locator('#resolver-address').fill(CERTIFIED_V1_RESOLVER)
  const save = page.getByRole('button', { name: 'Save changes' })
  await expect(save).toBeEnabled({ timeout: 30_000 })
  await save.click()
  await finishTransaction(page, wallet)
  await expect(page).toHaveURL(`${PORTAL_APP_URL}/${name}/resolver`, {
    timeout: 30_000,
  })
  await expect
    .poll(async () => (await readResolver(name)).toLowerCase(), {
      message: 'the resolver the manager chose must be in the registry',
      timeout: 60_000,
    })
    .toBe(CERTIFIED_V1_RESOLVER.toLowerCase())
}

test.describe('A V1 name’s manager powers follow a manager change (WEB-2177)', () => {
  const SEED = { texts: [{ key: 'description', value: 'seed' }] }

  test('after the registrant hands the role on, the new manager edits records, the resolver and subnames, and the registrant cannot', async ({
    portalPage: page,
    wallet,
    wallets,
    accounts,
  }) => {
    test.setTimeout(420_000)
    await connectWithHeadlessWallet(page, wallet)
    const newManager = accounts.getAddress('user3')
    const makeV1Name = createMakeV1Name({
      userAccount: privateKeyToAccount(accounts.getPrivateKey('user')),
    })
    const name = await makeV1Name({
      label: 'cm-pow',
      type: 'unwrapped',
      records: SEED,
    })

    await page.goto(`${PORTAL_APP_URL}/${name}/ownership`)
    await changeManagerLink(page).click({ timeout: 60_000 })
    await managerInput(page).fill(newManager)
    await expect(submitButton(page)).toBeEnabled({ timeout: 30_000 })
    await submitButton(page).click()
    await driveTransactionsToSuccess(page, wallet, [changeManagerTxId(name)])
    await expect(page).toHaveURL(`${PORTAL_APP_URL}/${name}/ownership`)
    expect((await readManager(name)).toLowerCase()).toBe(
      newManager.toLowerCase(),
    )

    // Same session, no reload: the registrant keeps only Reclaim.
    await expect(
      reclaimButton(page),
      'the registrant can still take the role back',
    ).toBeVisible({ timeout: 60_000 })
    await expectManagerActions(page, false, 'the registrant after handing on')
    await expectRoutesRefuse(page, name, 'the registrant after handing on')

    await wallets.switchTo('user3')
    await expectManagerActions(page, true, 'the new manager')
    await useManagerActions(page, wallet, name, newManager)
  })

  test('a manager-only wallet that hands the role on loses records, resolver and subnames', async ({
    portalPage: page,
    wallet,
    wallets,
    accounts,
  }) => {
    test.setTimeout(300_000)
    await connectWithHeadlessWallet(page, wallet)
    const ownerKey = accounts.getPrivateKey('user')
    const makeV1Name = createMakeV1Name({
      userAccount: privateKeyToAccount(ownerKey),
    })
    const name = await makeV1Name({
      label: 'cm-powm',
      type: 'unwrapped',
      records: SEED,
    })
    await setManager(ownerKey, name, accounts.getAddress('user2'))

    await wallets.switchTo('user2')
    await page.goto(`${PORTAL_APP_URL}/${name}/ownership`)
    await expect(changeManagerLink(page)).toBeVisible({ timeout: 60_000 })
    // Control: the same wallet is offered every action while it manages.
    await expectManagerActions(page, true, 'the manager')

    await sidebarLink(page, 'Ownership').click()
    await changeManagerLink(page).click({ timeout: 60_000 })
    await managerInput(page).fill(accounts.getAddress('user3'))
    await expect(submitButton(page)).toBeEnabled({ timeout: 30_000 })
    await submitButton(page).click()
    await driveTransactionsToSuccess(page, wallet, [changeManagerTxId(name)])
    await expect(page).toHaveURL(`${PORTAL_APP_URL}/${name}/ownership`)
    expect((await readManager(name)).toLowerCase()).toBe(
      accounts.getAddress('user3').toLowerCase(),
    )

    await expectManagerActions(page, false, 'the former manager')
    await expectRoutesRefuse(page, name, 'the former manager')
  })

  test('after a reclaim the registrant edits records, the resolver and subnames, and the former manager cannot', async ({
    portalPage: page,
    wallet,
    wallets,
    accounts,
  }) => {
    test.setTimeout(420_000)
    await connectWithHeadlessWallet(page, wallet)
    const owner = accounts.getAddress('user')
    const ownerKey = accounts.getPrivateKey('user')
    const makeV1Name = createMakeV1Name({
      userAccount: privateKeyToAccount(ownerKey),
    })
    const name = await makeV1Name({
      label: 'cm-powr',
      type: 'unwrapped',
      records: SEED,
    })
    await setManager(ownerKey, name, accounts.getAddress('user3'))

    // Control: the registrant without the manager role is refused.
    await page.goto(`${PORTAL_APP_URL}/${name}/ownership`)
    await expect(reclaimButton(page)).toBeVisible({ timeout: 60_000 })
    await expectManagerActions(page, false, 'the registrant before reclaiming')

    await sidebarLink(page, 'Ownership').click()
    await reclaimButton(page).click({ timeout: 60_000 })
    await finishTransaction(page, wallet)
    await expect
      .poll(async () => (await readManager(name)).toLowerCase(), {
        message: 'the reclaim must land',
        timeout: 60_000,
      })
      .toBe(owner.toLowerCase())

    // Same session, no reload.
    await expectManagerActions(page, true, 'the registrant after reclaiming')

    // Checked before the registrant's writes, while the name still has its
    // seeded record: a resolver with none renders no table to wait on.
    await wallets.switchTo('user3')
    await expectManagerActions(page, false, 'the former manager')
    await expectRoutesRefuse(page, name, 'the former manager')

    await wallets.switchTo('user')
    await page.goto(`${PORTAL_APP_URL}/${name}`)
    await useManagerActions(page, wallet, name, owner)
  })
})
