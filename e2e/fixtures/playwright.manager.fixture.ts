// First, so helpers that read env at load time (anvil-client, l2-fork) see it.
import '../helpers/load-e2e-env.js'
import {
  injectHeadlessWeb3Provider,
  type Web3ProviderBackend,
} from '@ensdomains/headless-web3-provider'
import type { Page } from '@playwright/test'
import { test as base } from '@playwright/test'
import type { Address, Hash } from 'viem'
import { bytesToHex } from 'viem'
import {
  mnemonicToAccount,
  nonceManager,
  privateKeyToAccount,
} from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { testClient } from '../helpers/anvil-client.js'
import { waitForBignameName } from '../helpers/bigname-sync.js'
import { type CcipGateway, startCcipGateway } from '../helpers/ccip-gateway.js'
import { L2_FORKS } from '../helpers/l2-fork.js'
import {
  connectWithHeadlessWallet,
  dismissBackendAuthModal,
  PERMITTED_SIGN_KINDS,
  signInBackendAuthModal,
} from '../helpers/manager-auth.js'
import { createBignameMock, type MockDomain } from '../helpers/mock-bigname.js'
import type { PortalAccounts } from '../helpers/portal-auth.js'
import { routeToLocalFork } from '../projects/migration-matrix/local-fork-routing.js'
import { createMakeName } from './makeName.js'
import { createMakeV2Name, type V2NameConfig } from './makeV2Name.js'
import {
  createMakeOffchainName,
  type OffchainName,
  type OffchainNameConfig,
} from './offchainName.js'
import { createTime, type Time } from './time.js'

// Override Sepolia chain to point at the local Anvil fork. The headless
// provider's internal walletClient uses this RPC to sign/submit.
const ANVIL_RPC_URL = process.env.ANVIL_RPC_URL ?? 'http://127.0.0.1:8545'
export const localSepolia = {
  ...sepolia,
  rpcUrls: { default: { http: [ANVIL_RPC_URL] } },
} as const

export const MIGRATION_FEATURE_FLAGS = { migration: true } as const
export const PROFILE_FEATURE_FLAGS = { 'profile-view-new': true } as const
const FEATURE_FLAG_OVERRIDE_TIMEOUT = 10_000

export async function mockManagerPostHog(page: Page): Promise<void> {
  await page.route('https://posthog.e2e.invalid/**', (route) =>
    route.fulfill({ json: { featureFlags: {}, featureFlagPayloads: {} } }),
  )
}

export async function overrideManagerFeatureFlags(
  page: Page,
  featureFlags: Record<string, boolean>,
): Promise<void> {
  await page.addInitScript((featureFlags) => {
    type PostHogWindow = Window & {
      managerFeatureFlagsOverridden?: boolean
      posthog?: {
        __loaded?: boolean
        featureFlags?: {
          overrideFeatureFlags(options: {
            flags: Record<string, boolean>
          }): void
        }
      }
    }

    const applyOverride = () => {
      const postHogWindow = window as PostHogWindow
      const posthog = postHogWindow.posthog

      if (!posthog?.__loaded || !posthog.featureFlags) return false

      posthog.featureFlags.overrideFeatureFlags({
        flags: featureFlags,
      })
      postHogWindow.managerFeatureFlagsOverridden = true
      return true
    }

    if (applyOverride()) return

    const interval = window.setInterval(() => {
      if (applyOverride()) window.clearInterval(interval)
    }, 10)
  }, featureFlags)
}

export async function waitForManagerFeatureFlagOverride(
  page: Page,
): Promise<void> {
  await page
    .waitForFunction(
      () =>
        (
          window as Window & {
            managerFeatureFlagsOverridden?: boolean
          }
        ).managerFeatureFlagsOverridden === true,
      undefined,
      { timeout: FEATURE_FLAG_OVERRIDE_TIMEOUT },
    )
    .catch((cause: unknown) => {
      throw new Error(
        `PostHog feature flag override was not applied within ${FEATURE_FLAG_OVERRIDE_TIMEOUT}ms`,
        { cause },
      )
    })
}

// ---------------------------------------------------------------------------
// Accounts — derived from the default Anvil mnemonic
// ---------------------------------------------------------------------------
// The connected e2e user is mnemonic account 0 ('user'); the on-chain name
// fixtures register to the same account so the manager surfaces them as owned.
const DEFAULT_MNEMONIC =
  'test test test test test test test test test test test junk'
const ACCOUNT_USERS = ['user', 'user2', 'user3', 'user4'] as const

export function createAccounts(addressIndexOffset = 0): PortalAccounts {
  const { accountList, privateKeys } = ACCOUNT_USERS.reduce<{
    accountList: { address: Address }[]
    privateKeys: Hash[]
  }>(
    (acc, _, index) => {
      const { getHdKey } = mnemonicToAccount(DEFAULT_MNEMONIC, {
        addressIndex: addressIndexOffset + index,
      })
      const { privateKey } = getHdKey()
      if (!privateKey)
        throw new Error(`No private key at index ${addressIndexOffset + index}`)
      const pk = bytesToHex(privateKey) as Hash
      const account = privateKeyToAccount(pk, { nonceManager })
      return {
        accountList: [...acc.accountList, account],
        privateKeys: [...acc.privateKeys, pk],
      }
    },
    { accountList: [], privateKeys: [] },
  )

  return {
    getAddress: (user: string = 'user'): Address => {
      const index = ACCOUNT_USERS.indexOf(
        user as (typeof ACCOUNT_USERS)[number],
      )
      if (index < 0) throw new Error(`User not found: ${user}`)
      return accountList[index].address
    },
    getAllPrivateKeys: () => privateKeys,
    getPrivateKey: (user: string = 'user'): Hash => {
      const index = ACCOUNT_USERS.indexOf(
        user as (typeof ACCOUNT_USERS)[number],
      )
      if (index < 0) throw new Error(`User not found: ${user}`)
      return privateKeys[index]
    },
  }
}

// Shared bigname mock, active only when E2E_MOCK_BIGNAME=true.
const bignameMock = createBignameMock()

type ManagerFixtures = {
  /** Test accounts derived from the Anvil mnemonic. */
  accounts: PortalAccounts
  /** Headless web3 wallet backend — use to authorize transactions. */
  wallet: Web3ProviderBackend
  /**
   * Page with the headless wallet connected via the connect dialog and the
   * BackendAuthModal dismissed. The default page for tests
   * that don't need backend-gated state.
   */
  connectedPage: Page
  /** `connectedPage` with the new profile view feature flag applied. */
  profileConnectedPage: Page
  /** `connectedPage` with the migration feature flag applied. */
  migrationConnectedPage: Page
  /**
   * Same as `connectedPage` but completes the BackendAuthModal SIWE prompt
   * instead of dismissing it. Required for backend-gated features
   * (notification settings, favorites, etc). Hits the deployed worker.
   */
  authenticatedPageWithBackend: Page
  /** Backend-authenticated page with the new profile view feature flag applied. */
  profileAuthenticatedPageWithBackend: Page
  /** Time fixture for syncing anvil block time with the browser clock. */
  time: Time
  /** Register names on the anvil fork (supports expired / premium states). */
  makeName: ReturnType<typeof createMakeName>
  /**
   * Register a V2 .eth name on-chain to the connected user's EOA (Anvil
   * account 0), or to account 1 with `owner: 'other'`. When
   * E2E_MOCK_BIGNAME=true the name is fed into the mock so dashboard/profile
   * queries return it.
   */
  makeV2Name: (config: V2NameConfig) => Promise<string>
  /** A local CCIP-Read gateway, started per test (helpers/ccip-gateway.ts). */
  ccipGateway: CcipGateway
  /**
   * Register a V1 name owned by `user` whose resolver answers only through
   * `ccipGateway`, plus an ownerless wildcard subname under it.
   */
  makeOffchainName: (config?: OffchainNameConfig) => Promise<OffchainName>
  /**
   * bigname mock control. When E2E_MOCK_BIGNAME=true, call `addName()` after
   * on-chain registration so dashboard/profile queries return the name.
   */
  mockBigname: {
    addName: (domain: MockDomain) => void
    readonly removeName: (name: string) => void
    enabled: boolean
  }
}

/**
 * Connect the headless wallet through the connect dialog. CI runs the HCA path
 * (VITE_FF_USE_EOA=false; see apps/manager/.env.ci): the smart-account machine
 * initialises, but the EnableSessions modal is now gated behind the "Pay with
 * stablecoins" action — it does NOT appear on connect. Only the BackendAuth
 * (SIWE) modal appears once connected, handled by the caller. In EOA mode the
 * gate is a no-op (the signer is an EOA), so no session modal appears at all.
 */
export async function connectHeadless(
  page: Page,
  wallet: Web3ProviderBackend,
): Promise<void> {
  const baseURL = process.env.MANAGER_APP_URL ?? 'http://localhost:3000'
  await page.goto(baseURL, {
    waitUntil:
      process.env.MATRIX_LOCAL_RPC_ONLY === '1' ? 'domcontentloaded' : 'load',
  })
  await Promise.race([
    page.waitForLoadState('networkidle'),
    page.waitForTimeout(5_000),
  ]).catch(() => {})

  await connectWithHeadlessWallet(page, wallet)
}

export const test = base.extend<ManagerFixtures>({
  // Install the bigname mock on every page when E2E_MOCK_BIGNAME=true.
  // Nothing indexes the local chain, so bigname reads are answered from the mock.
  page: async ({ page }, use) => {
    await mockManagerPostHog(page)
    // Answer the analytics banner up front so it never covers a control.
    await page.context().addCookies([
      {
        name: 'ens_analytics_consent',
        value: '0',
        url: process.env.MANAGER_APP_URL ?? 'http://localhost:3000',
      },
    ])
    if (process.env.MATRIX_LOCAL_RPC_ONLY === '1') await routeToLocalFork(page)
    await bignameMock.installIfEnabled(page)
    await use(page)
    if (process.env.MATRIX_LOCAL_RPC_ONLY === '1')
      await page.unrouteAll({ behavior: 'ignoreErrors' })
  },

  accounts: async ({}, use) => {
    await use(createAccounts())
  },

  // Inject the headless web3 provider before any navigation so EIP-6963
  // injected-wallet discovery surfaces it as "Headless Web3 Provider". Only
  // message-signing is auto-permitted; eth_sendTransaction is authorized
  // explicitly by the specs (see PERMITTED_SIGN_KINDS).
  wallet: async ({ page, accounts }, use) => {
    // The connected user is Anvil account 0 (0xf39F…2266), a well-known
    // account that carries leftover contract code on the Sepolia fork. The
    // UI registration mints an ERC-1155 name to it, and the safe-transfer
    // receiver check reverts against a non-receiver contract. Clear the code
    // so it behaves as a plain EOA (mirrors makeV2Name's owner handling).
    await testClient
      .setCode({ address: accounts.getAddress('user'), bytecode: '0x' })
      .catch(() => {})

    const wallet = await injectHeadlessWeb3Provider({
      page,
      privateKeys: accounts.getAllPrivateKeys(),
      // The opt-in L2 forks a registration can be paid from (`--profile l2`);
      // the wallet only touches one when a spec pays from it.
      chains: [localSepolia, ...L2_FORKS.map((fork) => fork.chain)],
      permitted: [...PERMITTED_SIGN_KINDS],
    })
    await use(wallet)
  },

  connectedPage: async ({ page, wallet }, use) => {
    await connectHeadless(page, wallet)
    await dismissBackendAuthModal(page)
    await use(page)
  },

  profileConnectedPage: async ({ page, wallet }, use) => {
    await overrideManagerFeatureFlags(page, PROFILE_FEATURE_FLAGS)
    await connectHeadless(page, wallet)
    await dismissBackendAuthModal(page)
    await waitForManagerFeatureFlagOverride(page)
    await use(page)
  },

  migrationConnectedPage: async ({ page, wallet }, use) => {
    await overrideManagerFeatureFlags(page, MIGRATION_FEATURE_FLAGS)
    await connectHeadless(page, wallet)
    await dismissBackendAuthModal(page)
    await waitForManagerFeatureFlagOverride(page)
    await use(page)
  },

  authenticatedPageWithBackend: async ({ page, wallet }, use) => {
    await connectHeadless(page, wallet)
    await signInBackendAuthModal(page)
    await use(page)
  },

  profileAuthenticatedPageWithBackend: async ({ page, wallet }, use) => {
    await overrideManagerFeatureFlags(page, PROFILE_FEATURE_FLAGS)
    await connectHeadless(page, wallet)
    await signInBackendAuthModal(page)
    await waitForManagerFeatureFlagOverride(page)
    await use(page)
  },

  time: async ({ page }, use) => {
    await use(createTime({ page }))
  },

  makeName: async ({ accounts, time }, use) => {
    await use(createMakeName({ accounts, time }))
  },

  makeV2Name: async ({ time, accounts }, use) => {
    const userAccount = privateKeyToAccount(accounts.getPrivateKey('user'))
    const otherAccount = privateKeyToAccount(accounts.getPrivateKey('user2'))
    const inner = createMakeV2Name({ time, userAccount, otherAccount })

    await use(async (config: V2NameConfig) => {
      const name = await inner(config)
      // Unfreeze the browser clock after registration so app timers
      // (receipt polling, dialog transitions) tick at real speed.
      await time.resume()
      if (bignameMock.enabled) {
        const ownerAddress =
          config.owner === 'other'
            ? accounts.getAddress('user2')
            : accounts.getAddress('user')
        bignameMock.addName({
          name,
          owner: ownerAddress,
          records: config.records,
        })
      } else {
        // The real local bigname has to index the name before the dashboard,
        // search or profile can list it.
        await waitForBignameName(name)
      }
      return name
    })
  },

  ccipGateway: async ({}, use) => {
    const gateway = await startCcipGateway()
    await use(gateway)
    await gateway.close()
  },

  makeOffchainName: async ({ accounts, ccipGateway }, use) => {
    const inner = createMakeOffchainName({
      gateway: ccipGateway,
      userAccount: privateKeyToAccount(accounts.getPrivateKey('user')),
    })
    await use(async (config) => {
      const offchainName = await inner(config)
      if (bignameMock.enabled)
        bignameMock.addName({
          name: offchainName.name,
          owner: accounts.getAddress('user'),
          resolver: offchainName.resolver,
          protocol: 'v1',
        })
      return offchainName
    })
  },

  mockBigname: async ({}, use) => {
    await use({
      addName: bignameMock.addName,
      removeName: bignameMock.removeName,
      enabled: bignameMock.enabled,
    })
  },
})

export { expect } from '@playwright/test'
export {
  authorizeApproveIfRequested,
  authorizeTransaction,
  authorizeTransactions,
  authorizeTransactionsWhile,
} from '../helpers/manager-auth.js'
