import assert from 'node:assert/strict'
import {
  compareRegistryRepair,
  type RegistryRepairState,
  readRegistryRepairState,
} from '@ens-apps/migration'
import { ensL1Contracts, supportedL1Chains } from '@ensdomains/ensjs/chain'
import { getResolver } from '@ensdomains/ensjs/public'
import { registryRoles } from '@ensdomains/ensjs/utils/v2'
import { setRecords, setResolver } from '@ensdomains/ensjs/wallet/v2'
import { proxyDeployedEventSnippet } from '@ensdomains/ensjs-abi/v2'
import {
  type Web3ProviderBackend,
  Web3RequestKind,
} from '@ensdomains/headless-web3-provider'
import { expect, type Page } from '@playwright/test'
import {
  type Account,
  type Address,
  createWalletClient,
  getAddress,
  http,
  parseAbi,
  parseEventLogs,
} from 'viem'
import {
  installLegacyRegistryImplementations,
  LEGACY_REGISTRY_IMPLEMENTATIONS,
  type RegistryVersion,
} from '../../../fixtures/legacyUserRegistry.js'
import {
  attachSubregistry,
  FULL_ROLE_BITMAP,
  registerSubname,
} from '../../../fixtures/makeSubname.js'
import { test } from '../../../fixtures/playwright.portal.fixture.js'
import type { V1Records } from '../../../fixtures/v1-records.js'
import type { Participant } from '../../../fixtures/wallets.js'
import { publicClient } from '../../../helpers/anvil-client.js'
import { connectWithHeadlessWallet } from '../../../helpers/portal-auth.js'
import { expectRecordsResolve } from '../../../helpers/resolve-records.js'
import { ETH_REGISTRY } from '../../../helpers/role-assertions.js'
import { driveTransactionsUntil } from '../../../helpers/transaction-modal.js'

// Case B (WEB-2169): one upgrade per setup type in the mainnet inventory of outdated registries where others own subnames (WEB-2193).

const PORTAL_APP_URL = process.env.PORTAL_APP_URL ?? 'http://localhost:3001'
const ANVIL_RPC_URL = process.env.ANVIL_RPC_URL ?? 'http://127.0.0.1:8545'
const SEPOLIA = ensL1Contracts[supportedL1Chains.sepolia]
const CURRENT_IMPL = SEPOLIA.ensUserRegistryImpl.address
const IMPLEMENTATION_SLOT =
  '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
const OWNERS: readonly Participant[] = ['manager', 'owner', 'stranger']

const registryAbi = parseAbi([
  'function getSubregistry(string label) view returns (address)',
  'function getParent() view returns (address parent, string label)',
  'function grantRootRoles(uint256 roleBitmap, address account) returns (bool)',
  'function revokeRootRoles(uint256 roleBitmap, address account) returns (bool)',
  'function setParent(address parent, string label)',
])

type Setup = {
  readonly version: RegistryVersion
  readonly subnames: number
  /** A child registry under the first subname: set up by the upgrader (moved) or by that subname's owner (left behind). */
  readonly child?: 'moved' | 'left'
  /** Someone else administers the registry, so the upgrader is a temporary admin of the copy and gives it back. */
  readonly isAdminElsewhere?: boolean
  /** Others' subnames get one regular role rather than the full set. */
  readonly isNarrowRoles?: boolean
  /** Every subname is the upgrader's (Case A or D), instead of a mix. */
  readonly isUpgraderOwned?: boolean
}

// Sized like the inventory: subnames 1, 2-5, 6-20, 21+; with and without child registries.
const SETUPS: readonly (readonly [string, Setup])[] = [
  ['v2, 1 subname', { version: 'v2', subnames: 1 }],
  ['v2, 3 subnames', { version: 'v2', subnames: 3, isAdminElsewhere: true }],
  ['v2, 8 subnames', { version: 'v2', subnames: 8 }],
  ['v0, 1 subname', { version: 'v0', subnames: 1 }],
  ['v0, 3 subnames', { version: 'v0', subnames: 3 }],
  [
    'v0, 8 subnames, narrow roles',
    { version: 'v0', subnames: 8, isNarrowRoles: true, isAdminElsewhere: true },
  ],
  [
    'v0, 3 subnames, child registry',
    { version: 'v0', subnames: 3, child: 'moved' },
  ],
  [
    'v0, 8 subnames, child registry',
    { version: 'v0', subnames: 8, child: 'moved' },
  ],
  ['v0, 22 subnames', { version: 'v0', subnames: 22 }],
  ['v1, 3 subnames', { version: 'v1', subnames: 3 }],
  [
    "v1, 1 subname, its owner's child registry",
    { version: 'v1', subnames: 1, child: 'left' },
  ],
]

const walletFor = (account: Account) =>
  createWalletClient({
    account,
    chain: publicClient.chain,
    transport: http(ANVIL_RPC_URL),
  })

const send = async (
  account: Account,
  address: Address,
  functionName: 'grantRootRoles' | 'revokeRootRoles',
  args: readonly [bigint, Address],
) => {
  const hash = await walletFor(account).writeContract({
    address,
    abi: registryAbi,
    functionName,
    args,
  })
  await publicClient.waitForTransactionReceipt({ hash })
}

// The Explorer records a new subregistry's parent right after deploying it; the upgrade only moves children that point at the old registry.
const attachChildRegistry = async (
  registry: Address,
  label: string,
  implAddress: Address,
  admin: Account,
): Promise<Address> => {
  const child = await attachSubregistry(
    { label, registryAddress: registry, implAddress },
    admin,
  )
  const hash = await walletFor(admin).writeContract({
    address: child,
    abi: registryAbi,
    functionName: 'setParent',
    args: [registry, label],
  })
  await publicClient.waitForTransactionReceipt({ hash })
  return child
}

const readState = async (
  registry: Address,
  parentLabel: string,
  fromBlock: bigint,
): Promise<RegistryRepairState> => {
  const state = await readRegistryRepairState({
    client: publicClient,
    registry,
    fromBlock,
    parent: { registry: ETH_REGISTRY, label: parentLabel },
  })
  assert(state.isOk(), `read ${registry}`)
  return state.value
}

const subregistryOf = (registry: Address, label: string) =>
  publicClient.readContract({
    address: registry,
    abi: registryAbi,
    functionName: 'getSubregistry',
    args: [label],
  })

/** Builds `setup` under `parentLabel`, as the upgrader (the `owner` participant), and returns what the checks need. */
const setUpRegistry = async (
  setup: Setup,
  parentLabel: string,
  accountOf: (participant: Participant) => Account,
) => {
  const upgrader = accountOf('owner')
  const implAddress = LEGACY_REGISTRY_IMPLEMENTATIONS[setup.version]
  const registry = await attachSubregistry(
    { label: parentLabel, implAddress },
    upgrader,
  )
  const subnames = Array.from({ length: setup.subnames }, (_, index) => {
    const participant = setup.isUpgraderOwned
      ? 'owner'
      : (OWNERS[index % OWNERS.length] ?? 'manager')
    return { label: `sub${index}`, owner: accountOf(participant), participant }
  })
  for (const { label, owner, participant } of subnames) {
    await registerSubname(
      {
        registryAddress: registry,
        label,
        owner: owner.address,
        parentLabel,
        roleBitmap:
          setup.isNarrowRoles && participant !== 'owner'
            ? registryRoles.ROLE_SET_RESOLVER
            : FULL_ROLE_BITMAP,
        resolverAddress:
          participant === 'owner'
            ? undefined
            : SEPOLIA.ensPublicResolver.address,
      },
      upgrader,
    )
  }
  const [first] = subnames
  const child =
    setup.child && first
      ? await attachChildRegistry(
          registry,
          first.label,
          implAddress,
          setup.child === 'moved' ? upgrader : first.owner,
        )
      : undefined
  if (setup.isAdminElsewhere) {
    const admin = accountOf('stranger')
    await send(upgrader, registry, 'grantRootRoles', [
      FULL_ROLE_BITMAP,
      admin.address,
    ])
    await send(admin, registry, 'revokeRootRoles', [
      FULL_ROLE_BITMAP,
      upgrader.address,
    ])
  }
  return {
    registry,
    child,
    occupants: {
      count: subnames.length,
      thirdPartyCount: subnames.filter(
        ({ participant }) => participant !== 'owner',
      ).length,
    },
  }
}

const implementationOf = async (proxy: Address): Promise<Address> => {
  const slot = await publicClient.getStorageAt({
    address: proxy,
    slot: IMPLEMENTATION_SLOT,
  })
  return getAddress(`0x${(slot ?? '').slice(-40)}`)
}

const parentOf = async (registry: Address): Promise<Address> => {
  const [parent] = await publicClient.readContract({
    address: registry,
    abi: registryAbi,
    functionName: 'getParent',
  })
  return getAddress(parent)
}

/** Clicks through the upgrade in the Explorer and returns the copy the name now points at. */
const upgradeInExplorer = async (
  page: Page,
  wallet: Web3ProviderBackend,
  parentLabel: string,
  registry: Address,
): Promise<Address> => {
  await page.getByRole('button', { name: 'Upgrade registry' }).click()
  await driveTransactionsUntil(
    page,
    wallet,
    async () =>
      getAddress(await subregistryOf(ETH_REGISTRY, parentLabel)) !==
      getAddress(registry),
  )
  const copy = getAddress(await subregistryOf(ETH_REGISTRY, parentLabel))
  expect(
    await implementationOf(copy),
    'the copy runs the current implementation',
  ).toBe(getAddress(CURRENT_IMPL))
  return copy
}

test.use({ mockBignameEnabled: true })

test.describe('Registry upgrade, Case B', () => {
  test.describe.configure({ timeout: 900_000 })

  for (const [title, setup] of SETUPS) {
    const tag = setup.version === 'v2' && setup.subnames === 1 ? ['@smoke'] : []
    test(title, { tag }, async ({
      portalPage: page,
      wallet,
      wallets,
      makeName,
      mockBigname,
    }) => {
      await installLegacyRegistryImplementations()
      const fromBlock = await publicClient.getBlockNumber()
      const parent = await makeName({ label: 'caseb', owner: 'user' })
      const parentLabel = parent.replace(/\.eth$/, '')
      const { registry, child, occupants } = await setUpRegistry(
        setup,
        parentLabel,
        (participant) => wallets.account(participant),
      )
      mockBigname.setRegistryOccupants(registry, occupants)
      const before = await readState(registry, parentLabel, fromBlock)

      await connectWithHeadlessWallet(page, wallet)
      await page.goto(`${PORTAL_APP_URL}/${parent}/registry`)
      await expect(page.getByText('Upgrade required')).toBeVisible({
        timeout: 60_000,
      })
      await expect(
        page.getByText(/owned by (others|someone else)/),
        'the Case B card, not Case A',
      ).toBeVisible()
      const copy = await upgradeInExplorer(page, wallet, parentLabel, registry)

      const after = await readState(copy, parentLabel, fromBlock)
      expect(
        compareRegistryRepair(before, after),
        'every subname, owner, resolver, expiry and role carried over, and no admin roles were left behind',
      ).toEqual([])
      if (child)
        expect(await parentOf(child)).toBe(
          setup.child === 'moved' ? copy : getAddress(registry),
        )
    })
  }
})

// Case D (WEB-2245): the name's owner owns every subname but someone else administers the registry; both end up admins of the copy.
test.describe('Registry upgrade, Case D', () => {
  test.describe.configure({ timeout: 900_000 })

  test('v2, 3 subnames, the registry administered by someone else', async ({
    portalPage: page,
    wallet,
    wallets,
    makeName,
    mockBigname,
  }) => {
    await installLegacyRegistryImplementations()
    const fromBlock = await publicClient.getBlockNumber()
    const parent = await makeName({ label: 'cased', owner: 'user' })
    const parentLabel = parent.replace(/\.eth$/, '')
    const { registry, occupants } = await setUpRegistry(
      {
        version: 'v2',
        subnames: 3,
        isAdminElsewhere: true,
        isUpgraderOwned: true,
      },
      parentLabel,
      (participant) => wallets.account(participant),
    )
    mockBigname.setRegistryOccupants(registry, occupants)
    const before = await readState(registry, parentLabel, fromBlock)

    await connectWithHeadlessWallet(page, wallet)
    await page.goto(`${PORTAL_APP_URL}/${parent}/registry`)
    await expect(
      page.getByText(/Your 3 subnames and their settings will carry over/),
      'the Case A card',
    ).toBeVisible({ timeout: 60_000 })
    const copy = await upgradeInExplorer(page, wallet, parentLabel, registry)

    const after = await readState(copy, parentLabel, fromBlock)
    expect(
      compareRegistryRepair(before, after),
      'the copy matches, except that the name owner is now an admin next to the original one',
    ).toEqual([
      {
        kind: 'root-roles',
        account: getAddress(wallets.account('owner').address),
      },
    ])
  })
})

/**
 * Who is offered the Case B upgrade, and the up-front refusal (WEB-2169, #1864).
 *
 * The Case B card is for the account that can point the name at a new
 * registry. Everyone else is a viewer: a third party who owns one of the
 * subnames gets the subname-owner notice on that subname instead (Case C,
 * WEB-2170), and a stranger or a disconnected visitor gets nothing. The runs
 * above only check the upgrader's side.
 *
 * A registry whose admins between them lack `ROLE_REGISTRAR` and
 * `ROLE_SET_PARENT` (navik.eth's shape on mainnet) can't be copied by anyone,
 * so the planner refuses it before a transaction is sent.
 */
test.describe('Registry upgrade, Case B: who is offered it and when it is refused (WEB-2169)', () => {
  test.describe.configure({ timeout: 900_000 })

  const upgradeButton = (page: Page) =>
    page.getByRole('button', { name: 'Upgrade registry' })

  test('offers the Case B upgrade only to the account that can point the name at a new registry', async ({
    portalPage: page,
    wallet,
    wallets,
    makeName,
    mockBigname,
    browser,
  }) => {
    await installLegacyRegistryImplementations()
    const parent = await makeName({ label: 'casebwho', owner: 'user' })
    const parentLabel = parent.replace(/\.eth$/, '')
    // sub0 is the manager's, sub1 the upgrader's, sub2 the stranger's.
    const { registry, occupants } = await setUpRegistry(
      { version: 'v2', subnames: 3 },
      parentLabel,
      (participant) => wallets.account(participant),
    )
    mockBigname.setRegistryOccupants(registry, occupants)
    const registryPage = `${PORTAL_APP_URL}/${parent}/registry`

    // Positive control: the name's owner gets the Case B card.
    await connectWithHeadlessWallet(page, wallet)
    await page.goto(registryPage)
    await expect(
      page.getByText(/owned by (others|someone else)/),
      'the upgrader gets the Case B card',
    ).toBeVisible({ timeout: 60_000 })
    await expect(upgradeButton(page)).toBeVisible()

    for (const who of ['manager', 'user4'] as const) {
      await wallets.switchTo(who)
      await page.goto(registryPage)
      await expect(page.getByText('Labels:')).toBeVisible({ timeout: 60_000 })
      // The card's reads resolve within seconds for the upgrader above.
      await page.waitForTimeout(5_000)
      await expect(
        upgradeButton(page),
        `${who} can't point the name at a new registry, so is not offered the upgrade`,
      ).toHaveCount(0)
    }

    // The manager owns sub0: it gets the subname-owner notice there instead.
    await wallets.switchTo('manager')
    await page.goto(`${PORTAL_APP_URL}/sub0.${parent}`)
    await expect(
      page.getByText(/Contact the parent name owner/),
      'a third-party subname owner is told to contact the parent owner',
    ).toBeVisible({ timeout: 60_000 })
    await expect(upgradeButton(page)).toHaveCount(0)

    // A fresh context has no wallet: a disconnected visitor.
    const visitorContext = await browser.newContext()
    const visitor = await visitorContext.newPage()
    await visitor.goto(registryPage)
    await expect(
      visitor.getByRole('heading', { name: new RegExp(`${parent}.*Registry`) }),
    ).toBeVisible({ timeout: 60_000 })
    await visitor.waitForTimeout(5_000)
    await expect(
      upgradeButton(visitor),
      'a disconnected visitor is not offered the upgrade',
    ).toHaveCount(0)
    await visitorContext.close()
  })

  test('refuses up front a registry whose admins together lack ROLE_REGISTRAR and ROLE_SET_PARENT', async ({
    portalPage: page,
    wallet,
    wallets,
    makeName,
    mockBigname,
  }) => {
    await installLegacyRegistryImplementations()
    const parent = await makeName({ label: 'casebrefused', owner: 'user' })
    const parentLabel = parent.replace(/\.eth$/, '')
    // The stranger becomes the only admin (the upgrader keeps no root role)…
    const { registry, occupants } = await setUpRegistry(
      { version: 'v2', subnames: 3, isAdminElsewhere: true },
      parentLabel,
      (participant) => wallets.account(participant),
    )
    // …and then gives up the two roles a copy needs, keeping the rest.
    const copyRoles =
      registryRoles.ROLE_REGISTRAR |
      registryRoles.ROLE_REGISTRAR_ADMIN |
      registryRoles.ROLE_SET_PARENT |
      registryRoles.ROLE_SET_PARENT_ADMIN
    const admin = wallets.account('stranger')
    await send(admin, registry, 'revokeRootRoles', [copyRoles, admin.address])
    mockBigname.setRegistryOccupants(registry, occupants)

    await connectWithHeadlessWallet(page, wallet)
    await page.goto(`${PORTAL_APP_URL}/${parent}/registry`)
    await expect(
      page.getByText(/owned by (others|someone else)/),
      'the Case B card is offered: the owner can still point the name elsewhere',
    ).toBeVisible({ timeout: 60_000 })
    await upgradeButton(page).click()

    await expect(
      page.getByText(
        "Your account doesn't have all the roles on this registry needed to copy it.",
      ),
      'the upgrade is refused while planning',
    ).toBeVisible({ timeout: 60_000 })
    expect(
      wallet.getPendingRequestCount(Web3RequestKind.SendTransaction),
      'nothing was sent to the wallet',
    ).toBe(0)
    expect(
      getAddress(await subregistryOf(ETH_REGISTRY, parentLabel)),
      'the name still points at the old registry',
    ).toBe(getAddress(registry))
  })
})

/**
 * Records still resolve after a Case B upgrade (WEB-2169).
 *
 * The runs above compare each subname's resolver address before and after.
 * This one checks what a client actually sees: text and address records set
 * on every subname resolve the same, through the UniversalResolver and the
 * new registry, once the name points at the copy.
 */
test.describe('Registry upgrade, Case B: records still resolve (WEB-2169)', () => {
  test.describe.configure({ timeout: 900_000 })

  test('every subname and the parent resolve the same records through the upgraded registry', async ({
    portalPage: page,
    wallet,
    wallets,
    makeName,
    mockBigname,
  }) => {
    await installLegacyRegistryImplementations()
    const fromBlock = await publicClient.getBlockNumber()
    // The parent gets its own PermissionedResolver, administered by its owner.
    const parent = await makeName({
      label: 'casebrec',
      owner: 'user',
      records: [{ key: 'description', value: 'case b parent' }],
    })
    const parentLabel = parent.replace(/\.eth$/, '')
    const resolver = await getResolver(publicClient, { name: parent })
    assert(resolver, 'the parent has a resolver')

    // sub0 is the manager's, sub1 the upgrader's, sub2 the stranger's.
    const { registry, occupants } = await setUpRegistry(
      { version: 'v0', subnames: 3 },
      parentLabel,
      (participant) => wallets.account(participant),
    )
    const upgrader = walletFor(wallets.account('owner'))
    const records = new Map<string, V1Records>()
    for (const [index, participant] of OWNERS.entries()) {
      const label = `sub${index}`
      const name = `${label}.${parent}`
      const owner = wallets.address(participant)
      await publicClient.waitForTransactionReceipt({
        hash: await setResolver(
          upgrader as never,
          {
            registryAddress: registry,
            label,
            resolverAddress: resolver,
          } as never,
        ),
      })
      const subnameRecords = {
        texts: [{ key: 'description', value: `case b ${label}` }],
        addresses: [{ coinType: 60, value: owner }],
      }
      await publicClient.waitForTransactionReceipt({
        hash: await setRecords(
          upgrader as never,
          {
            name,
            resolverAddress: resolver,
            texts: subnameRecords.texts,
            coins: [{ coin: 60, value: owner }],
          } as never,
        ),
      })
      records.set(name, subnameRecords)
    }
    records.set(parent, {
      texts: [{ key: 'description', value: 'case b parent' }],
    })
    for (const [name, expected] of records)
      await expectRecordsResolve(name, expected)
    mockBigname.setRegistryOccupants(registry, occupants)
    const before = await readState(registry, parentLabel, fromBlock)

    await connectWithHeadlessWallet(page, wallet)
    await page.goto(`${PORTAL_APP_URL}/${parent}/registry`)
    await expect(
      page.getByText(/owned by (others|someone else)/),
      'the Case B card',
    ).toBeVisible({ timeout: 60_000 })
    const copy = await upgradeInExplorer(page, wallet, parentLabel, registry)

    for (const [name, expected] of records)
      await expectRecordsResolve(name, expected)
    const after = await readState(copy, parentLabel, fromBlock)
    expect(compareRegistryRepair(before, after)).toEqual([])
  })
})

/**
 * An interrupted Case B upgrade picks up where it left off (WEB-2169).
 *
 * A long upgrade (a deploy, then several copy steps) can stop part-way: a
 * closed tab, a reload, a wallet that times out. The card then says the
 * upgrade stopped and offers "Continue upgrade", which must finish the copy
 * and switch the name, with nothing lost or duplicated.
 */
test.describe('Registry upgrade, Case B: an interrupted upgrade continues (WEB-2169)', () => {
  test.describe.configure({ timeout: 900_000 })

  /** Approves `count` wallet requests in the upgrade modal, then stops driving it. */
  async function approveFirst(
    page: Page,
    wallet: Web3ProviderBackend,
    count: number,
  ) {
    const dialog = page.locator('[data-slot="dialog-content"]')
    await expect(dialog).toBeVisible({ timeout: 30_000 })
    let sent = 0
    const deadline = Date.now() + 300_000
    while (sent < count && Date.now() < deadline) {
      if (wallet.getPendingRequestCount(Web3RequestKind.SendTransaction) > 0) {
        await wallet.authorize(Web3RequestKind.SendTransaction)
        sent += 1
        continue
      }
      const button = dialog.getByRole('button', {
        name: /^(Start|Next|Done|Open wallet)$/i,
      })
      if (
        (await button.isVisible().catch(() => false)) &&
        (await button.isEnabled().catch(() => false))
      ) {
        await button.click().catch(() => {})
        await page.waitForTimeout(500)
        continue
      }
      await page.waitForTimeout(500)
    }
    expect(sent, `approved the first ${count} transactions`).toBe(count)
  }

  /** Proxies the factory deployed between `fromBlock` and the head. */
  const deployedProxies = async (fromBlock: bigint): Promise<Address[]> => {
    const logs = await publicClient.getLogs({
      address: SEPOLIA.ensVerifiableFactory.address,
      fromBlock,
      toBlock: 'latest',
    })
    return parseEventLogs({ abi: proxyDeployedEventSnippet, logs }).map((log) =>
      getAddress(log.args.proxyAddress),
    )
  }

  /** Declines every wallet request still open, until none comes back for a few seconds. */
  async function declineOpenRequests(page: Page, wallet: Web3ProviderBackend) {
    let quietSince = Date.now()
    while (Date.now() - quietSince < 5_000) {
      if (wallet.getPendingRequestCount(Web3RequestKind.SendTransaction) > 0) {
        await wallet.reject(Web3RequestKind.SendTransaction)
        quietSince = Date.now()
      }
      await page.waitForTimeout(250)
    }
  }

  /** A Case B registry with 8 subnames on v0, with the card up; returns what the checks need. */
  async function startCaseB(
    page: Page,
    fixtures: Pick<
      Parameters<Parameters<typeof test>[2]>[0],
      'wallet' | 'wallets' | 'makeName' | 'mockBigname'
    >,
    label: string,
  ) {
    const { wallet, wallets, makeName, mockBigname } = fixtures
    await installLegacyRegistryImplementations()
    const fromBlock = await publicClient.getBlockNumber()
    const parent = await makeName({ label, owner: 'user' })
    const parentLabel = parent.replace(/\.eth$/, '')
    const { registry, occupants } = await setUpRegistry(
      { version: 'v0', subnames: 8 },
      parentLabel,
      (participant) => wallets.account(participant),
    )
    mockBigname.setRegistryOccupants(registry, occupants)
    const before = await readState(registry, parentLabel, fromBlock)
    await connectWithHeadlessWallet(page, wallet)
    await page.goto(`${PORTAL_APP_URL}/${parent}/registry`)
    await expect(page.getByText(/owned by (others|someone else)/)).toBeVisible({
      timeout: 60_000,
    })
    return { parentLabel, registry, before, fromBlock }
  }

  /** Approves the deploy, `setParent` and the first subname's `register`, then declines what comes next. */
  async function interrupt(
    page: Page,
    wallet: Web3ProviderBackend,
    {
      parentLabel,
      registry,
      before,
      fromBlock,
    }: {
      readonly parentLabel: string
      readonly registry: Address
      readonly before: RegistryRepairState
      readonly fromBlock: bigint
    },
  ) {
    const upgradeFrom = await publicClient.getBlockNumber()
    await page.getByRole('button', { name: 'Upgrade registry' }).click()
    await approveFirst(page, wallet, 3)
    await declineOpenRequests(page, wallet)
    const [partial, ...others] = await deployedProxies(upgradeFrom)
    expect(partial, 'the first attempt deployed a copy').toBeDefined()
    expect(others, 'and only one').toEqual([])
    expect(
      getAddress(await subregistryOf(ETH_REGISTRY, parentLabel)),
      'interrupted before the switch: the name still points at the old registry',
    ).toBe(getAddress(registry))
    const copied = (await readState(partial as Address, parentLabel, fromBlock))
      .names.length
    expect(
      copied > 0 && copied < before.names.length,
      `the copy holds some subnames but not all (${copied} of ${before.names.length})`,
    ).toBe(true)
    return partial as Address
  }

  /** Drives the rest of the upgrade and checks it finished `partial`, with nothing new deployed. */
  async function expectFinishesCopy(
    page: Page,
    wallet: Web3ProviderBackend,
    {
      parentLabel,
      registry,
      before,
      fromBlock,
      partial,
      resumeFrom,
    }: {
      readonly parentLabel: string
      readonly registry: Address
      readonly before: RegistryRepairState
      readonly fromBlock: bigint
      readonly partial: Address
      readonly resumeFrom: bigint
    },
  ) {
    await driveTransactionsUntil(
      page,
      wallet,
      async () =>
        getAddress(await subregistryOf(ETH_REGISTRY, parentLabel)) !==
        getAddress(registry),
    )
    const copy = getAddress(await subregistryOf(ETH_REGISTRY, parentLabel))
    expect(
      copy,
      'the name now points at the copy the first attempt deployed',
    ).toBe(partial)
    expect(
      await deployedProxies(resumeFrom),
      'continuing deployed nothing new',
    ).toEqual([])
    expect(await implementationOf(copy)).toBe(getAddress(CURRENT_IMPL))
    const after = await readState(copy, parentLabel, fromBlock)
    expect(
      compareRegistryRepair(before, after),
      'the finished copy matches: every subname once, with its owner, resolver, expiry and roles',
    ).toEqual([])
  }

  for (const way of ['Try again', 'close, then Upgrade registry'] as const) {
    test(`after declining a step part-way, “${way}” finishes the same copy and switches the name`, async ({
      portalPage: page,
      wallet,
      wallets,
      makeName,
      mockBigname,
    }) => {
      const start = await startCaseB(
        page,
        { wallet, wallets, makeName, mockBigname },
        way === 'Try again' ? 'casebretry' : 'casebclosed',
      )
      const partial = await interrupt(page, wallet, start)
      const dialog = page.locator('[data-slot="dialog-content"]')
      await expect(
        dialog.getByRole('button', { name: 'Try again' }),
        'the declined step offers Try again',
      ).toBeVisible({ timeout: 30_000 })
      const resumeFrom = await publicClient.getBlockNumber()

      if (way === 'Try again') {
        await dialog.getByRole('button', { name: 'Try again' }).click()
      } else {
        // A declined step sends nothing, so closing returns to the start; the copy is found on chain.
        await page.getByRole('button', { name: 'Close' }).click()
        await expect(dialog).toHaveCount(0)
        await page.getByRole('button', { name: 'Upgrade registry' }).click()
      }
      await expectFinishesCopy(page, wallet, { ...start, partial, resumeFrom })
    })
  }

  test('closing the modal while a step is in flight shows “Continue upgrade” once it lands, which finishes the same copy', async ({
    portalPage: page,
    wallet,
    wallets,
    makeName,
    mockBigname,
  }) => {
    const start = await startCaseB(
      page,
      { wallet, wallets, makeName, mockBigname },
      'casebinflight',
    )
    const upgradeFrom = await publicClient.getBlockNumber()
    await page.getByRole('button', { name: 'Upgrade registry' }).click()
    await approveFirst(page, wallet, 2)
    // The third step is waiting in the wallet: close the modal, then let it land.
    await expect
      .poll(
        () => wallet.getPendingRequestCount(Web3RequestKind.SendTransaction),
        { timeout: 60_000 },
      )
      .toBeGreaterThan(0)
    await page.getByRole('button', { name: 'Close' }).click()
    await wallet.authorize(Web3RequestKind.SendTransaction)
    const [partial, ...others] = await deployedProxies(upgradeFrom)
    expect(partial, 'the first attempt deployed a copy').toBeDefined()
    expect(others, 'and only one').toEqual([])

    await expect(
      page.getByText(
        'The upgrade stopped before every subname was copied. Continue to pick up where it left off.',
      ),
      'the step landed after the modal closed: the card offers to continue',
    ).toBeVisible({ timeout: 60_000 })
    const resumeFrom = await publicClient.getBlockNumber()
    await page.getByRole('button', { name: 'Continue upgrade' }).click()
    await expectFinishesCopy(page, wallet, {
      ...start,
      partial: partial as Address,
      resumeFrom,
    })
  })

  test('after a reload part-way through, upgrading again finishes the same copy and switches the name', async ({
    portalPage: page,
    wallet,
    wallets,
    makeName,
    mockBigname,
  }) => {
    const start = await startCaseB(
      page,
      { wallet, wallets, makeName, mockBigname },
      'casebreload',
    )
    const partial = await interrupt(page, wallet, start)

    await page.reload()
    // The stopped state isn't kept across a reload; the copy is found on chain.
    await expect(page.getByText(/owned by (others|someone else)/)).toBeVisible({
      timeout: 60_000,
    })
    const resumeFrom = await publicClient.getBlockNumber()
    await page.getByRole('button', { name: 'Upgrade registry' }).click()
    await expectFinishesCopy(page, wallet, { ...start, partial, resumeFrom })
  })
})
