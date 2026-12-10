import { ensL1Contracts, supportedL1Chains } from '@ensdomains/ensjs/chain'
import { permissionedRegistryGetExpirySnippet } from '@ensdomains/ensjs-abi/v2'
import { ethRegistrarRenewSnippet } from '@ensdomains/ensjs-abi/v2/ethRegistrar'
import {
  type Web3ProviderBackend,
  Web3RequestKind,
} from '@ensdomains/headless-web3-provider'
import { expect, type Page, type Route } from '@playwright/test'
import {
  type Account,
  type Address,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  type Hex,
  keccak256,
  maxUint64,
  maxUint256,
  namehash,
  parseAbi,
  parseEther,
  toFunctionSelector,
  toHex,
  zeroHash,
} from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { getDestinationContracts } from '../../../../packages/smart-account/src/providers/rhinestone/manifest.ts'
import {
  createMakeSubname,
  registerSubname,
} from '../../../fixtures/makeSubname.js'
import {
  createMakeV1Name,
  V1_BASE_REGISTRAR,
  V1_ENS_REGISTRY,
  V1_PUBLIC_RESOLVER,
} from '../../../fixtures/makeV1Name.js'
import { makeV1RegistrySubname } from '../../../fixtures/makeV1RegistrySubname.js'
import { makeV1Subname } from '../../../fixtures/makeV1Subname.js'
import {
  STANDALONE_HCA,
  type V2NameConfig,
} from '../../../fixtures/makeV2Name.js'
import {
  authorizeTransaction,
  connectHeadless,
  overrideManagerFeatureFlags,
  PROFILE_FEATURE_FLAGS,
  test,
  waitForManagerFeatureFlagOverride,
} from '../../../fixtures/playwright.manager.fixture.js'
import {
  publicClient,
  testClient,
  walletClient,
} from '../../../helpers/anvil-client.js'
import {
  isRealBigname,
  waitForBignameBlock,
} from '../../../helpers/bigname-sync.js'
import { preserveWalletRpcErrors } from '../../../helpers/headless-wallet-errors.js'
import { waitForIndexedName } from '../../../helpers/indexer-sync.js'
import {
  authorizeTransactionsWhile,
  clickThroughEnableSessions,
  dismissBackendAuthModal,
} from '../../../helpers/manager-auth.js'
import { readPrimaryName } from '../../../helpers/primary-name.js'
import {
  goToEditProfile,
  goToProfile,
  renewFor28Days,
  saveProfileChanges,
  waitForProfileUpdated,
} from '../../../helpers/profile-helpers.js'

const MANAGER_APP_URL = process.env.MANAGER_APP_URL ?? 'http://localhost:3000'

const ETH_REGISTRY =
  ensL1Contracts[supportedL1Chains.sepolia].ensRegistry.address
const ETH_REGISTRAR =
  ensL1Contracts[supportedL1Chains.sepolia].ensEthRegistrar.address
// The USDC the app pays with: ensjs's MockUSDC on Sepolia, an OZ ERC20 that
// keeps balances at slot 0.
const USDC = getDestinationContracts(supportedL1Chains.sepolia).usdc
const USDC_BALANCE_SLOT = 0n
const ERC20_ABI = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address to, uint256 amount) returns (bool)',
  'function approve(address spender, uint256 amount) returns (bool)',
])

/** On-chain expiry (seconds) for a 2LD `label`, per the current V2 registry. */
function readExpiry(label: string): Promise<bigint> {
  return publicClient.readContract({
    address: ETH_REGISTRY,
    abi: permissionedRegistryGetExpirySnippet,
    functionName: 'getExpiry',
    args: [BigInt(keccak256(toHex(label)))],
  })
}

// The manager's hold on just-saved records (PENDING_RECORDS_HOLD_MS in pendingProfileRecords.ts).
const PENDING_RECORDS_HOLD_MS = 60_000

test.describe('ENS profile', () => {
  test.describe.configure({ timeout: 300_000 })

  test('add lots of records to profile', {
    tag: ['@smoke'],
  }, async ({ profileConnectedPage: page, makeV2Name, wallet }) => {
    const name = await makeV2Name({ label: 'profileadd' })
    console.log(`[profile] name for add-records test: ${name}`)

    await goToEditProfile(page, name)

    // --- General tab (default) ---
    // Description and Custom link are visible by default; fill them directly.
    await page.getByPlaceholder('Description').fill('This is a test bio')
    await page
      .getByPlaceholder('https://yourwebsite.com')
      .fill('https://example.com')

    // --- Contact tab ---
    await page.getByRole('tab', { name: 'Contact' }).click()

    // E-mail is not enabled by default — toggle its pill first.
    await page
      .getByRole('button', { name: 'E-mail' })
      .and(page.locator(':not([aria-pressed])'))
      .click()
    await page.getByLabel('E-mail', { exact: true }).fill('test@example.com')

    // GitHub is not enabled by default — toggle its pill first.
    await page
      .getByRole('button', { name: 'GitHub' })
      .and(page.locator(':not([aria-pressed])'))
      .click()
    await page.getByLabel('GitHub', { exact: true }).fill('ens-test-user')

    // Twitter is enabled by default — fill the already-visible input.
    await page.getByLabel('Twitter', { exact: true }).fill('ens_test_user')

    // In-place record writes are always a plain eth_sendTransaction from the
    // owner EOA, even in Rhinestone HCA mode — saveProfileChanges authorizes it.
    await saveProfileChanges(page, wallet)
    await waitForProfileUpdated(page)

    console.log(`[profile] ✅ Add lots of records succeeded for ${name}`)
  })

  test('records saved together all show right after publishing', async ({
    profileConnectedPage: page,
    makeV2Name,
    wallet,
    accounts,
    mockBigname,
  }) => {
    const name = await makeV2Name({ label: 'profiletogether' })

    await goToEditProfile(page, name)
    await page.getByRole('tab', { name: 'Contact' }).click()
    // Twitter is read on every profile load; Instagram only once indexed.
    await page.getByLabel('Twitter', { exact: true }).fill('together_x')
    await page
      .getByRole('button', { name: 'Instagram' })
      .and(page.locator(':not([aria-pressed])'))
      .click()
    await page.getByLabel('Instagram', { exact: true }).fill('together_ig')

    await saveProfileChanges(page, wallet)
    await waitForProfileUpdated(page)

    await expect(page.getByText('together_x')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText('together_ig')).toBeVisible({
      timeout: 10_000,
    })

    // bigname catches up: a fresh load, with no cache, reads both from the index.
    if (mockBigname.enabled) {
      mockBigname.removeName(name)
      mockBigname.addName({
        name,
        owner: accounts.getAddress('user'),
        records: [
          { key: 'com.twitter', value: 'together_x' },
          { key: 'com.instagram', value: 'together_ig' },
        ],
      })
    }
    await goToProfile(page, name)
    await expect(page.getByText('together_x')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText('together_ig')).toBeVisible({
      timeout: 10_000,
    })
  })

  test('saved records survive a stale read after the first refetch', async ({
    profileConnectedPage: page,
    makeV2Name,
    wallet,
  }) => {
    const name = await makeV2Name({ label: 'profilestale' })
    const beforeSave = toHex(await publicClient.getBlockNumber())

    await goToEditProfile(page, name)
    await page.getByRole('tab', { name: 'Contact' }).click()
    await page.getByLabel('Twitter', { exact: true }).fill('stale_x')
    await page
      .getByRole('button', { name: 'Instagram' })
      .and(page.locator(':not([aria-pressed])'))
      .click()
    await page.getByLabel('Instagram', { exact: true }).fill('stale_ig')
    await saveProfileChanges(page, wallet)
    await waitForProfileUpdated(page)
    await expect(page.getByText('stale_ig')).toBeVisible({ timeout: 10_000 })
    const savedAt = await page.evaluate(() => Date.now())
    // The app refetches on window focus once data is 30 seconds old, still inside the 60-second hold.
    // A real wait: fast-forwarding the browser clock let reads past the stale route below.
    await page.waitForTimeout(31_000)

    // From here every read is answered as of the block before the save, as a lagging RPC node would.
    const INSTAGRAM_KEY = toHex('com.instagram').slice(2)
    let recordReads = 0
    const toStaleRead = async (route: Route) => {
      const pin = (call: { method: string; params: unknown[] }) =>
        call.method === 'eth_call'
          ? {
              ...call,
              params: [call.params[0], beforeSave, ...call.params.slice(2)],
            }
          : call
      const body = route.request().postDataJSON()
      const response = await route.fetch({
        postData: JSON.stringify(
          Array.isArray(body) ? body.map(pin) : pin(body),
        ),
      })
      await route.fulfill({ response })
      // Count a read of the saved key once its stale answer has reached the page.
      if (route.request().postData()?.includes(INSTAGRAM_KEY)) recordReads += 1
    }
    await page.route('**/rpc', toStaleRead)
    await page.route('http://127.0.0.1:8545/**', toStaleRead)
    await page.evaluate(() =>
      window.dispatchEvent(new Event('visibilitychange')),
    )
    await expect.poll(() => recordReads, { timeout: 15_000 }).toBeGreaterThan(0)
    // Let the rest of the stale read land, then let the page render it before checking.
    await page.waitForLoadState('networkidle')
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          setTimeout(() => requestAnimationFrame(() => resolve()), 0),
        ),
    )

    await expect(page.getByText('stale_x')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText('stale_ig')).toBeVisible({ timeout: 10_000 })
    expect(
      (await page.evaluate(() => Date.now())) - savedAt,
      'the checks above ran after the hold had ended',
    ).toBeLessThan(PENDING_RECORDS_HOLD_MS)
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })

  test('a rejected save leaves the saved records as they were', async ({
    profileConnectedPage: page,
    makeV2Name,
    wallet,
  }) => {
    preserveWalletRpcErrors(wallet)
    const name = await makeV2Name({
      label: 'profilereject',
      records: [{ key: 'com.instagram', value: 'kept_ig' }],
    })

    await goToEditProfile(page, name)
    await page.getByRole('tab', { name: 'Contact' }).click()
    await page.getByLabel('Instagram', { exact: true }).fill('rejected_ig')
    await page.getByRole('button', { name: 'Preview' }).click()
    await page.getByRole('button', { name: 'Publish changes' }).click()
    await expect
      .poll(
        () => wallet.getPendingRequestCount(Web3RequestKind.SendTransaction),
        { timeout: 30_000 },
      )
      .toBeGreaterThanOrEqual(1)
    await wallet.reject(Web3RequestKind.SendTransaction)

    await expect(page.getByText('Cannot save profile')).toBeVisible({
      timeout: 15_000,
    })
    // The draft stays so the owner can publish again.
    await expect(
      page.getByRole('button', { name: 'Publish changes' }),
    ).toBeVisible()

    // Discarding shows the cached profile, which the rejected save never touched.
    await page.getByRole('button', { name: 'Discard' }).click()
    await expect(page.getByText('kept_ig')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText('rejected_ig')).toHaveCount(0)

    await goToProfile(page, name)
    await expect(page.getByText('kept_ig')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText('rejected_ig')).toHaveCount(0)
  })

  test('remove records from profile', async ({
    profileConnectedPage: page,
    makeV2Name,
    wallet,
  }) => {
    const name = await makeV2Name({ label: 'profilerem' })
    console.log(`[profile] name for remove-records test: ${name}`)

    // First pass — add a description and an e-mail record
    await goToEditProfile(page, name)

    // General tab: Description is visible by default.
    await page.getByPlaceholder('Description').fill('Bio to be removed')

    // Contact tab: E-mail is not enabled by default — toggle its pill first.
    await page.getByRole('tab', { name: 'Contact' }).click()
    await page
      .getByRole('button', { name: 'E-mail' })
      .and(page.locator(':not([aria-pressed])'))
      .click()
    await page.getByLabel('E-mail', { exact: true }).fill('remove@example.com')

    await saveProfileChanges(page, wallet)
    await waitForProfileUpdated(page)

    // Second pass — remove both records by clicking their active pills
    await goToEditProfile(page, name)

    // General tab: clicking the active "Description" pill clears its value.
    await page.getByRole('button', { name: 'Description' }).click()

    // Contact tab: clicking the active "E-mail" pill removes the record.
    await page.getByRole('tab', { name: 'Contact' }).click()
    await page
      .getByRole('button', { name: 'E-mail' })
      .and(page.locator(':not([aria-pressed])'))
      .click()

    await saveProfileChanges(page, wallet)
    await waitForProfileUpdated(page)

    // Verify they are gone on the view profile page
    await goToProfile(page, name)
    await expect(page.getByText('Bio to be removed')).not.toBeVisible()
    await expect(page.getByText('remove@example.com')).not.toBeVisible()

    console.log(`[profile] ✅ Remove records succeeded for ${name}`)
  })

  test('shows validation errors for invalid records', async ({
    profileConnectedPage: page,
    makeV2Name,
  }) => {
    const name = await makeV2Name({ label: 'profileval' })
    console.log(`[profile] name for validation-error test: ${name}`)

    await goToEditProfile(page, name)

    // General tab: Custom link is visible by default — fill with an invalid URL.
    // Validation fires immediately on change.
    // Spaces keep it invalid even with the https:// prefilled on focus
    await page.getByPlaceholder('https://yourwebsite.com').fill('not a url')
    await expect(
      page.getByText("Links can't contain spaces. Remove them and try again"),
    ).toBeVisible({ timeout: 10_000 })

    // Contact tab: enable E-mail then fill with an invalid address.
    await page.getByRole('tab', { name: 'Contact' }).click()
    await page
      .getByRole('button', { name: 'E-mail' })
      .and(page.locator(':not([aria-pressed])'))
      .click()
    await page.getByLabel('E-mail', { exact: true }).fill('not-an-email')
    await expect(page.getByText('Enter a valid email address')).toBeVisible({
      timeout: 10_000,
    })

    // Addresses tab: fill the ETH address with a non-address value.
    await page.getByRole('tab', { name: 'Addresses' }).click()
    await page.getByLabel('Your Ethereum Address').fill('not-an-address')
    await expect(page.getByText('Enter a valid Ethereum address')).toBeVisible({
      timeout: 10_000,
    })

    // Links tab: fill only the URL field with an invalid URL — the draft stays
    // a draft (title is empty) but validation still runs on non-empty drafts.
    await page.getByRole('tab', { name: 'Links' }).click()
    await page.getByRole('textbox', { name: 'Link 1 URL' }).fill('not a url')
    await expect(
      page.getByText("Links can't contain spaces. Remove them and try again"),
    ).toBeVisible({ timeout: 10_000 })

    console.log(`[profile] ✅ Validation errors correctly shown for ${name}`)
  })

  test('add and remove name from favourites', {
    tag: ['@scenario:H7'],
  }, async ({
    // Favorites require backend auth — the FavoriteButton's
    // `disabled` prop is bound to `useAtom(isBackendAuthed)` and
    // the API mutations call the deployed worker. Use the
    // sign-in fixture variant so the heart button is interactive.
    profileAuthenticatedPageWithBackend: page,
    makeV2Name,
  }) => {
    test.skip(
      process.env.E2E_MOCK_BIGNAME === 'true',
      'Requires real indexer (SSR bypasses Playwright mock)',
    )
    // Register with a record so the profile view page renders
    // (empty profiles redirect to /edit where there's no heart button)
    const name = await makeV2Name({
      label: 'profilefav',
      records: [{ key: 'description', value: 'favourite name' }],
    })
    console.log(`[profile] name for favourites test: ${name}`)

    // Navigate to the view profile page
    await goToProfile(page, name)
    await page.waitForTimeout(3_000)

    // Add to favourites — register the response listener BEFORE the click so we
    // never miss a fast response. The new profile view uses aria-labels
    // "Add favorite" / "Remove favorite" instead of a Lucide heart icon.
    await page
      .getByRole('button', { name: /(Add|Remove) favorite/ })
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 })

    // If already favourited from a previous retry, unfavourite first so the
    // dashboard assertion (name IN Favorites) is reliable.
    const isAlreadyFavourited = await page
      .getByRole('button', { name: 'Remove favorite' })
      .first()
      .isVisible()
    if (isAlreadyFavourited) {
      const removePrior = page.waitForResponse(
        (resp) =>
          resp.url().includes('/favorites') &&
          resp.request().method() === 'DELETE',
        { timeout: 10_000 },
      )
      await page
        .getByRole('button', { name: 'Remove favorite' })
        .first()
        .click()
      await removePrior
    }

    const addDone = page.waitForResponse(
      (resp) =>
        resp.url().includes('/favorites') && resp.request().method() === 'PUT',
      { timeout: 10_000 },
    )
    await page.getByRole('button', { name: 'Add favorite' }).first().click()
    await addDone

    // Verify name appears under the Favorites tab on the dashboard.
    // Search by name to avoid pagination hiding it on a later page — the
    // favorites list defaults to alphabetical sort, not recency.
    await page.goto(`${MANAGER_APP_URL}/dashboard`)
    await page.waitForLoadState('networkidle')
    await page.getByText('Favorites').click()
    await page.getByPlaceholder('Search my names').fill(name)
    await expect(page.getByText(name).first()).toBeVisible({ timeout: 10_000 })

    // Remove from favourites — listener registered before click, then wait for it
    await goToProfile(page, name)
    await page.waitForTimeout(3_000)
    await page
      .getByRole('button', { name: 'Remove favorite' })
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 })

    const removeDone = page.waitForResponse(
      (resp) =>
        resp.url().includes('/favorites') &&
        resp.request().method() === 'DELETE',
      { timeout: 10_000 },
    )
    await page.getByRole('button', { name: 'Remove favorite' }).first().click()
    await removeDone

    // Verify name is gone from the Favorites tab.
    await page.goto(`${MANAGER_APP_URL}/dashboard`)
    await page.waitForLoadState('networkidle')
    await page.getByText('Favorites').click()
    await page.waitForTimeout(2_000)
    await expect(page.getByText(name).first()).not.toBeVisible({
      timeout: 10_000,
    })

    console.log(`[profile] ✅ Favourites add/remove succeeded for ${name}`)
  })

  test('can favourite a name not owned by the user', {
    tag: ['@scenario:H7'],
  }, async ({
    // Same backend-auth requirement as the owned-name favorites
    // test above — see comment there.
    profileAuthenticatedPageWithBackend: page,
    makeV2Name,
  }) => {
    // Skip when indexer is mocked — page.goto('/dashboard') triggers SSR which
    // bypasses Playwright's route interceptor, causing the server to redirect to /.
    // The owned-name favourite test already covers the full favourite flow.
    test.skip(
      process.env.E2E_MOCK_BIGNAME === 'true',
      'Requires real indexer (SSR bypasses Playwright mock)',
    )

    // Register a name owned by a different account so the authenticated
    // user can favourite it without being the owner.
    const name = await makeV2Name({
      label: 'otherfav',
      owner: 'other',
      records: [{ key: 'description', value: "someone else's name" }],
    })
    console.log(`[profile] name for other-favourite test: ${name}`)

    await page.goto(`${MANAGER_APP_URL}/p/${name}`)
    await page.waitForLoadState('networkidle')
    await page.waitForTimeout(3_000)

    // Favourite it
    await page
      .getByRole('button', { name: 'Add favorite' })
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 })
    await page.getByRole('button', { name: 'Add favorite' }).first().click()
    await page.waitForTimeout(2_000)

    // Verify it appears in the Favorites tab on the dashboard.
    // Search by name to avoid pagination hiding it on a later page — the
    // favorites list defaults to alphabetical sort, not recency.
    await page.goto(`${MANAGER_APP_URL}/dashboard`)
    await page.waitForLoadState('networkidle')
    await page.getByText('Favorites').click()
    await page.getByPlaceholder('Search my names').fill(name)
    await expect(page.getByText(name).first()).toBeVisible({ timeout: 10_000 })

    // Remove from favourites — go back to the profile page and click the heart again
    await page.goto(`${MANAGER_APP_URL}/p/${name}`)
    await page.waitForLoadState('networkidle')
    await page.waitForTimeout(3_000)
    await page
      .getByRole('button', { name: 'Remove favorite' })
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 })
    await page.getByRole('button', { name: 'Remove favorite' }).first().click()
    await page.waitForTimeout(2_000)

    // Verify name is gone from the Favorites tab
    await page.goto(`${MANAGER_APP_URL}/dashboard`)
    await page.waitForLoadState('networkidle')
    await page.getByText('Favorites').click()
    await page.waitForTimeout(2_000)
    await expect(page.getByText(name)).not.toBeVisible({ timeout: 10_000 })

    console.log(
      `[profile] ✅ Favouriting a non-owned name succeeded for ${name}`,
    )
  })

  test('extend owned name by 28 days', {
    tag: ['@scenario:B1', '@smoke'],
  }, async ({ profileConnectedPage: page, makeV2Name, wallet }) => {
    const name = await makeV2Name({ label: 'extendowned' })
    const label = name.replace(/\.eth$/, '')
    console.log(`[profile] name for extend-owned test: ${name}`)

    const expiryBefore = await readExpiry(label)

    await goToProfile(page, name)
    await page.getByRole('link', { name: /renew/i }).click()
    await page.waitForLoadState('networkidle')
    await page.waitForTimeout(2_000)

    // renewFor28Days clicks "Pay", dismisses the
    // EnableSessions modal (HCA path), selects USDC, and awaits
    // "Renewal Complete!". On the HCA path USDC is authorized via an
    // EIP-2612 permit (eth_signTypedData_v4, auto-authorized) — no
    // eth_sendTransaction. Fire authorization in the background for
    // EOA-mode compatibility; the .catch absorbs the timeout.
    // 120 s budget: clickThroughEnableSessions inside renewFor28Days
    // blocks for up to 30 s in EOA mode before no-oping, so 60 s was
    // too tight — the USDC sendTransaction arrives ~35 s in.
    void authorizeTransaction(wallet, 120_000).catch(() => {})
    const expiry = await renewFor28Days(page)
    console.log(
      `[profile] ✅ Extend owned name by 28 days succeeded for ${name}, expires ${expiry}`,
    )

    // B1's oracle is the arithmetic itself — the UI showing the right date
    // string is not proof the registrar actually moved the expiry.
    const expiryAfter = await readExpiry(label)
    const TWENTY_EIGHT_DAYS = 28n * 24n * 60n * 60n
    expect(
      expiryAfter - expiryBefore,
      `expiry moved by ${expiryAfter - expiryBefore}s, expected exactly ${TWENTY_EIGHT_DAYS}s (28 days)`,
    ).toBe(TWENTY_EIGHT_DAYS)
  })

  test('renewing with no USDC: no payment can be made and the expiry does not move', {
    tag: ['@scenario:B12'],
  }, async ({ profileConnectedPage: page, makeV2Name, accounts }) => {
    const name = await makeV2Name({ label: 'b12-broke' })
    const label = name.replace(/\.eth$/, '')
    const expiryBefore = await readExpiry(label)

    // Stablecoin balances are read from the smart account's owner EOA
    // (useSmartAccountBalances). Measured: which EOA that is varies between
    // the headless wallet and the Para-embedded one, so park the USDC of
    // both with a third account and bring it back whatever happens.
    const payers = [
      privateKeyToAccount(accounts.getPrivateKey('user')),
      privateKeyToAccount(
        (process.env.ANVIL_PARA_PRIVATE_KEY ??
          '0x4d1cf5e322e2a7dbfc9e3eccde100ed93167879de7449d18872911ed3a957a81') as `0x${string}`,
      ),
    ]
    const parking = accounts.getAddress('user2') as Address
    const parkingAccount = privateKeyToAccount(accounts.getPrivateKey('user2'))
    const balances = await Promise.all(
      payers.map((p) =>
        publicClient.readContract({
          address: USDC,
          abi: ERC20_ABI,
          functionName: 'balanceOf',
          args: [p.address],
        }),
      ),
    )
    const move = async (
      from: ReturnType<typeof privateKeyToAccount>,
      to: Address,
      amount: bigint,
    ) => {
      if (amount === 0n) return
      const hash = await walletClient.sendTransaction({
        account: from,
        to: USDC,
        data: encodeFunctionData({
          abi: ERC20_ABI,
          functionName: 'transfer',
          args: [to, amount],
        }),
      })
      await publicClient.waitForTransactionReceipt({ hash })
    }
    for (const [i, payer] of payers.entries())
      await move(payer, parking, balances[i])
    // A dev build with VITE_TIME_TRAVEL tops the owner up to 10,000 USDC on
    // every load (anvilSetupOwner, through the /rpc proxy: an ERC20 mint, or
    // for Circle's USDC an anvil_setStorageAt of its balance slot) and may
    // ask the backend to fund it. Refuse exactly those, so the empty wallet
    // the test made is the wallet the page sees.
    const MINT = '40c10f19' // mint(address,uint256)
    await page.route('**/rpc', async (route) => {
      const body = route.request().postData() ?? ''
      if (!body.includes(MINT) && !body.includes('anvil_setStorageAt'))
        return route.fallback()
      const calls = JSON.parse(body)
      const reply = (c: { id: unknown }) => ({
        jsonrpc: '2.0',
        id: c.id,
        error: { code: -32000, message: 'mint blocked by e2e (B12)' },
      })
      return route.fulfill({
        json: Array.isArray(calls) ? calls.map(reply) : reply(calls),
      })
    })
    await page.route('**/wallet/fund', (route) =>
      route.fulfill({ json: { txHash: null } }),
    )
    // A previous renewal can leave spendable USDC in the HCA. The current
    // picker correctly uses that balance as well as the wallet's balance.
    const hcaSlot = keccak256(
      encodeAbiParameters(
        [{ type: 'address' }, { type: 'uint256' }],
        [STANDALONE_HCA, USDC_BALANCE_SLOT],
      ),
    )
    const hcaStorage = await publicClient.getStorageAt({
      address: USDC,
      slot: hcaSlot,
    })
    await testClient.setStorageAt({
      address: USDC,
      index: hcaSlot,
      value: toHex(0n, { size: 32 }),
    })
    try {
      await goToProfile(page, name)
      await page.getByRole('link', { name: /renew/i }).click()
      await page
        .getByRole('button', { name: 'Continue to payment', exact: true })
        .click()
      await clickThroughEnableSessions(page)
      // Every source the picker could pay from is empty.
      const fundingAddresses: Address[] = [
        ...payers.map((payer) => payer.address),
        STANDALONE_HCA,
      ]
      for (const address of fundingAddresses) {
        expect(
          await publicClient.readContract({
            address: USDC,
            abi: ERC20_ABI,
            functionName: 'balanceOf',
            args: [address],
          }),
          `empty funding precondition: ${address}`,
        ).toBe(0n)
      }
      // Since #1514 the picker drops the token row when nothing can pay, and
      // says so instead.
      const picker = page.getByRole('dialog')
      await expect(
        picker.getByText(
          'You do not have enough funds to complete this transaction.',
        ),
        'the shortfall is stated',
      ).toBeVisible({ timeout: 30_000 })
      await expect(
        picker.getByRole('button', {
          name: /^(renew name|sign approval)$/i,
        }),
        'no payment can be started',
      ).toBeDisabled()
      await expect(page.getByText('Renewal Complete!')).toHaveCount(0)
      expect(await readExpiry(label), 'nothing was renewed').toBe(expiryBefore)
    } finally {
      await testClient.setStorageAt({
        address: USDC,
        index: hcaSlot,
        value: hcaStorage ?? toHex(0n, { size: 32 }),
      })
      for (const [i, payer] of payers.entries())
        await move(parkingAccount, payer.address, balances[i])
    }
  })

  test('renewing from each entry point — profile, dashboard row, address page, deep link — lands on the same renewal and moves expiry the same', {
    tag: ['@scenario:B18'],
  }, async ({
    profileConnectedPage: page,
    makeV2Name,
    wallet,
    mockBigname,
    accounts,
  }) => {
    test.setTimeout(600_000)
    test.skip(
      mockBigname.enabled,
      'the mock row offers no "Renew name" (it lacks the role data canRenew reads); the entry points are checked against the real index',
    )
    const owner = accounts.getAddress('user')
    // Stop browser dev-funding transactions while the fixture seeds names
    // using that same account. Each entry-point check navigates back below.
    await page.goto('about:blank')
    const tag = `b18${Date.now().toString(36)}`
    const routes = ['profile', 'dashboard', 'address', 'deeplink'] as const
    const names: Record<(typeof routes)[number], string> = {} as never
    for (const route of routes) {
      names[route] = await makeV2Name({ label: `${tag}${route}` })
    }
    await waitForBignameBlock()

    /** Open the row menu for `name` in a names list and choose "Renew name". */
    const renewFromRow = async (name: string) => {
      const search = page.getByPlaceholder(/Search/).last()
      if (await search.isVisible().catch(() => false)) await search.fill(tag)
      const more = page.getByRole('button', {
        name: `More options for ${name}`,
        exact: true,
      })
      await expect(more).toBeVisible({ timeout: 60_000 })
      await more.click()
      await page.getByRole('menuitem', { name: /Renew name/ }).click()
    }

    const enter: Record<
      (typeof routes)[number],
      (name: string) => Promise<void>
    > = {
      profile: async (name) => {
        await goToProfile(page, name)
        await page.getByRole('link', { name: /renew/i }).click()
      },
      dashboard: async (name) => {
        await page.goto(`${MANAGER_APP_URL}/dashboard`)
        await expect(
          page.getByRole('button', { name: /^Select all names$/ }),
        ).toBeVisible({ timeout: 60_000 })
        await renewFromRow(name)
      },
      address: async (name) => {
        await page.goto(`${MANAGER_APP_URL}/${owner}`)
        await renewFromRow(name)
      },
      deeplink: async (name) => {
        await page.goto(`${MANAGER_APP_URL}/renew/${name}`)
      },
    }

    for (const route of routes) {
      const name = names[route]
      const label = name.replace(/\.eth$/, '')
      const before = await readExpiry(label)
      await enter[route](name)
      await expect(
        page,
        `${route}: lands on the renewal for ${name}`,
      ).toHaveURL(new RegExp(`/renew/${name.replace(/\./g, '\\.')}$`), {
        timeout: 30_000,
      })
      await page.waitForLoadState('networkidle')
      // Answer every send this renewal asks for (a USDC approve may precede
      // the renew), and stop once it reports success.
      let isDone = false
      const authorizing = authorizeTransactionsWhile(page, wallet, () => isDone)
      try {
        await renewFor28Days(page)
      } finally {
        isDone = true
        await authorizing
      }
      expect(
        (await readExpiry(label)) - before,
        `${route}: the expiry moved by exactly 28 days`,
      ).toBe(28n * 24n * 60n * 60n)
    }
  })

  test('extend unowned name by 28 days', { tag: ['@scenario:B2'] }, async ({
    profileConnectedPage: page,
    makeV2Name,
    wallet,
  }) => {
    const name = await makeV2Name({ label: 'extendunowned', owner: 'other' })
    console.log(`[profile] name for extend-unowned test: ${name}`)

    await page.goto(`${MANAGER_APP_URL}/p/${name}`)
    await page.waitForLoadState('networkidle')
    await page.waitForTimeout(3_000)

    // For non-owners the new profile view shows a ThirdPartyRenewalDialog before
    // navigating — click the button to open it, then confirm with "I Understand".
    await page.getByRole('button', { name: /renew name/i }).click()
    await page.getByRole('link', { name: /i understand/i }).click()
    await page.waitForLoadState('networkidle')
    await page.waitForTimeout(2_000)

    // Same as the owned-name extend test: HCA path uses a permit (no
    // eth_sendTransaction). Fire authorization in the background for EOA
    // compatibility; 120 s for the same reason as above (extra navigation
    // via ThirdPartyRenewalDialog tightens the budget further).
    void authorizeTransaction(wallet, 120_000).catch(() => {})
    const expiry = await renewFor28Days(page)
    console.log(
      `[profile] ✅ Extend unowned name by 28 days succeeded for ${name}, expires ${expiry}`,
    )
  })

  /**
   * B3 — V2's grace period is 28 days (`V2_GRACE_PERIOD_DAYS`,
   * `apps/manager/src/features/grace/utils/gracePeriod.ts`). The oracle is
   * specifically that a grace-period renewal extends from the name's own
   * *stored* expiry, not from "now" — a real bug class, since "now" is always
   * later than a stored expiry that's already in the past, and the two are
   * easy to conflate when the UI computes a renewal window. Day 1 and day 27
   * bracket the window on both ends, per the catalogue.
   *
   * If the app used "now" instead, the +28-day delta below would not hold —
   * it would be inflated by however many days of grace had already elapsed —
   * which is exactly the failure this asserts against.
   *
   * Two literal `test()` calls, not a loop over a template-literal title:
   * `coverage/reconcile.ts`'s `scanSpec` reads titles statically from source
   * text, so a title built from an interpolated loop variable never matches
   * either concrete test playwright actually runs — both instances silently
   * report `excluded` instead of `PASS`. Caught the same way as last
   * iteration's apostrophe bug: a coverage-count mismatch, not an error.
   */
  async function extendsInGrace(
    page: Page,
    wallet: Web3ProviderBackend,
    makeV2Name: (config: V2NameConfig) => Promise<string>,
    daysSinceExpiry: number,
  ) {
    const name = await makeV2Name({
      label: `graceday${daysSinceExpiry}`,
      duration: -(daysSinceExpiry * 24 * 60 * 60),
    })
    const label = name.replace(/\.eth$/, '')
    console.log(
      `[profile] name for grace-day-${daysSinceExpiry} extend test: ${name}`,
    )

    const expiryBefore = await readExpiry(label)

    // Direct to `/renew/$name` rather than through the profile page's
    // "Renew" link: `apps/manager/src/routes/renew/$name.tsx`'s own loader
    // reads expiry straight from chain and is grace-aware (redirects to
    // `/register/$name` once past grace — that's B4's route, not B3's).
    // The profile route (`/p/$name`) renders "doesn't exist" for a
    // grace-period name — it isn't built to show one at all — so it isn't
    // a route this scenario can go through.
    await page.goto(`${MANAGER_APP_URL}/renew/${name}`)
    await page.waitForLoadState('networkidle')
    await page.waitForTimeout(2_000)

    // Same HCA-permit-vs-EOA-transaction accommodation as the other two
    // extend tests in this file.
    void authorizeTransaction(wallet, 120_000).catch(() => {})
    const expiry = await renewFor28Days(page)
    console.log(
      `[profile] ✅ Extend in grace (day ${daysSinceExpiry}) succeeded for ${name}, expires ${expiry}`,
    )

    const expiryAfter = await readExpiry(label)
    const TWENTY_EIGHT_DAYS = 28n * 24n * 60n * 60n
    expect(
      expiryAfter - expiryBefore,
      `expiry moved by ${expiryAfter - expiryBefore}s, expected exactly ${TWENTY_EIGHT_DAYS}s (28 days) from the ORIGINAL expiry — a renewal based on "now" instead would move it by a larger amount`,
    ).toBe(TWENTY_EIGHT_DAYS)
  }

  test('extends a name in grace (day 1) from its original expiry, not from now', {
    tag: ['@scenario:B3'],
  }, async ({ profileConnectedPage: page, makeV2Name, wallet }) => {
    await extendsInGrace(page, wallet, makeV2Name, 1)
  })

  test('extends a name in grace (day 27) from its original expiry, not from now', {
    tag: ['@scenario:B3'],
  }, async ({ profileConnectedPage: page, makeV2Name, wallet }) => {
    await extendsInGrace(page, wallet, makeV2Name, 27)
  })

  /**
   * B5 — the renewal calendar (`RenewToDatePopover`,
   * `apps/manager/src/features/bulk-renew/components/RenewToDatePopover.tsx`
   * — shared by bulk and single-name renewal) disables every day before
   * `minSelectableDate` (current expiry + the minimum renewal period) via
   * `disabled={(date) => date < minDate}`, which react-day-picker renders as
   * a real HTML `disabled` button attribute. The calendar opens on whichever
   * duration is already pre-selected (the default "1 year" tier), not on
   * its own minimum, and its "previous month" control stays enabled well
   * short of that boundary — so proving the boundary means navigating back
   * into it (via the caption's month/year selects, not repeated clicks —
   * `captionLayout="dropdown"`'s invisible overlay select intercepts the nav
   * button after a few clicks), not just checking the initial screen.
   */
  test('never offers a renewal date before the current expiry', {
    // Also B11's "connected" case: a connected user reaching this active
    // name entirely via the /renew/$name deep link (not the profile page).
    tag: ['@scenario:B5', '@scenario:B11'],
  }, async ({ profileConnectedPage: page, makeV2Name }) => {
    const name = await makeV2Name({ label: 'norollback' })
    console.log(`[profile] name for no-rollback calendar test: ${name}`)

    await page.goto(`${MANAGER_APP_URL}/renew/${name}`)
    await page.waitForLoadState('networkidle')
    await page.waitForTimeout(2_000)

    await page.getByRole('button', { name: /renew to date/i }).click()
    const calendar = page.locator('[data-slot="calendar"]')
    await calendar.waitFor({ state: 'visible' })

    // Earlier tests advance the local chain beyond wall time. Choose the
    // earliest year/month the control actually offers, then compare every
    // selectable date with this name's on-chain expiry.
    const year = calendar.getByLabel('Choose the Year')
    const firstYear = await year
      .locator('option:not([disabled])')
      .first()
      .getAttribute('value')
    expect(firstYear).not.toBeNull()
    await year.selectOption(firstYear as string)
    const month = calendar.getByLabel('Choose the Month')
    const firstMonth = await month
      .locator('option:not([disabled])')
      .first()
      .getAttribute('value')
    expect(firstMonth).not.toBeNull()
    await month.selectOption(firstMonth as string)
    const days = await calendar
      .locator('button[data-day]:enabled')
      .evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute('data-day')),
      )
    expect(days.length).toBeGreaterThan(0)
    const expiry = new Date(
      Number(await readExpiry(name.replace(/\.eth$/, ''))) * 1000,
    )
    const expiryDay = Date.UTC(
      expiry.getUTCFullYear(),
      expiry.getUTCMonth(),
      expiry.getUTCDate(),
    )
    for (const day of days) {
      const date = new Date(day as string)
      expect(
        Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()),
        `selectable date ${day} is not before expiry`,
      ).toBeGreaterThanOrEqual(expiryDay)
    }
  })

  /**
   * B11 (unregistered case) — an available (never registered) name has no
   * expiry, and `apps/manager/src/routes/renew/$name.tsx`'s loader redirects it
   * to registration rather than offering a renewal of nothing.
   */
  test('sends an unregistered name from the renew deep link to registration', {
    tag: ['@scenario:B11'],
  }, async ({ profileConnectedPage: page }) => {
    const unregisteredName = `b11-never-registered-${Date.now()}.eth`

    await page.goto(`${MANAGER_APP_URL}/renew/${unregisteredName}`)

    // The loader reads no expiry for a label that was never registered and
    // redirects to /register/$name (`routes/renew/$name.tsx`) — B11's oracle,
    // parity with ens-app-v3's renew deep link. This test used to expect the
    // route's error page, which only happened because the pre-bigname indexer
    // reported no v2 protocol for an available name.
    await expect(page).toHaveURL(
      new RegExp(`/register/${unregisteredName.replace(/\./g, '\\.')}$`),
      // A cold dev server compiles the register route on first use.
      { timeout: 30_000 },
    )
    await expect(
      page.getByRole('heading', { name: unregisteredName }),
    ).toBeVisible()
    await expect(
      page.getByRole('heading', { name: /can.t be renewed here/i }),
    ).toHaveCount(0)
  })

  /**
   * B11 (disconnected case) — the route's own loader reads expiry straight
   * from chain and does not gate on wallet connection, so a disconnected
   * visitor reaches the same renewal UI as a connected one; the gate is
   * lower, inside the payment step (`useSmartAccountContext().isConnected`,
   * same mechanism `TokenPickerContentBase` in registration checks).
   */
  test('offers a connect prompt, not a broken page, for a disconnected visitor', {
    tag: ['@scenario:B11'],
  }, async ({ page, makeV2Name }) => {
    const name = await makeV2Name({ label: 'b11disconnected' })
    console.log(`[profile] name for disconnected deep-link test: ${name}`)

    await page.goto(`${MANAGER_APP_URL}/renew/${name}`)
    await page.waitForLoadState('networkidle')

    // The page itself renders — the loader doesn't require a connection —
    // and the connect affordance appears where payment would otherwise be.
    await expect(page.getByText(name, { exact: false }).first()).toBeVisible({
      timeout: 15_000,
    })
    await expect(page.getByText(/connect/i).first()).toBeVisible({
      timeout: 15_000,
    })
  })

  test('displays an agent-registration record as a labelled, copyable card', async ({
    connectedPage: page,
    makeV2Name,
  }) => {
    // ENSIP-25 agent-registration text record. The KEY encodes an ERC-7930
    // registry address (mainnet 8004.eth, chain 1) plus the agent id; the
    // stored value is the placeholder presence flag "1". The card resolves
    // the registry to its known primary name and copies the FULL RAW KEY to
    // the clipboard — not the parsed agent id and not the placeholder "1"
    // (WEB-569 req 4).
    const agentRecordKey =
      'agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][19151]'
    const name = await makeV2Name({
      label: 'agentrec',
      records: [{ key: agentRecordKey, value: '1' }],
    })
    console.log(`[profile] name for agent-record test: ${name}`)

    // The copy button writes to (and the assertion reads from) the clipboard.
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])

    await goToProfile(page, name)

    // Labelled card renders with the resolved Registry + Agent ID (req 2 & 3).
    const card = page.getByTestId('agent-record-card-19151')
    await expect(card).toBeVisible({ timeout: 20_000 })
    await expect(card.getByText('Registry')).toBeVisible()
    await expect(card.getByText('Agent ID')).toBeVisible()
    await expect(card.getByText('8004.eth')).toBeVisible()
    await expect(card.getByText('19151')).toBeVisible()

    // Copy yields the full raw text-record value (req 4).
    await page.getByTestId('agent-record-copy-19151').click()
    await expect
      .poll(async () => page.evaluate(() => navigator.clipboard.readText()), {
        timeout: 10_000,
      })
      .toBe(agentRecordKey)

    console.log(`[profile] ✅ Agent-record card displayed & copied for ${name}`)
  })
})

/**
 * WEB-2194 (PR #1847): after a failed renewal, Try again re-reads the expiry to
 * tell whether the failed attempt landed after all. It used to count any
 * increase over the starting expiry as landed, so an expiry moved for another
 * reason (an earlier, shorter renewal landing late, or a third party's) showed
 * "Renewal Complete!" without renewing. The fix counts it as landed only once
 * the expiry reached the starting expiry plus the duration being paid for.
 *
 * The PR's unit tests mock the expiry read and the submit. These run the real
 * machine against the chain: the orchestrator refuses the first intent, a third
 * party renews on-chain while the page shows "Renewal Failed", and the oracle is
 * the registry's expiry plus the intents the retry sent. The paid duration is
 * decoded from the refused intent's own `renew` calldata, not assumed.
 */
test.describe('Renewal retry counts a renewal as landed only at the paid target (WEB-2194)', () => {
  test.describe.configure({ timeout: 300_000 })

  const RENEW_SELECTOR = toFunctionSelector(
    'renew((string,uint64,bytes32),address)',
  ).slice(2)
  const INTENT_SUBMIT = '**/orchestrator/intent-operations'
  const DAY = 86_400n

  /** The `renew` duration inside an intent submission's body. */
  const paidDurationIn = (body: string): bigint => {
    const at = body.toLowerCase().indexOf(RENEW_SELECTOR)
    if (at < 0) throw new Error('the intent carries no renew call')
    const data = `0x${body.slice(at).match(/^[0-9a-fA-F]+/)?.[0]}` as Hex
    const { args } = decodeFunctionData({ abi: ethRegistrarRenewSnippet, data })
    return args[0].duration
  }

  /**
   * Open `/renew/<name>` with its default duration, have the orchestrator
   * refuse every intent until "Renewal Failed" shows, and return the duration
   * the refused intent paid for.
   */
  async function failFirstRenewal(page: Page, name: string): Promise<bigint> {
    const bodies: string[] = []
    const refuse = (route: import('@playwright/test').Route) => {
      bodies.push(route.request().postData() ?? '')
      return route.fulfill({
        status: 500,
        json: { error: 'refused by e2e (WEB-2194)' },
      })
    }
    await page.route(INTENT_SUBMIT, refuse)
    await page.goto(`${MANAGER_APP_URL}/renew/${name}`)
    await page
      .getByRole('button', { name: 'Continue to payment', exact: true })
      .click()
    await clickThroughEnableSessions(page)
    const usdc = page.getByRole('button', { name: /USDC/ }).first()
    if (await usdc.isVisible().catch(() => false)) await usdc.click()
    await page
      .getByRole('button', { name: /^(renew name|sign approval)$/i })
      .click()
    await expect(
      page.locator('main').getByRole('alert').getByText('Renewal Failed'),
    ).toBeVisible({ timeout: 120_000 })
    await page.unroute(INTENT_SUBMIT, refuse)
    expect(bodies.length, 'the app submitted an intent').toBeGreaterThan(0)
    return paidDurationIn(bodies[0])
  }

  /** A third party renews `label` for `duration` straight on the registrar. */
  async function renewOnChain(
    payer: ReturnType<typeof privateKeyToAccount>,
    label: string,
    duration: bigint,
  ) {
    const send = async (to: Address, data: Hex) =>
      publicClient.waitForTransactionReceipt({
        hash: await walletClient.sendTransaction({ account: payer, to, data }),
      })
    // MockUSDC keeps balances at slot 0; give the payer enough for any price.
    await testClient.setStorageAt({
      address: USDC,
      index: keccak256(
        encodeAbiParameters(
          [{ type: 'address' }, { type: 'uint256' }],
          [payer.address, USDC_BALANCE_SLOT],
        ),
      ),
      value: toHex(1_000_000_000_000n, { size: 32 }),
    })
    await send(
      USDC,
      encodeFunctionData({
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [ETH_REGISTRAR, maxUint256],
      }),
    )
    const receipt = await send(
      ETH_REGISTRAR,
      encodeFunctionData({
        abi: ethRegistrarRenewSnippet,
        functionName: 'renew',
        args: [{ label, duration, referrer: zeroHash }, USDC],
      }),
    )
    expect(receipt.status, 'the third-party renewal landed').toBe('success')
  }

  /** Count intent submissions from now on. */
  const countIntentSubmissions = (page: Page) => {
    let count = 0
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        request.url().includes('/orchestrator/intent-operations')
      )
        count++
    })
    return () => count
  }

  test('Try again renews when the expiry moved, but only by a shorter renewal', {
    tag: ['@smoke'],
  }, async ({ profileConnectedPage: page, makeV2Name, accounts }) => {
    const name = await makeV2Name({ label: 'web2194short' })
    const label = name.replace(/\.eth$/, '')
    const start = await readExpiry(label)

    const paid = await failFirstRenewal(page, name)
    expect(await readExpiry(label), 'the refused intent renewed nothing').toBe(
      start,
    )
    expect(paid, 'the default renewal pays for about a year').toBeGreaterThan(
      28n * DAY,
    )

    // The report: an earlier, shorter renewal lands while this one failed.
    const shorter = 28n * DAY
    await renewOnChain(
      privateKeyToAccount(accounts.getPrivateKey('user2')),
      label,
      shorter,
    )
    expect(await readExpiry(label)).toBe(start + shorter)

    const submissions = countIntentSubmissions(page)
    await page.getByRole('button', { name: 'Try Again', exact: true }).click()
    await expect(page.getByText('Renewal Complete!')).toBeVisible({
      timeout: 120_000,
    })

    // The retry paid for its own duration on top of the shorter renewal.
    expect(
      await readExpiry(label),
      `expiry = start + ${shorter}s (shorter renewal) + ${paid}s (this renewal); pre-fix the retry counted the shorter renewal as its own and stopped at start + ${shorter}s`,
    ).toBe(start + shorter + paid)
    expect(submissions(), 'the retry sent a new intent').toBe(1)
  })

  test('Try again does not pay twice when the expiry reached the paid target (guard)', async ({
    profileConnectedPage: page,
    makeV2Name,
    accounts,
  }) => {
    const name = await makeV2Name({ label: 'web2194landed' })
    const label = name.replace(/\.eth$/, '')
    const start = await readExpiry(label)

    const paid = await failFirstRenewal(page, name)
    // As if the failed attempt had landed: exactly the duration it paid for.
    await renewOnChain(
      privateKeyToAccount(accounts.getPrivateKey('user2')),
      label,
      paid,
    )

    const submissions = countIntentSubmissions(page)
    await page.getByRole('button', { name: 'Try Again', exact: true }).click()
    await expect(page.getByText('Renewal Complete!')).toBeVisible({
      timeout: 60_000,
    })
    expect(submissions(), 'no second intent').toBe(0)
    expect(await readExpiry(label), 'renewed once, not twice').toBe(
      start + paid,
    )
  })
})

/**
 * A subname shows when it actually stops resolving (WEB-2323, #1872).
 *
 * Before: the manager showed a subname's own expiry, so it disagreed with the
 * explorer. A V2 subname renewed past its parent showed its own later date,
 * one with no expiry of its own showed no date ("Does not expire" in lists,
 * nothing in the header, "—" on the primary card), and a 4LD ignored a 3LD
 * that expires first.
 *
 * After: the explorer's rule. A V2 subname shows the earliest of its own
 * expiry and every name above it up to the 2LD; an undated V1 subname shows
 * its 2LD's; a dated V1 subname keeps its own, since it outlives its parent.
 * Four surfaces: profile header, address names list, dashboard "My names",
 * and the dashboard primary-name card.
 *
 * What these reach that the unit tests don't: registries whose expiries are
 * set and renewed on-chain, the protocol and ancestor reads against the real
 * chain and index, a real verified primary name, and the four surfaces wired
 * together.
 */
test.describe('Manager subname shown expiry (WEB-2323)', () => {
  test.describe.configure({ timeout: 420_000 })

  const DAY = 86_400n
  const EXPIRY_ABI = parseAbi([
    'function getExpiry(uint256 id) view returns (uint64)',
    'function renew(uint256 id, uint64 expiry)',
  ])
  const labelId = (label: string) => BigInt(keccak256(toHex(label)))
  const chainExpiry = (registryAddress: Address, label: string) =>
    publicClient.readContract({
      address: registryAddress,
      abi: EXPIRY_ABI,
      functionName: 'getExpiry',
      args: [labelId(label)],
    })
  const v1Expiry = (label: string) =>
    publicClient.readContract({
      address: V1_BASE_REGISTRAR,
      abi: parseAbi(['function nameExpires(uint256) view returns (uint256)']),
      functionName: 'nameExpires',
      args: [labelId(label)],
    })

  async function send(account: Account, to: Address, data: `0x${string}`) {
    const hash = await walletClient.sendTransaction({ account, to, data })
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    expect(receipt.status).toBe('success')
  }

  /** Move a subname's own expiry to `expiry`, signed by its registry's admin. */
  const renewTo = (
    registryAddress: Address,
    label: string,
    expiry: bigint,
    signer: Account,
  ) =>
    send(
      signer,
      registryAddress,
      encodeFunctionData({
        abi: EXPIRY_ABI,
        functionName: 'renew',
        args: [labelId(label), expiry],
      }),
    )

  /** The day the page prints for `seconds`, in its own zone: the header's short month, or the lists' long one. */
  const shownDay = (page: Page, seconds: bigint, month: 'short' | 'long') =>
    page.evaluate(
      ({ ms, month }) =>
        new Intl.DateTimeFormat('en-US', {
          month,
          day: 'numeric',
          year: 'numeric',
        }).format(new Date(ms)),
      { ms: Number(seconds) * 1000, month },
    )

  /** The profile header's "Expires" detail: label and date. The loading skeleton's rows hold no year. */
  const headerExpires = (page: Page) =>
    page
      .locator('main')
      .getByText('Expires', { exact: true })
      .locator('xpath=../..')
      .filter({ hasText: /\d{4}/ })

  /**
   * A three-year V2 2LD P held by the e2e user, and under it, held by
   * `holder`: `own` two years before P (control), `bare` with no expiry of
   * its own, `later` renewed a month past P, and `mid` (two years before P)
   * with `leaf` under it with no expiry of its own.
   */
  async function seedV2Tree(
    makeV2Name: (c: V2NameConfig) => Promise<string>,
    user: Account,
    holder: Address,
  ) {
    const P = await makeV2Name({
      label: 'shown-exp',
      duration: 3 * 365 * 86_400,
    })
    const pExpiry = await readExpiry(P.replace(/\.eth$/, ''))
    const early = pExpiry - 2n * 365n * DAY
    const { levels } = await createMakeSubname({ account: user })({
      parent: P,
      levels: [
        { label: 'mid', expires: early },
        { label: 'leaf', expires: maxUint64, owner: holder },
      ],
    })
    const registry = levels[0].registryAddress
    for (const [label, expires] of [
      ['own', early],
      ['bare', maxUint64],
      ['later', pExpiry],
    ] as const)
      await registerSubname(
        { registryAddress: registry, label, owner: holder, expires },
        user,
      )
    await renewTo(registry, 'later', pExpiry + 30n * DAY, user)
    expect(await chainExpiry(registry, 'later')).toBe(pExpiry + 30n * DAY)
    return { P, pExpiry, early }
  }

  test('a subname renewed past its parent shows the parent’s date in the profile header', async ({
    page,
    makeV2Name,
    accounts,
    mockBigname,
  }) => {
    const user = privateKeyToAccount(accounts.getPrivateKey('user'))
    const holder = privateKeyToAccount(generatePrivateKey()).address
    const { P, pExpiry } = await seedV2Tree(makeV2Name, user, holder)
    const later = `later.${P}`
    if (isRealBigname) await waitForIndexedName(later)
    else
      mockBigname.addName({
        name: later,
        owner: holder,
        expiryDate: Number(pExpiry + 30n * DAY),
      })

    await overrideManagerFeatureFlags(page, PROFILE_FEATURE_FLAGS)
    await page.goto(`${MANAGER_APP_URL}/${later}`)
    await waitForManagerFeatureFlagOverride(page)
    await expect(headerExpires(page)).toContainText(
      await shownDay(page, pExpiry, 'short'),
      { timeout: 30_000 },
    )
    await expect(
      headerExpires(page),
      'not the subname’s own, later date',
    ).not.toContainText(await shownDay(page, pExpiry + 30n * DAY, 'short'))
  })

  test('every surface shows when each subname stops resolving', async ({
    page,
    wallet,
    makeV2Name,
    accounts,
  }) => {
    test.skip(
      !isRealBigname,
      'the route mock cannot serve a subname with no expiry of its own',
    )
    const user = privateKeyToAccount(accounts.getPrivateKey('user'))
    const holderKey = generatePrivateKey()
    const holderAccount = privateKeyToAccount(holderKey)
    const holder = holderAccount.address
    await testClient.setBalance({ address: holder, value: parseEther('1') })
    const { P, pExpiry, early } = await seedV2Tree(makeV2Name, user, holder)

    // An undated V1 subname, made the holder's verified primary name: a V1
    // resolver answers its addr, and the holder's reverse record names it.
    const makeV1Name = createMakeV1Name({ userAccount: user })
    // 500 days, so no date below falls on the same day as another.
    const v1Parent = await makeV1Name({
      label: 'shown-v1',
      type: 'unwrapped',
      duration: 500 * 86_400,
    })
    const prim = await makeV1RegistrySubname({
      parentName: v1Parent.replace(/\.eth$/, ''),
      childLabel: 'prim',
      ownerAddress: user.address,
      parentOwnerAccount: user,
      resolver: V1_PUBLIC_RESOLVER,
    })
    await send(
      user,
      V1_PUBLIC_RESOLVER,
      encodeFunctionData({
        abi: parseAbi(['function setAddr(bytes32 node, address a)']),
        functionName: 'setAddr',
        args: [namehash(prim), holder],
      }),
    )
    await send(
      user,
      V1_ENS_REGISTRY,
      encodeFunctionData({
        abi: parseAbi(['function setOwner(bytes32 node, address owner)']),
        functionName: 'setOwner',
        args: [namehash(prim), holder],
      }),
    )
    const reverseRegistrar = await publicClient.readContract({
      address: V1_ENS_REGISTRY,
      abi: parseAbi(['function owner(bytes32) view returns (address)']),
      functionName: 'owner',
      args: [namehash('addr.reverse')],
    })
    await send(
      holderAccount,
      reverseRegistrar,
      encodeFunctionData({
        abi: parseAbi(['function setName(string name) returns (bytes32)']),
        functionName: 'setName',
        args: [prim],
      }),
    )
    expect(await readPrimaryName(holder), 'a verified primary name').toBe(prim)
    const v1ParentExpiry = await v1Expiry(v1Parent.replace(/\.eth$/, ''))

    // A dated V1 subname, a wrapped child two months past its 2LD's
    // registrar expiry: it keeps its own date (the guard).
    const wrappedParent = await makeV1Name({
      label: 'shown-v1w',
      type: 'wrapped',
    })
    const wrappedExpiry = await v1Expiry(wrappedParent.replace(/\.eth$/, ''))
    const datedExpiry = wrappedExpiry + 60n * DAY
    const dated = await makeV1Subname({
      parentName: wrappedParent.replace(/\.eth$/, ''),
      childLabel: 'dated',
      ownerAddress: holder,
      parentOwnerAccount: user,
      expiry: datedExpiry,
    })

    const expected = [
      { name: `bare.${P}`, date: pExpiry },
      { name: `later.${P}`, date: pExpiry, not: pExpiry + 30n * DAY },
      { name: `leaf.mid.${P}`, date: early, not: pExpiry },
      { name: `own.${P}`, date: early },
      { name: prim, date: v1ParentExpiry },
      { name: dated, date: datedExpiry, not: wrappedExpiry },
    ]
    for (const { name } of expected) await waitForIndexedName(name)

    await overrideManagerFeatureFlags(page, PROFILE_FEATURE_FLAGS)

    await test.step('profile header', async () => {
      for (const { name, date, not } of expected) {
        await page.goto(`${MANAGER_APP_URL}/${name}`)
        await expect
          .soft(headerExpires(page), name)
          .toContainText(await shownDay(page, date, 'short'), {
            timeout: 30_000,
          })
        if (not)
          await expect
            .soft(headerExpires(page), name)
            .not.toContainText(await shownDay(page, not, 'short'))
      }
    })

    /** Filter a names list down to `name` and check the date it lists. */
    async function expectListed(
      search: string,
      name: string,
      date: bigint,
      not?: bigint,
    ) {
      const searchBox = page.locator('main').getByPlaceholder(search)
      await searchBox.fill(name)
      // The list is the search box's nearest ancestor holding the name, which leaves out the primary-name card.
      const list = searchBox.locator(
        `xpath=ancestor::*[.//*[normalize-space(text())="${name}"]][1]`,
      )
      await expect
        .soft(
          list.getByText(name, { exact: true }).filter({ visible: true }),
          `${name} is listed`,
        )
        .toHaveCount(1, { timeout: 30_000 })
      // Only one row is left, so the list's date is that row's.
      await expect
        .soft(list, name)
        .toContainText(await shownDay(page, date, 'long'))
      if (not)
        await expect
          .soft(list, name)
          .not.toContainText(await shownDay(page, not, 'long'))
      await expect.soft(list, name).not.toContainText('Does not expire')
    }

    await test.step('address names list', async () => {
      await page.goto(`${MANAGER_APP_URL}/${holder}`)
      await expect(page.locator('main')).toContainText('Showing 1-5 of 6', {
        timeout: 30_000,
      })
      for (const { name, date, not } of expected)
        await expectListed('Search names', name, date, not)
    })

    await test.step('dashboard My names and primary-name card', async () => {
      await wallet.changeAccounts([holderKey])
      await connectHeadless(page, wallet)
      await dismissBackendAuthModal(page)
      await page.goto(`${MANAGER_APP_URL}/dashboard`)
      const main = page.locator('main')
      await expect(main).toContainText(prim, { timeout: 30_000 })
      // The card's "Expires"; list rows say "Expires on".
      await expect
        .soft(
          main.getByText('Expires', { exact: true }).locator('..'),
          'the primary card shows the 2LD’s date',
        )
        .toContainText(await shownDay(page, v1ParentExpiry, 'long'), {
          timeout: 30_000,
        })
      for (const { name, date, not } of expected)
        await expectListed('Search my names', name, date, not)
    })
  })
})
