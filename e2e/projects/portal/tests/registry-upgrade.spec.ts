import assert from 'node:assert/strict'
import {
  compareRegistryRepair,
  type RegistryRepairState,
  readRegistryRepairState,
} from '@ens-apps/migration'
import { ensL1Contracts, supportedL1Chains } from '@ensdomains/ensjs/chain'
import { registryRoles } from '@ensdomains/ensjs/utils/v2'
import type { Web3ProviderBackend } from '@ensdomains/headless-web3-provider'
import { expect, type Page } from '@playwright/test'
import {
  type Account,
  type Address,
  createWalletClient,
  getAddress,
  http,
  parseAbi,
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
import type { Participant } from '../../../fixtures/wallets.js'
import { publicClient } from '../../../helpers/anvil-client.js'
import { connectWithHeadlessWallet } from '../../../helpers/portal-auth.js'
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
