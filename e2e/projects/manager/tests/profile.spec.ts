import { ensL1Contracts, supportedL1Chains } from '@ensdomains/ensjs/chain'
import { permissionedRegistryGetExpirySnippet } from '@ensdomains/ensjs-abi/v2'
import {
  type Web3ProviderBackend,
  Web3RequestKind,
} from '@ensdomains/headless-web3-provider'
import { expect, type Page, type Route } from '@playwright/test'
import {
  type Address,
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  parseAbi,
  toHex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { getDestinationContracts } from '../../../../packages/smart-account/src/providers/rhinestone/manifest.ts'
import {
  STANDALONE_HCA,
  type V2NameConfig,
} from '../../../fixtures/makeV2Name.js'
import {
  authorizeTransaction,
  test,
} from '../../../fixtures/playwright.manager.fixture.js'
import {
  publicClient,
  testClient,
  walletClient,
} from '../../../helpers/anvil-client.js'
import { waitForBignameBlock } from '../../../helpers/bigname-sync.js'
import { preserveWalletRpcErrors } from '../../../helpers/headless-wallet-errors.js'
import {
  authorizeTransactionsWhile,
  clickThroughEnableSessions,
} from '../../../helpers/manager-auth.js'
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
// The USDC the app pays with: ensjs's MockUSDC on Sepolia, an OZ ERC20 that
// keeps balances at slot 0.
const USDC = getDestinationContracts(supportedL1Chains.sepolia).usdc
const USDC_BALANCE_SLOT = 0n
const ERC20_ABI = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address to, uint256 amount) returns (bool)',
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
    // The app refetches on window focus once data is 30 seconds old, still inside the 60-second hold.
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
      if (route.request().postData()?.includes(INSTAGRAM_KEY)) recordReads += 1
      await route.continue({
        postData: JSON.stringify(
          Array.isArray(body) ? body.map(pin) : pin(body),
        ),
      })
    }
    await page.route('**/rpc', toStaleRead)
    await page.route('http://127.0.0.1:8545/**', toStaleRead)
    await page.evaluate(() =>
      window.dispatchEvent(new Event('visibilitychange')),
    )
    await expect.poll(() => recordReads, { timeout: 15_000 }).toBeGreaterThan(0)
    await page.waitForLoadState('networkidle')

    await expect(page.getByText('stale_x')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText('stale_ig')).toBeVisible({ timeout: 10_000 })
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
