/**
 * Set primary name from the Explorer (WEB-1545, #1884).
 *
 * Before #1884 the Explorer had no way to make a name your primary name: the
 * name page and My names offered only Extend. #1884 adds "Set primary name" to
 * the name page header and, for exactly one selected row on your own My names
 * list, next to Extend. It shows only to the name's owner (or a holder of
 * `ROLE_SET_ADDRESS`), and plans up to three L1 writes from the connected
 * account: `setAddr`/`setAddress` when the name doesn't already resolve to the
 * account, `DefaultReverseRegistrar.setName`, and `ReverseRegistrar.setName`
 * only when an `addr.reverse` entry exists, since that entry shadows
 * `default.reverse` for coin 60 (ENSIP-19).
 *
 * The PR's unit tests cover `getPrimaryNamePlan` with hand-written inputs and
 * mock the hook in both routes. What they cannot reach, and these tests do:
 * - the live reads that feed the plan (ownership, the coin-60 record, the
 *   `addr.reverse` resolver, the current primary name) on a real fork;
 * - the writes landing: the oracle is the UniversalResolver's reverse lookup
 *   (`getName`, forward-verified), plus the exact step ids the modal ran;
 * - an `addr.reverse` entry that really shadows the default (asserted before
 *   the flow), so a plan that skipped that write would leave the old name;
 * - the My names toolbar and the modal it shares with Extend;
 * - a wallet switch while the flow is open.
 *
 * The headless wallet has no EIP-5792 `wallet_sendCalls`, so every flow here
 * takes the sequential path. The bundled path is covered only by the PR's
 * `shouldBundlePrimaryNameCalls` unit test.
 */

import { ensL1Contracts, supportedL1Chains } from '@ensdomains/ensjs/chain'
import { getName, getResolver } from '@ensdomains/ensjs/public'
import { setRecords } from '@ensdomains/ensjs/wallet/v2'
import type { Page } from '@playwright/test'
import {
  type Address,
  createWalletClient,
  type Hash,
  http,
  namehash,
  parseAbi,
  zeroAddress,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import {
  connectWithHeadlessWallet,
  expect,
  test,
} from '../../../fixtures/playwright.portal.fixture.js'
import { publicClient, walletClient } from '../../../helpers/anvil-client.js'
import { driveTransactionsToSuccess } from '../../../helpers/transaction-modal.js'

const PORTAL_APP_URL = process.env.PORTAL_APP_URL ?? 'http://localhost:3001'

// The Sepolia registrars the portal writes to: `DEFAULT_REVERSE_REGISTRAR_ADDRESS`
// and `getRegistrarAddress(60, 'sepolia')`. Read from ensjs, not hardcoded.
const ensContracts = ensL1Contracts[supportedL1Chains.sepolia]
const DEFAULT_REVERSE_REGISTRAR =
  ensContracts.ensDefaultReverseRegistrar.address
const ADDR_REVERSE_REGISTRAR = ensContracts.ensReverseRegistrar.address
const LEGACY_REGISTRY = ensContracts.ensLegacyRegistry.address

const REVERSE_ABI = parseAbi([
  'function setName(string name) returns (bytes32)',
  'function claimWithResolver(address owner, address resolver) returns (bytes32)',
])
const REGISTRY_ABI = parseAbi([
  'function resolver(bytes32 node) view returns (address)',
])
const NAME_ABI = parseAbi(['function name(bytes32 node) view returns (string)'])

type PrimaryNameCall = 'forward' | 'default-reverse' | 'addr-reverse'

const ownerClient = (privateKey: Hash) =>
  createWalletClient({
    account: privateKeyToAccount(privateKey),
    chain: walletClient.chain,
    transport: http(process.env.ANVIL_RPC_URL ?? 'http://127.0.0.1:8545'),
  })

async function send(
  privateKey: Hash,
  to: Address,
  functionName: 'setName' | 'claimWithResolver',
  args: readonly unknown[],
) {
  const hash = await ownerClient(privateKey).writeContract({
    address: to,
    abi: REVERSE_ABI,
    functionName,
    args: args as never,
  })
  await publicClient.waitForTransactionReceipt({ hash })
}

/** Point `name`'s coin-60 record at `value`, signed by the name's owner. */
async function seedEthAddress(name: string, value: Address, ownerKey: Hash) {
  const resolverAddress = await getResolver(
    publicClient as never,
    {
      name,
    } as never,
  )
  if (!resolverAddress) throw new Error(`${name} has no resolver`)
  const hash = await setRecords(ownerClient(ownerKey), {
    name,
    resolverAddress,
    coins: [{ coin: 60, value }],
  })
  await publicClient.waitForTransactionReceipt({ hash })
}

const addrReverseNode = (address: Address) =>
  namehash(`${address.slice(2).toLowerCase()}.addr.reverse`)

const readAddrReverseResolver = (address: Address) =>
  publicClient.readContract({
    address: LEGACY_REGISTRY,
    abi: REGISTRY_ABI,
    functionName: 'resolver',
    args: [addrReverseNode(address)],
  })

/** The forward-verified primary name, as the UniversalResolver reports it. */
const readPrimary = async (address: Address) => {
  const result = (await getName(
    publicClient as never,
    {
      address,
    } as never,
  )) as { name: string; match: boolean } | null
  return result && { name: result.name, match: result.match }
}

/** Clear both reverse records so the next test starts from no primary name. */
async function resetReverse(address: Address, privateKey: Hash) {
  await send(privateKey, DEFAULT_REVERSE_REGISTRAR, 'setName', [''])
  if ((await readAddrReverseResolver(address)) !== zeroAddress)
    await send(privateKey, ADDR_REVERSE_REGISTRAR, 'claimWithResolver', [
      address,
      zeroAddress,
    ])
}

const stepId = (name: string, call: PrimaryNameCall) =>
  `set-primary-name-${name}-${call}`

/**
 * Records every set-primary-name step that logged success, so a test can
 * assert the exact plan rather than "the expected steps, plus maybe others".
 */
function recordSteps(page: Page, name: string) {
  const steps = new Set<string>()
  const pattern = new RegExp(
    `Transaction set-primary-name-${name.replace(/\./g, '\\.')}-(\\S+?)(--\\S+)? state: success`,
  )
  page.on('console', (msg) => {
    const match = pattern.exec(msg.text())
    if (match) steps.add(match[1])
  })
  return () => [...steps].sort()
}

const setPrimaryButton = (page: Page) =>
  page.getByRole('main').getByRole('button', { name: 'Set primary name' })

/** Load a name page and wait for a positive sign the header has settled. */
async function openNamePage(page: Page, name: string) {
  await page.goto(`${PORTAL_APP_URL}/${name}`)
  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { name })).toBeVisible({
    timeout: 60_000,
  })
  await expect(main.getByText('Owner', { exact: true })).toBeVisible({
    timeout: 30_000,
  })
}

/**
 * The button waits on several reads, so "absent" is only meaningful once it
 * has had the time to appear. Held for the window the visible case needs.
 */
async function expectNoSetPrimary(page: Page) {
  await page.waitForTimeout(8_000)
  await expect(setPrimaryButton(page)).toHaveCount(0)
}

const selectRow = (page: Page, name: string) =>
  page
    .getByRole('row')
    .filter({ hasText: name })
    .getByRole('checkbox', { name: 'Select row' })

test.describe('Set primary name from the Explorer (WEB-1545)', () => {
  test.describe.configure({ timeout: 300_000 })

  test.afterEach(async ({ accounts }) => {
    await resetReverse(
      accounts.getAddress('user'),
      accounts.getPrivateKey('user'),
    )
  })

  test('an owner sets a name that does not resolve to them: ETH address, then default.reverse', {
    tag: ['@smoke'],
  }, async ({ portalPage: page, wallet, accounts, makeName }) => {
    const user = accounts.getAddress('user')
    const name = await makeName({
      label: 'pn-owner',
      owner: 'user',
      records: [{ key: 'description', value: 'primary-name e2e' }],
    })
    expect(await readPrimary(user)).toBeNull()
    const steps = recordSteps(page, name)

    await connectWithHeadlessWallet(page, wallet)
    await openNamePage(page, name)
    await expect(setPrimaryButton(page)).toBeVisible({ timeout: 30_000 })
    await setPrimaryButton(page).click()

    const dialog = page.locator('[data-slot="dialog-content"]')
    await expect(dialog.getByText('Set ETH address')).toBeVisible()
    await expect(dialog.getByText('Set default primary name')).toBeVisible()
    await expect(dialog.getByText('Set Ethereum primary name')).toHaveCount(0)

    await driveTransactionsToSuccess(page, wallet, [
      stepId(name, 'forward'),
      stepId(name, 'default-reverse'),
    ])
    expect(steps()).toEqual(['default-reverse', 'forward'])

    // Both directions on chain: the name resolves to the wallet, and the
    // wallet's forward-verified reverse lookup returns the name.
    expect(await readPrimary(user)).toEqual({ name, match: true })

    // Already primary: the button goes, Extend stays.
    await openNamePage(page, name)
    await expect(
      page.getByRole('main').getByRole('button', { name: 'Extend' }),
    ).toBeVisible()
    await expectNoSetPrimary(page)
  })

  test('replaces an existing primary name with one already pointing at the wallet in one write', async ({
    portalPage: page,
    wallet,
    accounts,
    makeName,
  }) => {
    const user = accounts.getAddress('user')
    const userKey = accounts.getPrivateKey('user')
    const records = [{ key: 'description', value: 'primary-name e2e' }]
    const previous = await makeName({
      label: 'pn-prev',
      owner: 'user',
      records,
    })
    const next = await makeName({ label: 'pn-next', owner: 'user', records })
    await seedEthAddress(previous, user, userKey)
    await seedEthAddress(next, user, userKey)
    await send(userKey, DEFAULT_REVERSE_REGISTRAR, 'setName', [previous])
    expect(await readPrimary(user)).toEqual({ name: previous, match: true })
    const steps = recordSteps(page, next)

    await connectWithHeadlessWallet(page, wallet)
    await openNamePage(page, next)
    await expect(setPrimaryButton(page)).toBeVisible({ timeout: 30_000 })
    await setPrimaryButton(page).click()
    await driveTransactionsToSuccess(page, wallet, [
      stepId(next, 'default-reverse'),
    ])
    expect(steps()).toEqual(['default-reverse'])
    expect(await readPrimary(user)).toEqual({ name: next, match: true })
  })

  test('also overwrites an addr.reverse entry, which would otherwise shadow the new name', async ({
    portalPage: page,
    wallet,
    accounts,
    makeName,
  }) => {
    const user = accounts.getAddress('user')
    const userKey = accounts.getPrivateKey('user')
    const records = [{ key: 'description', value: 'primary-name e2e' }]
    const stale = await makeName({ label: 'pn-stale', owner: 'user', records })
    const fallback = await makeName({
      label: 'pn-dflt',
      owner: 'user',
      records,
    })
    const name = await makeName({ label: 'pn-shadow', owner: 'user', records })
    await seedEthAddress(stale, user, userKey)
    await seedEthAddress(fallback, user, userKey)
    // Both entries set and both forward-verify; the UniversalResolver must
    // still answer with addr.reverse's. That is the shadow: a plan that wrote
    // only default.reverse would leave `stale` as the primary name.
    await send(userKey, DEFAULT_REVERSE_REGISTRAR, 'setName', [fallback])
    await send(userKey, ADDR_REVERSE_REGISTRAR, 'setName', [stale])
    expect(await readAddrReverseResolver(user)).not.toBe(zeroAddress)
    expect(await readPrimary(user)).toEqual({ name: stale, match: true })
    const steps = recordSteps(page, name)

    await connectWithHeadlessWallet(page, wallet)
    await openNamePage(page, name)
    await expect(setPrimaryButton(page)).toBeVisible({ timeout: 30_000 })
    await setPrimaryButton(page).click()
    const dialog = page.locator('[data-slot="dialog-content"]')
    await expect(dialog.getByText('Set Ethereum primary name')).toBeVisible()
    await driveTransactionsToSuccess(page, wallet, [
      stepId(name, 'forward'),
      stepId(name, 'default-reverse'),
      stepId(name, 'addr-reverse'),
    ])
    expect(steps()).toEqual(['addr-reverse', 'default-reverse', 'forward'])

    expect(await readPrimary(user)).toEqual({ name, match: true })
    const addrReverseResolver = await readAddrReverseResolver(user)
    expect(
      await publicClient.readContract({
        address: addrReverseResolver,
        abi: NAME_ABI,
        functionName: 'name',
        args: [addrReverseNode(user)],
      }),
    ).toBe(name)
  })

  test('is offered only to an account that can point the name at itself', async ({
    portalPage: page,
    wallet,
    wallets,
    accounts,
    makeName,
  }) => {
    const user = accounts.getAddress('user')
    const records = [{ key: 'description', value: 'primary-name e2e' }]
    const owned = await makeName({ label: 'pn-vis', owner: 'user', records })
    // Owned by someone else but pointing at the visitor: its owner could point
    // it at anyone, so that alone is no reason to offer it.
    const pointsAtVisitor = await makeName({
      label: 'pn-points',
      owner: 'user2',
      records,
    })
    await seedEthAddress(pointsAtVisitor, user, accounts.getPrivateKey('user2'))
    // Owned, but on the shared PublicResolver the V2 owner cannot write, with
    // no address record: no write would make it resolve to the owner.
    const unwritable = await makeName({ label: 'pn-unwritable', owner: 'user' })

    // Disconnected.
    await openNamePage(page, owned)
    await expectNoSetPrimary(page)

    // Positive control: the owner sees it on the same page.
    await connectWithHeadlessWallet(page, wallet)
    await openNamePage(page, owned)
    await expect(setPrimaryButton(page)).toBeVisible({ timeout: 30_000 })

    await openNamePage(page, pointsAtVisitor)
    await expectNoSetPrimary(page)

    await openNamePage(page, unwritable)
    await expectNoSetPrimary(page)

    // A stranger on the owner's name.
    await wallets.switchTo('stranger')
    await openNamePage(page, owned)
    await expectNoSetPrimary(page)
  })

  test('closes the open flow when the wallet switches, and sends nothing', async ({
    portalPage: page,
    wallet,
    wallets,
    accounts,
    makeName,
  }) => {
    const name = await makeName({
      label: 'pn-switch',
      owner: 'user',
      records: [{ key: 'description', value: 'primary-name e2e' }],
    })
    await connectWithHeadlessWallet(page, wallet)
    await openNamePage(page, name)
    await expect(setPrimaryButton(page)).toBeVisible({ timeout: 30_000 })
    await setPrimaryButton(page).click()
    const dialog = page.locator('[data-slot="dialog-content"]')
    await expect(dialog.getByText('Set default primary name')).toBeVisible()

    await wallets.switchTo('stranger')
    await expect(dialog).not.toBeVisible({ timeout: 15_000 })
    await expect(setPrimaryButton(page)).toHaveCount(0, { timeout: 15_000 })
    expect(await readPrimary(accounts.getAddress('user'))).toBeNull()
    expect(await readPrimary(accounts.getAddress('user3'))).toBeNull()
  })

  test('My names: one selected row on your own list offers it beside Extend', async ({
    portalPage: page,
    wallet,
    accounts,
    makeName,
  }) => {
    const user = accounts.getAddress('user')
    const records = [{ key: 'description', value: 'primary-name e2e' }]
    const first = await makeName({ label: 'pn-list-a', owner: 'user', records })
    const second = await makeName({
      label: 'pn-list-b',
      owner: 'user',
      records,
    })
    const theirs = await makeName({
      label: 'pn-list-c',
      owner: 'user2',
      records,
    })
    const steps = recordSteps(page, first)
    await connectWithHeadlessWallet(page, wallet)

    await page.goto(`${PORTAL_APP_URL}/addr/${user}/names`)
    const main = page.getByRole('main')
    await expect(main.getByRole('link', { name: second })).toBeVisible({
      timeout: 60_000,
    })
    const shortcut = main.getByRole('button', { name: 'Set primary name' })
    const extend = main.getByRole('button', { name: 'Extend' })

    await selectRow(page, first).check()
    await expect(extend).toBeVisible()
    await expect(shortcut).toBeVisible({ timeout: 30_000 })

    await selectRow(page, second).check()
    await expect(page.getByText('2 selected')).toBeVisible()
    await expect(shortcut).toHaveCount(0)

    await selectRow(page, second).uncheck()
    await expect(shortcut).toBeVisible({ timeout: 30_000 })

    // Opened and closed with nothing sent, its steps must not leak into the
    // Extend modal, which shares the one modal state.
    await shortcut.click()
    const dialog = page.locator('[data-slot="dialog-content"]')
    await expect(dialog.getByText('Set default primary name')).toBeVisible()
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).not.toBeVisible()
    await extend.click()
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText(first)).toBeVisible()
    await expect(
      dialog.getByText(/Set (ETH address|default primary name)/),
    ).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).not.toBeVisible()

    // The legitimate end-to-end path from the list.
    await shortcut.click()
    await driveTransactionsToSuccess(page, wallet, [
      stepId(first, 'forward'),
      stepId(first, 'default-reverse'),
    ])
    expect(steps()).toEqual(['default-reverse', 'forward'])
    expect(await readPrimary(user)).toEqual({ name: first, match: true })

    // Someone else's list: one selected row, Extend shown, no shortcut.
    await page.goto(
      `${PORTAL_APP_URL}/addr/${accounts.getAddress('user2')}/names`,
    )
    await expect(main.getByRole('link', { name: theirs })).toBeVisible({
      timeout: 60_000,
    })
    await selectRow(page, theirs).check()
    await expect(extend).toBeVisible()
    await expectNoSetPrimary(page)
  })
})
