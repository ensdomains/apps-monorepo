/**
 * Portal subnames and registries — plan §5.D.
 *
 * Oracles are on-chain: `getSubregistry` for registry wiring, `getStatus` for
 * whether a subname exists, and the role bitmap for who may create or delete.
 * The tables are the thing under test, so they are never their own evidence.
 *
 * Two things about this surface shape the tests:
 *
 * 1. The paused create action and delete affordance are gated on
 *    `ROLE_REGISTRAR` and `ROLE_UNREGISTER` **at the subregistry's ROOT resource**
 *    (label `''`), not on the parent name's roles — see `routes/$name/subnames.tsx`. A name's
 *    owner is not automatically able to manage names inside its subregistry;
 *    they can because `makeSubname` deploys that registry with them as admin.
 * 2. The subnames list is indexer-backed (`useSubnames` reads bigname), so every assertion here waits for the
 *    indexer first. See `helpers/indexer-sync.ts` for why that race is silent.
 */

import { getOwner } from '@ensdomains/ensjs/public/v2'
import type { Locator, Page } from '@playwright/test'
import {
  type Account,
  type Address,
  createWalletClient,
  encodeAbiParameters,
  http,
  isAddressEqual,
  keccak256,
  maxUint64,
  namehash,
  pad,
  parseAbi,
  toHex,
  zeroAddress,
} from 'viem'
import {
  generatePrivateKey,
  type PrivateKeyAccount,
  privateKeyToAccount,
} from 'viem/accounts'
import {
  type MakeSubname,
  registerSubname,
} from '../../../fixtures/makeSubname.js'
import {
  createMakeV1Name,
  V1_BASE_REGISTRAR,
  V1_ENS_REGISTRY,
} from '../../../fixtures/makeV1Name.js'
import { makeV1RegistrySubname } from '../../../fixtures/makeV1RegistrySubname.js'
import {
  connectWithHeadlessWallet,
  expect,
  type PortalFixtures,
  portalBignameMock,
  test,
} from '../../../fixtures/playwright.portal.fixture.js'
import {
  publicClient,
  testClient,
  walletClient,
} from '../../../helpers/anvil-client.js'
import { isRealBigname } from '../../../helpers/bigname-sync.js'
import {
  waitForIndexedBlock,
  waitForIndexedName,
} from '../../../helpers/indexer-sync.js'
import {
  accountHasRoles,
  ETH_REGISTRY,
  grantNameRoles,
} from '../../../helpers/role-assertions.js'
import { driveTransactionsToSuccess } from '../../../helpers/transaction-modal.js'

const PORTAL_APP_URL = process.env.PORTAL_APP_URL ?? 'http://localhost:3001'

const deleteSubnameTx = (subname: string) => `tx-delete-ens-subname-${subname}`

/**
 * The desktop subnames table. `SubnamesTable` renders the same rows twice —
 * a `md:hidden` card stack for mobile and a real `<table>` for desktop — so
 * any unscoped row locator matches two elements and trips strict mode.
 */
const subnamesTable = (page: import('@playwright/test').Page) =>
  page.locator('table')

const REGISTRY_ABI = parseAbi([
  'function getSubregistry(string label) view returns (address)',
  'function getStatus(uint256 anyId) view returns (uint8)',
])

/** `PermissionedRegistry.getStatus` — 0 available, 1 reserved, 2 registered. */
const REGISTERED = 2

async function subnameStatus(registryAddress: `0x${string}`, label: string) {
  const { keccak256, toHex } = await import('viem')
  return publicClient.readContract({
    address: registryAddress,
    abi: REGISTRY_ABI,
    functionName: 'getStatus',
    args: [BigInt(keccak256(toHex(label)))],
  })
}

test.describe('Portal subnames', () => {
  test.describe.configure({ timeout: 300_000 })

  for (const { title, label, ancestors, scenario } of [
    {
      title:
        'offers 3LD creation on a registry from the current implementation',
      label: 'sub-d2',
      ancestors: [],
      scenario: '@scenario:D2',
    },
    {
      title:
        'offers 4LD creation on a 3LD registry from the current implementation',
      label: 'sub-d3',
      ancestors: ['mid'],
      scenario: '@scenario:D3',
    },
  ] as const) {
    test(title, { tag: ['@smoke', scenario] }, async ({
      portalPage: page,
      wallet,
      makeName,
      makeSubname,
    }) => {
      await connectWithHeadlessWallet(page, wallet)

      const parent = await makeName({ label, owner: 'user' })
      // Seed through the fixture so the target has a subregistry and the
      // connected owner holds the registrar role, even for the nested case.
      await makeSubname({
        parent,
        levels: [...ancestors.map((label) => ({ label })), { label: 'seed' }],
      })
      const name = [...ancestors, parent].join('.')

      await waitForIndexedBlock()
      await page.goto(`${PORTAL_APP_URL}/${name}/subnames`, {
        waitUntil: 'domcontentloaded',
      })
      await expect(
        page.getByRole('link', { name: 'Create subname' }),
      ).toHaveAttribute('href', /create-subname/)

      await page.goto(`${PORTAL_APP_URL}/${name}/create-subname`, {
        waitUntil: 'domcontentloaded',
      })
      await expect(page).toHaveURL(`${PORTAL_APP_URL}/${name}/create-subname`)
      await expect(page.locator('#label')).toBeVisible()
    })
  }

  test('does not offer subname creation without ROLE_REGISTRAR', {
    tag: ['@scenario:D4'],
  }, async ({ portalPage: page, wallet, makeName, makeSubname, wallets }) => {
    await connectWithHeadlessWallet(page, wallet)

    const parent = await makeName({ label: 'sub-d4', owner: 'user' })
    await makeSubname({ parent, levels: [{ label: 'seed' }] })

    // The stranger holds nothing on the subregistry's root resource, which
    // is what the create affordance is gated on.
    await waitForIndexedBlock()
    await wallets.switchTo('stranger')
    await page.goto(`${PORTAL_APP_URL}/${parent}/subnames`)
    await expect(page.getByRole('heading', { name: /Subnames/ })).toBeVisible()

    await expect(
      page.getByRole('link', { name: 'Create subname' }),
      'a wallet without ROLE_REGISTRAR must not be offered subname creation',
    ).toHaveCount(0, { timeout: 30_000 })
    await expect(
      page.getByRole('button', { name: 'Create subname' }),
    ).toHaveCount(0)
  })

  test('deletes a subname', { tag: ['@scenario:D5'] }, async ({
    portalPage: page,
    wallet,
    makeName,
    makeSubname,
  }) => {
    // The delete button lives on the subnames list, which reads bigname. The
    // route mock serves every list as empty and cannot learn a subname created
    // during the test, so there is no row to act on without a real indexer.
    test.skip(!isRealBigname, 'needs a real bigname to list the seeded subname')
    await connectWithHeadlessWallet(page, wallet)

    const parent = await makeName({ label: 'sub-d5', owner: 'user' })
    const { levels } = await makeSubname({
      parent,
      levels: [{ label: 'doomed' }],
    })
    const target = levels[0]
    expect(await subnameStatus(target.registryAddress, 'doomed')).toBe(
      REGISTERED,
    )

    await waitForIndexedName(target.name)
    await page.goto(`${PORTAL_APP_URL}/${parent}/subnames`)
    await subnamesTable(page)
      .getByRole('button', { name: `Delete ${target.name}` })
      .click({ timeout: 30_000 })
    // The trash icon only arms an inline confirm on the row; the transaction
    // modal opens on "Confirm" (SubnamesTable.tsx `pendingDeleteName`).
    await subnamesTable(page)
      .getByRole('button', { name: 'Confirm' })
      .click({ timeout: 15_000 })

    await driveTransactionsToSuccess(page, wallet, [
      deleteSubnameTx(target.name),
    ])

    expect(
      await subnameStatus(target.registryAddress, 'doomed'),
      'unregister should clear the name on-chain, not just hide the row',
    ).not.toBe(REGISTERED)
  })

  test('does not offer deletion without ROLE_UNREGISTER', {
    tag: ['@scenario:D6'],
  }, async ({ portalPage: page, wallet, makeName, makeSubname, wallets }) => {
    // Same as D5: the row under test only exists in a real bigname index.
    test.skip(!isRealBigname, 'needs a real bigname to list the seeded subname')
    await connectWithHeadlessWallet(page, wallet)

    const parent = await makeName({ label: 'sub-d6', owner: 'user' })
    const { levels } = await makeSubname({
      parent,
      levels: [{ label: 'keepme' }],
    })

    await waitForIndexedName(levels[0].name)
    await wallets.switchTo('stranger')
    await page.goto(`${PORTAL_APP_URL}/${parent}/subnames`)

    // The row itself stays visible — subnames are public. Only the delete
    // action must be gone.
    await expect(
      subnamesTable(page).getByText(levels[0].name, { exact: true }),
    ).toBeVisible({ timeout: 30_000 })
    await expect(
      page.getByRole('button', { name: `Delete ${levels[0].name}` }),
      'a wallet without ROLE_UNREGISTER must not be offered deletion',
    ).toHaveCount(0)
  })
})

test.describe('Portal registry', () => {
  test.describe.configure({ timeout: 300_000 })

  test('offers subregistry deployment for a name that has none', {
    tag: ['@scenario:D1'],
  }, async ({ portalPage: page, wallet, makeName }) => {
    await connectWithHeadlessWallet(page, wallet)

    const name = await makeName({ label: 'sub-d1', owner: 'user' })
    const label = name.replace(/\.eth$/, '')
    const ethRegistry = (await import('../../../helpers/role-assertions.js'))
      .ETH_REGISTRY

    expect(
      await publicClient.readContract({
        address: ethRegistry,
        abi: REGISTRY_ABI,
        functionName: 'getSubregistry',
        args: [label],
      }),
      'a freshly registered 2LD has no subregistry',
    ).toBe(zeroAddress)

    await waitForIndexedBlock()
    await page.goto(`${PORTAL_APP_URL}/${name}/subnames`)

    // The owner holds ROLE_SET_SUBREGISTRY, so they are offered the deploy
    // route rather than the "you do not have permission" copy.
    await expect(page.getByText('No subregistry')).toBeVisible({
      timeout: 30_000,
    })
    await expect(
      page.getByRole('link', { name: 'Deploy subregistry' }),
    ).toBeVisible()
  })

  test('subnames registered under a shared registry attribute to the wrong parent name (E2E-007)', {
    tag: ['@scenario:D9'],
  }, async ({ portalPage: page, wallet, makeName, makeSubname, wallets }) => {
    // Repro for a Slack report: koala.eth deploys a registry and registers
    // `blue`/`grey`; kangaroo.eth then links to that SAME registry via
    // "use a pre-existing registry contract" and registers its own
    // `eastern`/`western`. When koala.eth — the original deployer — later
    // registers ANOTHER subname from its own /subnames page, the indexer
    // attributes it to kangaroo.eth instead, because it tracks a single
    // mutable registry -> parent-name pointer rather than per-registration
    // provenance (see SubregistryConfigurator.tsx's `setSubregistry` call,
    // which has no uniqueness check against a registry already in use).
    test.fail()

    await connectWithHeadlessWallet(page, wallet)

    const suffix = Date.now().toString(36)
    const koala = await makeName({ label: `koala-${suffix}`, owner: 'user' })
    const kangaroo = await makeName({
      label: `kangaroo-${suffix}`,
      owner: 'user',
    })

    // koala.eth deploys its own registry and registers a first subname in it.
    const { levels } = await makeSubname({
      parent: koala,
      levels: [{ label: 'blue' }],
    })
    const sharedRegistry = levels[0].registryAddress

    // kangaroo.eth links to koala's already-deployed registry through the
    // portal's own "use a pre-existing registry contract" flow.
    await waitForIndexedBlock()
    await page.goto(`${PORTAL_APP_URL}/${kangaroo}/registry`)
    await page
      .getByRole('button', { name: 'Configure registry' })
      .click({ timeout: 30_000 })
    await page.locator('#registry-option-use-existing').click()
    await page.locator('#contract-address').fill(sharedRegistry)
    await page.getByRole('button', { name: 'Deploy' }).click()
    await driveTransactionsToSuccess(page, wallet, ['tx-set-subregistry'])

    // Seed creation through the fixture while the standalone UI is paused.
    // kangaroo.eth creates its own subname in the now-shared registry.
    await waitForIndexedBlock()
    await registerSubname(
      {
        registryAddress: sharedRegistry,
        label: 'eastern',
        parentLabel: koala.replace(/\.eth$/, ''),
      },
      wallets.account('owner'),
    )
    await waitForIndexedName(`eastern.${kangaroo}`)

    // koala.eth — the ORIGINAL registry owner — registers another subname
    // after kangaroo.eth has linked in.
    await registerSubname(
      {
        registryAddress: sharedRegistry,
        label: 'purple',
        parentLabel: koala.replace(/\.eth$/, ''),
      },
      wallets.account('owner'),
    )

    expect(
      await subnameStatus(sharedRegistry, 'purple'),
      `purple.${koala} should be REGISTERED in ${sharedRegistry}`,
    ).toBe(REGISTERED)

    // The indexer never creates an entity under the literal string
    // "purple.<koala>" at all — it names the child using whichever parent
    // currently "owns" the shared registry, i.e. kangaroo. Waiting on that
    // name (rather than the one actually registered from) is what makes this
    // wait deterministic instead of a 60s timeout.
    await waitForIndexedName(`purple.${kangaroo}`)

    // Mirror evidence, both assertions expected to PASS on their own —
    // deliberately not part of the test.fail() below:
    // 1. koala.eth's page still correctly shows the subname it legitimately
    //    registered before kangaroo.eth ever linked in.
    await page.goto(`${PORTAL_APP_URL}/${koala}/subnames`)
    await expect(
      subnamesTable(page).getByText(`blue.${koala}`, { exact: true }),
      `blue.${koala} predates the registry being shared and must still show`,
    ).toBeVisible({ timeout: 30_000 })
    // 2. kangaroo.eth's page shows BOTH its own subname AND the one koala.eth
    //    registered by koala.eth's owner — the flip side of the bug.
    await page.goto(`${PORTAL_APP_URL}/${kangaroo}/subnames`)
    await expect(
      subnamesTable(page).getByText(`eastern.${kangaroo}`, { exact: true }),
      `eastern.${kangaroo} is kangaroo.eth's own subname and must show`,
    ).toBeVisible({ timeout: 30_000 })
    await expect(
      subnamesTable(page).getByText(`purple.${kangaroo}`, { exact: true }),
      `kangaroo.eth incorrectly gains "purple", which was registered by ${koala}'s owner`,
    ).toBeVisible({ timeout: 30_000 })

    // Oracle (this is the one expected to fail): a subname registered by
    // koala.eth's owner must appear on koala.eth's /subnames
    // page — not on kangaroo.eth's, just because kangaroo.eth also points at
    // the same registry contract.
    await page.goto(`${PORTAL_APP_URL}/${koala}/subnames`)
    await expect(
      subnamesTable(page).getByText(`purple.${koala}`, { exact: true }),
      `purple.${koala} was created by ${koala}'s owner and must appear there, not under ${kangaroo}`,
    ).toBeVisible({ timeout: 30_000 })
  })

  test('subnames registered under a shared registry attribute to the wrong parent name, with separate owners (E2E-007)', {
    tag: ['@scenario:D9'],
  }, async ({ portalPage: page, wallet, makeName, makeSubname, wallets }) => {
    // Same defect as the previous test, but matching the Slack report's
    // primary scenario more closely: koala.eth and kangaroo.eth are owned by
    // two DIFFERENT wallets, not one. Linking to an already-in-use registry
    // grants no roles there, so kangaroo.eth's owner cannot create a subname
    // in it until koala.eth's owner explicitly grants ROLE_REGISTRAR — the
    // "its address is then granted all manager registry roles" step from the
    // report. Once that's done, the misattribution still happens the same
    // way as the single-owner case.
    test.fail()

    await connectWithHeadlessWallet(page, wallet)

    const suffix = Date.now().toString(36)
    // koala.eth is owned by 'user' (the 'owner' participant, and the wallet
    // that starts out connected). kangaroo.eth is owned by 'user2' (the
    // 'manager' participant) — a genuinely different address.
    const koala = await makeName({ label: `koala-${suffix}`, owner: 'user' })
    const kangaroo = await makeName({
      label: `kangaroo-${suffix}`,
      owner: 'user2',
    })

    // koala.eth's owner deploys its own registry and registers a first
    // subname in it. `makeSubname` always signs as the 'owner' participant,
    // which is exactly who owns koala.eth here.
    const { levels } = await makeSubname({
      parent: koala,
      levels: [{ label: 'blue' }],
    })
    const sharedRegistry = levels[0].registryAddress

    // koala.eth's owner grants kangaroo.eth's owner ROLE_REGISTRAR at the
    // shared registry's root resource — otherwise kangaroo.eth's own
    // /create-subname affordance would not even be offered (D4).
    await grantNameRoles(
      { label: '', registryAddress: sharedRegistry },
      wallets.address('manager'),
      ['ROLE_REGISTRAR'],
      wallets.account('owner'),
    )

    // kangaroo.eth's owner links to koala.eth's already-deployed registry
    // through the portal's own "use a pre-existing registry contract" flow,
    // then registers its own subname in it.
    await wallets.switchTo('manager')
    await waitForIndexedBlock()
    await page.goto(`${PORTAL_APP_URL}/${kangaroo}/registry`)
    await page
      .getByRole('button', { name: 'Configure registry' })
      .click({ timeout: 30_000 })
    await page.locator('#registry-option-use-existing').click()
    await page.locator('#contract-address').fill(sharedRegistry)
    await page.getByRole('button', { name: 'Deploy' }).click()
    await driveTransactionsToSuccess(page, wallet, ['tx-set-subregistry'])

    await waitForIndexedBlock()
    await registerSubname(
      {
        registryAddress: sharedRegistry,
        label: 'eastern',
        parentLabel: koala.replace(/\.eth$/, ''),
      },
      wallets.account('manager'),
    )
    await waitForIndexedName(`eastern.${kangaroo}`)

    // koala.eth's owner — the ORIGINAL registry owner — registers another
    // subname after kangaroo.eth has linked in.
    await wallets.switchTo('owner')
    await registerSubname(
      {
        registryAddress: sharedRegistry,
        label: 'purple',
        parentLabel: koala.replace(/\.eth$/, ''),
      },
      wallets.account('owner'),
    )

    expect(
      await subnameStatus(sharedRegistry, 'purple'),
      `purple.${koala} should be REGISTERED in ${sharedRegistry}`,
    ).toBe(REGISTERED)

    // As in the same-owner test, the indexer names the child after whichever
    // parent currently owns the shared registry — kangaroo, not koala.
    await waitForIndexedName(`purple.${kangaroo}`)

    // Mirror evidence (expected to PASS): koala.eth still correctly shows its
    // own pre-existing subname, and kangaroo.eth incorrectly gains "purple"
    // in addition to its own "eastern".
    await page.goto(`${PORTAL_APP_URL}/${koala}/subnames`)
    await expect(
      subnamesTable(page).getByText(`blue.${koala}`, { exact: true }),
      `blue.${koala} predates the registry being shared and must still show`,
    ).toBeVisible({ timeout: 30_000 })
    await page.goto(`${PORTAL_APP_URL}/${kangaroo}/subnames`)
    await expect(
      subnamesTable(page).getByText(`eastern.${kangaroo}`, { exact: true }),
      `eastern.${kangaroo} is kangaroo.eth's own subname and must show`,
    ).toBeVisible({ timeout: 30_000 })
    await expect(
      subnamesTable(page).getByText(`purple.${kangaroo}`, { exact: true }),
      `kangaroo.eth incorrectly gains "purple", which was registered by ${koala}'s owner`,
    ).toBeVisible({ timeout: 30_000 })

    // Oracle (expected to fail): a subname registered by koala.eth's owner
    // must appear on koala.eth's /subnames page — not on
    // kangaroo.eth's, even though the two names are owned by different
    // wallets.
    await page.goto(`${PORTAL_APP_URL}/${koala}/subnames`)
    await expect(
      subnamesTable(page).getByText(`purple.${koala}`, { exact: true }),
      `purple.${koala} was created by ${koala}'s owner and must appear there, not under ${kangaroo}`,
    ).toBeVisible({ timeout: 30_000 })
  })
})

test.describe('Portal registry — protocol invariants (shared registries)', () => {
  test.describe.configure({ timeout: 300_000 })

  test('a shared registry resolves every label identically under every linked parent name, on-chain — by protocol design, not a bug', {
    tag: ['@scenario:D9'],
  }, async ({ portalPage: page, wallet, makeName, makeSubname, wallets }) => {
    // Follow-up to E2E-007/E2E-008: once abc.eth and def.eth share a
    // registry, is it even valid for "1.def" to resolve — given "1" was
    // registered through abc.eth's own page — or is that itself a bug?
    //
    // Answer, proven here on-chain (ensjs `getOwner`, exactly what the app
    // uses — no UI, no indexer): YES, fully valid, by protocol design. A
    // `PermissionedRegistry` stores owner / resolver / subregistry / expiry
    // per LABEL (via its canonical id) with no notion of "which parent name I
    // belong to" anywhere in its state. Once two 2LDs both point their
    // subregistry slot at the same registry contract, EVERY label in it is
    // equally, correctly resolvable through EITHER parent's namespace —
    // regardless of which parent's UI registered it, and regardless of
    // registration order relative to the sharing. There is no "real" parent
    // at the contract level; both are simultaneously, symmetrically correct.
    // E2E-007's defect is that the INDEXER instead behaves as if there is
    // exactly one true parent, and silently picks the wrong one.
    await connectWithHeadlessWallet(page, wallet)

    const suffix = Date.now().toString(36)
    const abc = await makeName({ label: `abc-${suffix}`, owner: 'user' })
    const def = await makeName({ label: `def-${suffix}`, owner: 'user' })

    // abc deploys its own registry and registers "1" before def ever links.
    const { levels } = await makeSubname({
      parent: abc,
      levels: [{ label: '1' }],
    })
    const sharedRegistry = levels[0].registryAddress

    // def links to abc's already-deployed registry through the portal's own
    // "use a pre-existing registry contract" flow.
    await waitForIndexedBlock()
    await page.goto(`${PORTAL_APP_URL}/${def}/registry`)
    await page
      .getByRole('button', { name: 'Configure registry' })
      .click({ timeout: 30_000 })
    await page.locator('#registry-option-use-existing').click()
    await page.locator('#contract-address').fill(sharedRegistry)
    await page.getByRole('button', { name: 'Deploy' }).click()
    await driveTransactionsToSuccess(page, wallet, ['tx-set-subregistry'])

    const chainOwner = async (name: string) =>
      (
        (await getOwner(publicClient as never, { name } as never)) as
          | string
          | null
          | undefined
      )?.toLowerCase()

    // Case 1: "1" predates the sharing, registered by abc's owner. def.eth
    // has done nothing except link the registry — it never touched "1" —
    // yet "1.def" resolves, on-chain, to the exact same owner.
    const owner1abc = await chainOwner(`1.${abc}`)
    const owner1def = await chainOwner(`1.${def}`)
    expect(owner1abc, '"1.abc" must resolve to a real owner').toBeTruthy()
    expect(
      owner1def,
      '"1.def" must resolve to the SAME owner as "1.abc" — same registry, same label, same token; the registry has no concept of "which parent"',
    ).toBe(owner1abc)

    // Case 2: abc's owner registers "2" AFTER def has already linked in.
    await waitForIndexedBlock()
    await registerSubname(
      {
        registryAddress: sharedRegistry,
        label: '2',
        parentLabel: abc.replace(/\.eth$/, ''),
      },
      wallets.account('owner'),
    )

    const owner2abc = await chainOwner(`2.${abc}`)
    const owner2def = await chainOwner(`2.${def}`)
    expect(
      owner2def,
      '"2" was registered after sharing — "2.def" must still resolve to the same owner as "2.abc"',
    ).toBe(owner2abc)

    // Case 3: another label in the shared registry resolves under def too.
    await registerSubname(
      {
        registryAddress: sharedRegistry,
        label: '3',
        parentLabel: abc.replace(/\.eth$/, ''),
      },
      wallets.account('owner'),
    )

    const owner3def = await chainOwner(`3.${def}`)
    const owner3abc = await chainOwner(`3.${abc}`)
    expect(
      owner3abc,
      '"3.abc" must still resolve to the same owner as "3.def"',
    ).toBe(owner3def)

    // Records do NOT follow this symmetry, even though ownership does: a
    // resolver's text/addr storage is keyed by NODE (namehash of the FULL
    // dotted name), which differs between "1.abc" and "1.def" even when both
    // share the same resolver CONTRACT (resolver assignment, like ownership,
    // is per-label registry state — also symmetric). E2E-008 (records.spec.ts)
    // proves the resolver's own on-chain storage stays correctly isolated per
    // node; it is only the indexer's `resolver.texts` field that incorrectly
    // conflates two different nodes' keys, not the resolver contract itself.
  })
})

/**
 * One expiry date for subnames, everywhere (WEB-2122, #1716).
 *
 * Before: a subname showed its own expiry, "Does not expire", or "(Expires
 * with parent)", and the Ownership tab added a separate "Stops resolving"
 * row. After: every surface shows the one date the subname stops resolving,
 * the earlier of its own expiry and the first name above it to expire,
 * checking every name above. When a name above sets that date, the row names
 * it: "{date} · Expires with {name}".
 *
 * What these reach that the unit tests don't: real registries whose expiries
 * are set and renewed on-chain (including a subname renewed past its parent,
 * and a 4LD whose 3LD expires first), the ancestor reads against a real
 * index, and the five surfaces that render the rule: Ownership tab, name
 * page, address names list, home "Your names" card and registry labels
 * table.
 *
 * Not covered here: the new "Set expiration" option on Create subname. ENSv2
 * subname creation is still redirected by a hard-coded gate, so the form is
 * unreachable without editing the app; its unit tests cover it.
 */
test.describe('Portal subname expiry dates (WEB-2122)', () => {
  test.describe.configure({ timeout: 420_000 })

  const EXPIRY_ABI = parseAbi([
    'function getExpiry(uint256 id) view returns (uint64)',
    'function renew(uint256 id, uint64 expiry)',
  ])
  const DAY = 86_400n
  const labelId = (label: string) => BigInt(keccak256(toHex(label)))

  const chainExpiry = (registryAddress: Address, label: string) =>
    publicClient.readContract({
      address: registryAddress,
      abi: EXPIRY_ABI,
      functionName: 'getExpiry',
      args: [labelId(label)],
    })

  /** Move `label`'s own expiry to `expiry`, signed by its registry's admin. */
  async function renewTo(
    registryAddress: Address,
    label: string,
    expiry: bigint,
    signer: Account,
  ) {
    const hash = await createWalletClient({
      account: signer,
      chain: publicClient.chain,
      transport: http(process.env.ANVIL_RPC_URL ?? 'http://127.0.0.1:8545'),
    }).writeContract({
      address: registryAddress,
      abi: EXPIRY_ABI,
      functionName: 'renew',
      args: [labelId(label), expiry],
    })
    await publicClient.waitForTransactionReceipt({ hash })
  }

  /** The Ownership tab and name page's day: local, as `Timestamp` prints it. */
  const localDay = (page: Page, seconds: bigint) =>
    page.evaluate(
      (ms) =>
        new Intl.DateTimeFormat('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        }).format(new Date(ms)),
      Number(seconds) * 1000,
    )

  /** The lists' day: the expiry's UTC day, long month. */
  const listDay = (seconds: bigint) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(Number(seconds) * 1000))

  /**
   * The home card's "Expires in …" for `seconds`: whole years, then days
   * (the days left out only on an exact number of years), counted from the
   * UTC day `today` to the expiry's UTC day.
   */
  const expiresIn = (seconds: bigint, today: string) => {
    const [y, m, d] = today.split('-').map(Number)
    const e = new Date(Number(seconds) * 1000)
    const end = Date.UTC(e.getUTCFullYear(), e.getUTCMonth(), e.getUTCDate())
    const from = (years: number) => Date.UTC(y + years, m - 1, d)
    let years = e.getUTCFullYear() - y
    if (from(years) > end) years -= 1
    const days = Math.round((end - from(years)) / 86_400_000)
    const parts: string[] = []
    if (years > 0) parts.push(years === 1 ? '1 year' : `${years} years`)
    if (days > 0 || years === 0)
      parts.push(days === 1 ? '1 day' : `${days} days`)
    return parts.join(' ')
  }

  /** The "Expires" row of the Ownership tab or name page. */
  const expiresRow = (page: Page) =>
    page
      .locator('main')
      .getByText('Expires', { exact: true })
      .locator('xpath=../..')

  /**
   * `row` says a name above sets its date, and links that name. The badge's
   * accessible name is generic ("Name"), so the link is found by its href.
   */
  async function expectCredits(row: Locator, via: string, what?: string) {
    await expect(row, what).toContainText('· Expires with')
    await expect(
      row.locator(`a[href="/${via}"]`).first(),
      `${what ?? 'the row'} links ${via}`,
    ).toBeVisible()
  }

  /**
   * The expiry bigname serves for `name`: the route mock's in CI, the index's
   * locally. Read from the page so the route mock answers it; the URL is the
   * one the indexer helpers use.
   */
  const servedExpiry = (page: Page, name: string) =>
    page.evaluate(
      async ({ base, n }) => {
        const res = await fetch(`${base}/v1/names/${n}?namespace=ens`)
        const body = await res.json()
        return String((body.data ?? body).expires_at)
      },
      {
        base: process.env.E2E_BIGNAME_URL ?? 'http://127.0.0.1:5660',
        n: name,
      },
    )

  test('a subname renewed past its parent shows the parent’s date on the Ownership tab, and names it', {
    tag: ['@smoke'],
  }, async ({ portalPage: page, makeName, makeSubname, wallets }) => {
    const parent = await makeName({ label: 'exp-later', owner: 'user' })
    const { levels } = await makeSubname({
      parent,
      levels: [{ label: 'later' }],
    })
    const [{ name, registryAddress }] = levels
    const parentExpiry = await chainExpiry(
      ETH_REGISTRY,
      parent.replace(/\.eth$/, ''),
    )
    await renewTo(
      registryAddress,
      'later',
      parentExpiry + 30n * DAY,
      wallets.account('owner'),
    )
    const ownExpiry = await chainExpiry(registryAddress, 'later')
    expect(ownExpiry, 'the subname now outlives its parent').toBeGreaterThan(
      parentExpiry,
    )

    // The route mock never learns names made on the fork: tell it about the
    // subname, a month past whatever it serves for the parent. A real
    // bigname must have indexed the parent before it is read.
    await waitForIndexedName(parent)
    const served = BigInt(await servedExpiry(page, parent))
    if (isRealBigname) expect(served).toBe(parentExpiry)
    portalBignameMock.addName({
      name,
      owner: wallets.address('owner'),
      expiryDate: Number(served + 30n * DAY),
    })
    await waitForIndexedName(name)

    await page.goto(`${PORTAL_APP_URL}/${name}/ownership`)
    const row = expiresRow(page)
    await expect(row).toContainText(await localDay(page, served), {
      timeout: 30_000,
    })
    await expectCredits(row, parent)
    await expect(
      row,
      'the subname’s own, later date is not what it shows',
    ).not.toContainText(await localDay(page, served + 30n * DAY))
    await expect(page.locator('main')).not.toContainText('Stops resolving')
  })

  test('every surface shows the date each subname stops resolving and names what sets it', async ({
    portalPage: page,
    wallet,
    makeName,
    makeSubname,
    wallets,
  }) => {
    test.skip(
      !isRealBigname,
      'the route mock cannot serve a subname with no expiry of its own',
    )
    // P (three years) → own (two years before P), bare (none), later
    // (renewed past P), mid (two years before P) → leaf (none). Every
    // subname is held by a fresh address, so its names list and home card
    // hold exactly these.
    const holderKey = generatePrivateKey()
    const holder = privateKeyToAccount(holderKey).address
    const signer = wallets.account('owner')
    const P = await makeName({
      label: 'exp-every',
      owner: 'user',
      duration: 3 * 365 * 86_400,
    })
    const pExpiry = await chainExpiry(ETH_REGISTRY, P.replace(/\.eth$/, ''))
    const early = pExpiry - 2n * 365n * DAY
    const { levels } = await makeSubname({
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
        signer,
      )
    await renewTo(registry, 'later', pExpiry + 30n * DAY, signer)
    expect(await chainExpiry(registry, 'later')).toBe(pExpiry + 30n * DAY)

    const names = {
      own: `own.${P}`,
      bare: `bare.${P}`,
      later: `later.${P}`,
      leaf: `leaf.mid.${P}`,
    }
    // What each should show, and the name it should credit (none for own).
    const expected = [
      { name: names.own, date: early, via: undefined },
      { name: names.bare, date: pExpiry, via: P },
      { name: names.later, date: pExpiry, via: P },
      { name: names.leaf, date: early, via: `mid.${P}` },
    ]
    for (const n of Object.values(names)) await waitForIndexedName(n)

    await test.step('Ownership tab', async () => {
      for (const { name, date, via } of expected) {
        await page.goto(`${PORTAL_APP_URL}/${name}/ownership`)
        const row = expiresRow(page)
        await expect(row, name).toContainText(await localDay(page, date), {
          timeout: 30_000,
        })
        if (via) await expectCredits(row, via, name)
        else
          await expect(row, `${name} sets its own date`).not.toContainText(
            'Expires with',
          )
        await expect(page.locator('main')).not.toContainText('Stops resolving')
      }
    })

    await test.step('name page', async () => {
      await page.goto(`${PORTAL_APP_URL}/${names.leaf}`)
      const row = expiresRow(page)
      await expect(row).toContainText(await localDay(page, early), {
        timeout: 30_000,
      })
      await expectCredits(row, `mid.${P}`)
    })

    await test.step('address names list', async () => {
      await page.goto(`${PORTAL_APP_URL}/addr/${holder}/names`)
      const main = page.locator('main')
      await expect(main.getByText('Names (4)')).toBeVisible({
        timeout: 30_000,
      })
      for (const { name, date, via } of expected) {
        const row = main
          .locator('tr')
          .filter({ has: page.getByRole('link', { name, exact: true }) })
        await expect(row, name).toContainText(listDay(date))
        if (via) await expectCredits(row, via, name)
        else await expect(row).not.toContainText('Expires with')
      }
    })

    await test.step('registry labels table', async () => {
      await page.goto(`${PORTAL_APP_URL}/registry/${registry}/labels`)
      const main = page.locator('main')
      for (const [label, date, via] of [
        ['own', early, undefined],
        ['mid', early, undefined],
        ['bare', pExpiry, P],
        ['later', pExpiry, P],
      ] as const) {
        const row = main
          .locator('tr')
          .filter({ has: page.getByRole('cell', { name: label, exact: true }) })
        await expect(row, label).toContainText(listDay(date), {
          timeout: 30_000,
        })
        if (via) await expectCredits(row, via, label)
        else await expect(row).not.toContainText('Expires with')
      }
      await expect(main).not.toContainText('Never')
    })

    await test.step('home Your names card', async () => {
      await wallet.changeAccounts([holderKey])
      await connectWithHeadlessWallet(page, wallet)
      await page.goto(`${PORTAL_APP_URL}/`)
      // The card's list: the only one holding the holder's names.
      const card = page
        .locator('main ul')
        .filter({ has: page.locator(`a[href="/${names.own}"]`) })
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(
        card.locator('li'),
        'exactly the holder’s four names',
      ).toHaveCount(4)

      // The card counts down from the UTC "today" of the page's own
      // `Temporal`, which Playwright's clock does not move, so read it there.
      const today = String(
        await page.evaluate("Temporal.Now.plainDateISO('UTC').toString()"),
      )
      for (const { name, date, via } of expected) {
        const item = card
          .locator('li')
          .filter({ has: page.locator(`a[href="/${name}"]`) })
        await expect(item, name).toContainText(
          `Expires in ${expiresIn(date, today)}`,
        )
        if (via) {
          await expect(item, `${name} credits ${via}`).toContainText('with')
          await expect(
            item.locator(`a[href="/${via}"]`).first(),
            `${name} links ${via}`,
          ).toBeVisible()
        } else {
          await expect(item, `${name} credits no name`).not.toContainText(
            'with',
          )
        }
      }
    })
  })

  test('an ENSv1 subname with no expiry of its own lists its 2LD’s date and names it', async ({
    portalPage: page,
    accounts,
  }) => {
    test.skip(
      !isRealBigname,
      'the route mock cannot serve a name with no expiry of its own',
    )
    const holder = privateKeyToAccount(generatePrivateKey()).address
    const parentAccount = privateKeyToAccount(accounts.getPrivateKey('user'))
    const parent = await createMakeV1Name({ userAccount: parentAccount })({
      label: 'exp-v1',
      type: 'unwrapped',
    })
    const name = await makeV1RegistrySubname({
      parentName: parent.replace(/\.eth$/, ''),
      childLabel: 'sub',
      ownerAddress: holder,
      parentOwnerAccount: parentAccount,
    })
    const parentExpiry = await publicClient.readContract({
      address: V1_BASE_REGISTRAR,
      abi: parseAbi([
        'function nameExpires(uint256 id) view returns (uint256)',
      ]),
      functionName: 'nameExpires',
      args: [labelId(parent.replace(/\.eth$/, ''))],
    })
    await waitForIndexedName(name)

    await page.goto(`${PORTAL_APP_URL}/addr/${holder}/names`)
    const row = page
      .locator('main tr')
      .filter({ has: page.getByRole('link', { name, exact: true }) })
    await expect(row).toContainText(listDay(parentExpiry), { timeout: 30_000 })
    await expectCredits(row, parent, name)
    await expect(row).not.toContainText('(Expires with parent)')
  })
})

/**
 * Change expiration warns past the first name above to expire (WEB-2323, #1872).
 *
 * Before: the dialog let an owner move a subname's expiry past its parent's
 * with no word that the subname still stops resolving when the parent
 * expires. The Subnames tab didn't pass the parent's expiry to the dialog at
 * all. At 375px a long "Expires with {name}" badge widened the page (452px),
 * and the dialog with it. The duration picker's + and − had no names.
 *
 * After: once the picked date falls on a later UTC day than the first name
 * above to expire, the dialog warns, from both entry points. The badge
 * truncates, so the page and dialog fit a 375px screen. The buttons are
 * "Add a year" and "Remove a year".
 *
 * What these reach that the unit tests don't: the first name above read from
 * a real index, both real entry points (the Subnames tab has no route test),
 * a real save past the parent checked against the registry, and real layout
 * widths.
 */
test.describe('Portal change expiration past the parent (WEB-2323)', () => {
  test.describe.configure({ timeout: 300_000 })

  const DAY = 86_400n
  const CHANGE_EXPIRATION_TX = 'tx-change-subname-expiration'
  const EXPIRY_ABI = parseAbi([
    'function getExpiry(uint256 id) view returns (uint64)',
  ])
  const chainExpiry = (registryAddress: Address, label: string) =>
    publicClient.readContract({
      address: registryAddress,
      abi: EXPIRY_ABI,
      functionName: 'getExpiry',
      args: [BigInt(keccak256(toHex(label)))],
    })

  /** The dialog's day: the expiry's UTC day, long month. */
  const utcDay = (seconds: bigint) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(Number(seconds) * 1000))

  /** `seconds` moved on by whole calendar years from its UTC day, as the dialog counts. */
  const plusYears = (seconds: bigint, years: number) => {
    const d = new Date(Number(seconds) * 1000)
    const [y, m, day] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()]
    // Like Temporal's add, February 29 becomes February 28 in a year without one.
    const lastDay = new Date(Date.UTC(y + years, m + 1, 0)).getUTCDate()
    const days =
      (Date.UTC(y + years, m, Math.min(day, lastDay)) - Date.UTC(y, m, day)) /
      86_400_000
    return seconds + BigInt(days) * DAY
  }

  /**
   * The expiry bigname serves for `name`: the route mock's in CI, the index's
   * locally. Read from the page so the route mock answers it.
   */
  const servedExpiry = async (page: Page, name: string) =>
    BigInt(
      await page.evaluate(
        async ({ base, n }) => {
          const res = await fetch(`${base}/v1/names/${n}?namespace=ens`)
          const body = await res.json()
          return String((body.data ?? body).expires_at)
        },
        {
          base: process.env.E2E_BIGNAME_URL ?? 'http://127.0.0.1:5660',
          n: name,
        },
      ),
    )

  /**
   * A three-year 2LD P with `own.<P>` 400 days before P's date, held by the
   * connected account: one more year stays inside P's day, two pass it.
   * P's date is the one bigname serves, which the dialog reads. The route
   * mock counts it from the wall clock and the chain from its own, which
   * other specs move, so `own` sits before the earlier of the two.
   */
  async function seed(
    page: Page,
    makeName: (c: {
      readonly label: string
      readonly owner: 'user'
      readonly duration: number
    }) => Promise<string>,
    makeSubname: MakeSubname,
    signer: Account,
    label: string,
    extra: readonly { readonly label: string; readonly expires: bigint }[] = [],
  ) {
    const P = await makeName({
      label,
      owner: 'user',
      duration: 3 * 365 * 86_400,
    })
    const chainP = await chainExpiry(ETH_REGISTRY, P.replace(/\.eth$/, ''))
    if (isRealBigname) await waitForIndexedName(P)
    const pExpiry = await servedExpiry(page, P)
    if (isRealBigname) expect(pExpiry).toBe(chainP)
    const ownExpiry = (pExpiry < chainP ? pExpiry : chainP) - 400n * DAY
    const { levels } = await makeSubname({
      parent: P,
      levels: [{ label: 'own', expires: ownExpiry }],
    })
    const registry = levels[0].registryAddress
    for (const sub of extra)
      await registerSubname(
        { registryAddress: registry, label: sub.label, expires: sub.expires },
        signer,
      )
    expect(plusYears(ownExpiry, 1)).toBeLessThan(pExpiry)
    expect(plusYears(ownExpiry, 2)).toBeGreaterThan(pExpiry)
    return { P, pExpiry, own: `own.${P}`, ownExpiry, registry }
  }

  const warningFor = (own: string, P: string, pExpiry: bigint) =>
    `${own} stops resolving when ${P} expires on ${utcDay(pExpiry)}, even with a later expiration. To keep it longer, extend ${P} too.`

  test('the Ownership tab dialog warns once the new date passes the parent’s, and still saves it', {
    tag: ['@smoke'],
  }, async ({ portalPage: page, wallet, makeName, makeSubname, wallets }) => {
    const { P, pExpiry, own, ownExpiry, registry } = await seed(
      page,
      makeName,
      makeSubname,
      wallets.account('owner'),
      'exp-warn',
    )
    if (isRealBigname) await waitForIndexedName(own)
    else
      portalBignameMock.addName({
        name: own,
        owner: wallets.address('owner'),
        expiryDate: Number(ownExpiry),
      })
    await connectWithHeadlessWallet(page, wallet)
    await page.goto(`${PORTAL_APP_URL}/${own}/ownership`)
    await page
      .locator('main')
      .getByRole('button', { name: 'Edit', exact: true })
      .click({ timeout: 30_000 })
    const dialog = page.getByRole('dialog', { name: 'Change expiration' })
    const alert = dialog.getByRole('alert')

    // One more year stays inside P's day: the dialog is up, with no warning.
    await expect(dialog).toContainText(`own expiration is ${utcDay(ownExpiry)}`)
    await expect(dialog).toContainText('1.00 year')
    await expect(alert).toHaveCount(0)

    await dialog.getByRole('button', { name: 'Add a year' }).click()
    await expect(dialog).toContainText('2.00 years')
    await expect(alert).toHaveText(warningFor(own, P, pExpiry))
    await dialog.getByRole('button', { name: 'Remove a year' }).click()
    await expect(dialog).toContainText('1.00 year')
    await expect(alert, 'back inside P’s day, the warning goes').toHaveCount(0)

    // The warning is advice, not a block: saving past P still writes.
    await dialog.getByRole('button', { name: 'Add a year' }).click()
    await expect(alert).toBeVisible()
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await driveTransactionsToSuccess(page, wallet, [CHANGE_EXPIRATION_TX])
    const saved = await chainExpiry(registry, 'own')
    expect(saved).toBe(plusYears(ownExpiry, 2))
    expect(saved, 'past the date P was shown with').toBeGreaterThan(pExpiry)
  })

  test('on a 375px screen the Subnames tab fits a long parent, and its dialog fits and warns', async ({
    portalPage: page,
    wallet,
    makeName,
    makeSubname,
    wallets,
  }) => {
    test.skip(
      !isRealBigname,
      'the route mock cannot serve a subname with no expiry of its own',
    )
    // `bare` has no expiry of its own, so its row reads "· Expires with
    // {P}", the badge that widened the page.
    const { P, pExpiry, own } = await seed(
      page,
      makeName,
      makeSubname,
      wallets.account('owner'),
      'exp-narrow-a-long-parent-label-that-overflows',
      [{ label: 'bare', expires: maxUint64 }],
    )
    await waitForIndexedName(own)
    await waitForIndexedName(`bare.${P}`)
    await connectWithHeadlessWallet(page, wallet)
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(`${PORTAL_APP_URL}/${P}/subnames`)

    const main = page.locator('main')
    await expect(
      main.getByText('· Expires with').filter({ visible: true }),
      'the long badge is on screen',
    ).toBeVisible({ timeout: 30_000 })
    const pageWidth = () =>
      page.evaluate(() => document.documentElement.scrollWidth)
    expect(await pageWidth(), 'the page is no wider than the screen').toBe(375)

    await main
      .getByRole('button', { name: `Change the expiration of ${own}` })
      .filter({ visible: true })
      .click()
    const dialog = page.getByRole('dialog', { name: 'Change expiration' })
    await expect(dialog).toContainText('1.00 year')
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Add a year' }).click()
    await expect(dialog.getByRole('alert')).toHaveText(
      warningFor(own, P, pExpiry),
    )
    const box = await dialog.boundingBox()
    expect(box, 'the dialog is laid out').not.toBeNull()
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0)
    expect((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThanOrEqual(375)
    expect(await pageWidth(), 'the open dialog does not widen it').toBe(375)
  })
})

/**
 * Change a subname's expiration from the Subnames tab (WEB-2130, #1823).
 *
 * Before: the Subnames tab listed subnames with no expiry and no way to move
 * one. After: an "Expiration" column shows when each ENSv2 subname stops
 * resolving (as WEB-2122 does elsewhere), and a button beside Delete opens
 * "Change expiration", which signs the registry's `renew(id, expiry)`. The
 * button shows only where `renew` can succeed: the subname has an unlapsed
 * expiry of its own, and the account holds `ROLE_RENEW` at the registry root,
 * the only place `renew` checks it. A subname with no expiry of its own gets a
 * greyed-out hint naming what to extend instead.
 *
 * What these reach that the unit tests don't: roles granted on-chain at the
 * registry root and on one subname, the real `renew` with the registry's own
 * expiry as the oracle, and a subname deleted and registered again, whose
 * roles live under a newer resource version.
 *
 * The table's rows come from bigname, which the route mock serves empty, so
 * every test here skips in CI and runs against a local bigname.
 */
test.describe('Portal subname expiry on the Subnames tab (WEB-2130)', () => {
  test.describe.configure({ timeout: 420_000 })
  test.skip(!isRealBigname, 'the Subnames table lists rows only from bigname')

  const ABI = parseAbi([
    'function getExpiry(uint256 id) view returns (uint64)',
    'function renew(uint256 id, uint64 expiry)',
    'function unregister(uint256 anyId)',
  ])
  const DAY = 86_400n
  const labelId = (label: string) => BigInt(keccak256(toHex(label)))

  const chainExpiry = (registryAddress: Address, label: string) =>
    publicClient.readContract({
      address: registryAddress,
      abi: ABI,
      functionName: 'getExpiry',
      args: [labelId(label)],
    })

  async function registryWrite(
    registryAddress: Address,
    functionName: 'renew' | 'unregister',
    args: readonly [bigint] | readonly [bigint, bigint],
    signer: Account,
  ) {
    const hash = await createWalletClient({
      account: signer,
      chain: publicClient.chain,
      transport: http(process.env.ANVIL_RPC_URL ?? 'http://127.0.0.1:8545'),
    }).writeContract({
      address: registryAddress,
      abi: ABI,
      functionName,
      args: args as never,
    })
    await publicClient.waitForTransactionReceipt({ hash })
  }

  /** The table's day: the expiry's UTC day, long month. */
  const listDay = (seconds: bigint) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(Number(seconds) * 1000))

  /** The desktop row for `name`, found by its own link. */
  const row = (page: Page, name: string) =>
    page
      .locator('table tr')
      .filter({ has: page.locator(`a[href="/${name}"]`) })
      .filter({ hasText: name })

  const changeButton = (page: Page, name: string) =>
    page.getByRole('button', {
      name: `Change the expiration of ${name}`,
      exact: true,
    })

  /** Every change button or blocked hint on the page. */
  const anyExpiryControl = (page: Page) =>
    page.getByRole('button', { name: /expiration of /i })

  /**
   * A three-year 2LD owned by 'owner' with a subregistry, where 'owner'
   * holds every role at the root, and:
   * - `dated`, expiring two years before the parent;
   * - `other`, the same;
   * - `bare`, with no expiry of its own.
   */
  async function seed(
    {
      makeName,
      makeSubname,
      wallets,
    }: Pick<PortalFixtures, 'makeName' | 'makeSubname' | 'wallets'>,
    label: string,
  ) {
    const signer = wallets.account('owner')
    const parent = await makeName({
      label,
      owner: 'user',
      duration: 3 * 365 * 86_400,
    })
    const parentExpiry = await chainExpiry(
      ETH_REGISTRY,
      parent.replace(/\.eth$/, ''),
    )
    const early = parentExpiry - 2n * 365n * DAY
    const { levels } = await makeSubname({
      parent,
      levels: [{ label: 'dated', expires: early }],
    })
    const registry = levels[0].registryAddress
    await registerSubname(
      { registryAddress: registry, label: 'other', expires: early },
      signer,
    )
    await registerSubname(
      { registryAddress: registry, label: 'bare', expires: maxUint64 },
      signer,
    )
    const names = {
      dated: `dated.${parent}`,
      other: `other.${parent}`,
      bare: `bare.${parent}`,
    }
    for (const n of Object.values(names)) await waitForIndexedName(n)
    return { parent, parentExpiry, early, registry, names, signer }
  }

  async function openSubnames(page: Page, parent: string, firstRow: string) {
    await page.goto(`${PORTAL_APP_URL}/${parent}/subnames`)
    await expect(row(page, firstRow)).toBeVisible({ timeout: 30_000 })
  }

  test('shows each subname’s expiration, and offers the change only to a renewer of a dated subname', async ({
    browser,
    portalPage: page,
    wallet,
    makeName,
    makeSubname,
    wallets,
  }) => {
    const { parent, parentExpiry, early, registry, names } = await seed(
      { makeName, makeSubname, wallets },
      'chg-rows',
    )
    expect(
      await accountHasRoles(
        { label: '', registryAddress: registry },
        wallets.address('owner'),
        ['ROLE_RENEW'],
      ),
      'the owner holds ROLE_RENEW at the registry root',
    ).toBe(true)

    await connectWithHeadlessWallet(page, wallet)
    await openSubnames(page, parent, names.dated)

    await expect(row(page, names.dated)).toContainText(listDay(early))
    await expect(row(page, names.dated)).not.toContainText('Expires with')
    await expect(row(page, names.bare)).toContainText(listDay(parentExpiry))
    await expect(row(page, names.bare)).toContainText('· Expires with')
    await expect(
      row(page, names.bare).locator(`a[href="/${parent}"]`).first(),
    ).toBeVisible()

    await expect(changeButton(page, names.dated)).toBeVisible()
    await expect(changeButton(page, names.other)).toBeVisible()
    await expect(changeButton(page, names.bare)).toHaveCount(0)
    await expect(
      page.getByRole('button', {
        name: `Can’t change the expiration of ${names.bare}: This subname has no expiration date of its own. It stays active as long as ${parent} does. To keep it longer, extend ${parent}.`,
        exact: true,
      }),
    ).toBeVisible()

    await wallets.switchTo('stranger')
    await openSubnames(page, parent, names.dated)
    // The controls stay hidden while the role reads are pending.
    await page.waitForLoadState('networkidle')
    await expect(
      anyExpiryControl(page),
      'a stranger is offered no change and no hint',
    ).toHaveCount(0)

    // A fresh context has no wallet and no saved connection.
    const visitorContext = await browser.newContext()
    const visitor = await visitorContext.newPage()
    await openSubnames(visitor, parent, names.dated)
    await expect(
      anyExpiryControl(visitor),
      'a disconnected visitor is offered no change and no hint',
    ).toHaveCount(0)
    await visitorContext.close()
  })

  test('moves a subname’s expiry on-chain from the Subnames tab', async ({
    portalPage: page,
    wallet,
    makeName,
    makeSubname,
    wallets,
  }) => {
    const { parent, parentExpiry, early, registry, names } = await seed(
      { makeName, makeSubname, wallets },
      'chg-renew',
    )
    await connectWithHeadlessWallet(page, wallet)
    await openSubnames(page, parent, names.dated)

    await expect(changeButton(page, names.dated)).toBeVisible()
    await changeButton(page, names.dated).click()
    const dialog = page.getByRole('dialog')
    await expect(
      dialog.getByRole('heading', { name: 'Change expiration' }),
    ).toBeVisible()
    // One year by default, counted in calendar days from the expiry's UTC day.
    await dialog.getByRole('button', { name: 'Save' }).click()
    await driveTransactionsToSuccess(page, wallet, [
      'tx-change-subname-expiration',
    ])

    const from = new Date(Number(early) * 1000)
    const [y, m, day] = [
      from.getUTCFullYear(),
      from.getUTCMonth(),
      from.getUTCDate(),
    ]
    // Like Temporal's add, February 29 becomes February 28 in a year without one.
    const lastDay = new Date(Date.UTC(y + 1, m + 1, 0)).getUTCDate()
    const days = Math.round(
      (Date.UTC(y + 1, m, Math.min(day, lastDay)) - Date.UTC(y, m, day)) /
        86_400_000,
    )
    const renewed = await chainExpiry(registry, 'dated')
    expect(renewed, 'renew moved the expiry one year later').toBe(
      early + BigInt(days * 86_400),
    )
    expect(renewed < parentExpiry, 'still before its parent').toBe(true)
    expect(
      await chainExpiry(registry, 'other'),
      'the other subname is untouched',
    ).toBe(early)

    await waitForIndexedBlock()
    await page.reload()
    await expect(row(page, names.dated)).toContainText(listDay(renewed), {
      timeout: 30_000,
    })
    await expect(row(page, names.other)).toContainText(listDay(early))
  })

  test('offers no change to an account granted ROLE_RENEW on one subname, since renew checks the root only', async ({
    portalPage: page,
    wallet,
    makeName,
    makeSubname,
    wallets,
  }) => {
    const { parent, registry, names, signer } = await seed(
      { makeName, makeSubname, wallets },
      'chg-row',
    )
    await grantNameRoles(
      { label: 'dated', registryAddress: registry },
      wallets.address('manager'),
      ['ROLE_RENEW'],
      signer,
    )

    await connectWithHeadlessWallet(page, wallet)
    await wallets.switchTo('manager')
    await openSubnames(page, parent, names.dated)
    // The controls stay hidden while the role reads are pending.
    await page.waitForLoadState('networkidle')
    await expect(
      changeButton(page, names.dated),
      'a grant on the subname alone does not pass Sepolia’s root-only renew check',
    ).toHaveCount(0)
    await expect(
      changeButton(page, names.other),
      'no ROLE_RENEW on other',
    ).toHaveCount(0)
  })

  test('offers no change to a ROLE_RENEW holder on a subname that was deleted and registered again', async ({
    portalPage: page,
    wallet,
    makeName,
    makeSubname,
    wallets,
  }) => {
    const { parent, early, registry, names, signer } = await seed(
      { makeName, makeSubname, wallets },
      'chg-rereg',
    )
    await registryWrite(registry, 'unregister', [labelId('dated')], signer)
    await registerSubname(
      { registryAddress: registry, label: 'dated', expires: early },
      signer,
    )
    await grantNameRoles(
      { label: 'dated', registryAddress: registry },
      wallets.address('manager'),
      ['ROLE_RENEW'],
      signer,
    )
    expect(
      await accountHasRoles(
        { label: 'dated', registryAddress: registry },
        wallets.address('manager'),
        ['ROLE_RENEW'],
      ),
      'the registry reports ROLE_RENEW on the re-registered subname',
    ).toBe(true)
    await waitForIndexedName(names.dated)

    await connectWithHeadlessWallet(page, wallet)
    await wallets.switchTo('manager')
    await openSubnames(page, parent, names.dated)
    await page.waitForLoadState('networkidle')
    await expect(
      changeButton(page, names.dated),
      'a grant on the subname alone does not pass Sepolia’s root-only renew check',
    ).toHaveCount(0)
  })
})

/**
 * A picked subname expiry lands on its UTC day (WEB-2315, #1860).
 *
 * Before: Create subname counted the picked span in the viewer's local
 * calendar days and added them to the current moment. The lists show the
 * expiry's UTC day, so wherever the local date differs from the UTC date the
 * stored day was one off from the day picked. After: the expiry is stored at
 * 12:00 UTC on the picked day.
 *
 * What these reach that the unit tests don't: the real form and picker in a
 * browser set to a zone whose date differs from UTC now, the `createSubname`
 * transaction, and the registry's own `getExpiry` as the oracle, compared
 * with the date the picker showed.
 *
 * The page's "today" comes from `Temporal`, which Playwright's clock does not
 * move, so the zone is chosen from the real UTC hour: UTC+14 from 11:00 UTC,
 * UTC−12 before it. Either way the local date is not the UTC date.
 */
test.describe('Portal create subname: a picked expiry keeps its day (WEB-2315)', () => {
  test.describe.configure({ timeout: 300_000 })

  const ZONE =
    new Date().getUTCHours() >= 11 ? 'Pacific/Kiritimati' : 'Etc/GMT+12'
  test.use({ timezoneId: ZONE })

  const getExpiry = (registryAddress: Address, label: string) =>
    publicClient.readContract({
      address: registryAddress,
      abi: parseAbi(['function getExpiry(uint256 id) view returns (uint64)']),
      functionName: 'getExpiry',
      args: [BigInt(keccak256(toHex(label)))],
    })

  /**
   * Fill Create subname for `label` with "Set expiration" ticked and the
   * picker on its default date, send it, and return the date it showed.
   */
  async function createWithPickedDate(
    page: Page,
    wallet: Parameters<typeof driveTransactionsToSuccess>[1],
    parent: string,
    label: string,
  ) {
    const [localDay, utcDay] = String(
      await page.evaluate(
        "[Temporal.Now.plainDateISO().toString(), Temporal.Now.plainDateISO('UTC').toString()].join(' ')",
      ),
    ).split(' ')
    expect(
      localDay,
      `the browser's date in ${ZONE} differs from the UTC date`,
    ).not.toBe(utcDay)

    await page.goto(`${PORTAL_APP_URL}/${parent}/create-subname`)
    await page.locator('#label').fill(label)
    await page.getByRole('checkbox', { name: 'Set expiration' }).click()
    await page.getByRole('button', { name: /Pick by date/ }).click()
    const picked = page
      .locator('main')
      .getByText(/^[A-Z][a-z]+ \d{1,2}, \d{4}$/)
    await expect(picked).toBeVisible()
    const pickedText = (await picked.innerText()).trim()

    await page.getByRole('button', { name: 'Create subname' }).click()
    await driveTransactionsToSuccess(page, wallet, ['tx-create-ens-subname'])
    return pickedText
  }

  /** 12:00 UTC on the day `text` ("December 3, 2027") names, in seconds. */
  const middayUtc = (text: string) => {
    const day = new Date(`${text} 00:00 UTC`)
    return BigInt(
      Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 12) /
        1000,
    )
  }

  test('stores a picked expiry at midday UTC on the day picked, where the local date is not the UTC date', {
    tag: ['@smoke'],
  }, async ({ portalPage: page, wallet, makeName, makeSubname }) => {
    await connectWithHeadlessWallet(page, wallet)
    const parent = await makeName({
      label: 'utc-day',
      owner: 'user',
      duration: 3 * 365 * 86_400,
    })
    const { levels } = await makeSubname({
      parent,
      levels: [{ label: 'seed' }],
    })
    const registry = levels[0].registryAddress

    const pickedText = await createWithPickedDate(
      page,
      wallet,
      parent,
      'picked',
    )

    expect(
      await getExpiry(registry, 'picked'),
      `the registry holds 12:00 UTC on ${pickedText}`,
    ).toBe(middayUtc(pickedText))
  })

  test('the lists show the day that was picked', async ({
    portalPage: page,
    wallet,
    makeName,
    makeSubname,
  }) => {
    test.skip(!isRealBigname, 'the route mock cannot learn the new subname')
    await connectWithHeadlessWallet(page, wallet)
    const parent = await makeName({
      label: 'utc-list',
      owner: 'user',
      duration: 3 * 365 * 86_400,
    })
    const { levels } = await makeSubname({
      parent,
      levels: [{ label: 'seed' }],
    })
    const registry = levels[0].registryAddress

    const pickedText = await createWithPickedDate(
      page,
      wallet,
      parent,
      'picked',
    )
    await waitForIndexedName(`picked.${parent}`)

    await page.goto(`${PORTAL_APP_URL}/registry/${registry}/labels`)
    const row = page
      .locator('main tr')
      .filter({ has: page.getByRole('cell', { name: 'picked', exact: true }) })
    await expect(
      row,
      'the registry labels table shows the picked day',
    ).toContainText(pickedText, { timeout: 30_000 })
  })
})

// WEB-2345: a deleted V1 name's Subnames tab lists the subnames still owned
// under it, and their own holder deletes them there without the parent.
test.describe('Portal V1 subnames under a deleted parent (WEB-2345)', () => {
  test.describe.configure({ timeout: 300_000 })

  const V1_REGISTRY_ABI = parseAbi([
    'function owner(bytes32 node) view returns (address)',
    'function recordExists(bytes32 node) view returns (bool)',
    'function old() view returns (address)',
    'function setSubnodeOwner(bytes32 node, bytes32 label, address owner) returns (bytes32)',
  ])

  const ownerOf = (registry: Address, name: string) =>
    publicClient.readContract({
      address: registry,
      abi: V1_REGISTRY_ABI,
      functionName: 'owner',
      args: [namehash(name)],
    })

  async function setSubnodeOwner(
    account: Account,
    registry: Address,
    parent: string,
    label: string,
    owner: Address,
  ) {
    const hash = await walletClient.writeContract({
      account,
      address: registry,
      abi: V1_REGISTRY_ABI,
      functionName: 'setSubnodeOwner',
      args: [namehash(parent), keccak256(toHex(label)), owner],
    })
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    expect(receipt.status, `setSubnodeOwner(${label}.${parent})`).toBe(
      'success',
    )
  }

  /** A V1 2LD held by `account`, with `secondary` under it, both in the V1 registry. */
  async function makeParent(account: PrivateKeyAccount) {
    const twoLd = await createMakeV1Name({ userAccount: account })({
      label: 'orphan',
      type: 'unwrapped',
    })
    const parent = await makeV1RegistrySubname({
      parentName: twoLd.replace(/\.eth$/, ''),
      childLabel: 'secondary',
      ownerAddress: account.address,
      parentOwnerAccount: account,
      seedLabel: false,
    })
    return { twoLd, parent }
  }

  /**
   * `parent`'s subnames as bigname serves them: `child` while it still has an
   * owner on-chain. The route mock lists no subnames, and a real index would
   * not see a write to the 2017 registry's storage.
   */
  const serveSubnames = (
    page: Page,
    parent: string,
    child: string,
    authority: 'ens_v0' | 'ens_v1',
  ) =>
    page.route(
      (url) => url.pathname === `/v1/names/${parent}/subnames`,
      async (route) => {
        const owner = await ownerOf(V1_ENS_REGISTRY, child)
        const data = isAddressEqual(owner, zeroAddress)
          ? []
          : [
              {
                name: child,
                display_name: child,
                namespace: 'ens',
                namehash: namehash(child),
                labelhash: keccak256(toHex(child.split('.')[0] ?? '')),
                owner: owner.toLowerCase(),
                manager: owner.toLowerCase(),
                status: 'active',
                authority,
                ens_v1: {
                  expires_at: null,
                  resolver: null,
                  wrapper_state: 'unwrapped',
                },
                subname_count: 0,
              },
            ]
        await route.fulfill({
          json: {
            data,
            page: {
              cursor: null,
              next_cursor: null,
              page_size: 100,
              total_count: data.length,
              has_more: false,
            },
            meta: { as_of: {} },
          },
          headers: { 'access-control-allow-origin': '*' },
        })
      },
    )

  async function deleteOnDeletedParent(
    page: Page,
    wallet: Parameters<typeof driveTransactionsToSuccess>[1],
    parent: string,
    child: string,
  ) {
    await page.goto(`${PORTAL_APP_URL}/${parent}/subnames`)
    await expect(page.getByText(/still have owners/)).toBeVisible({
      timeout: 30_000,
    })
    await subnamesTable(page)
      .getByRole('button', { name: `Delete ${child}` })
      .click({ timeout: 30_000 })
    await subnamesTable(page)
      .getByRole('button', { name: 'Confirm' })
      .click({ timeout: 15_000 })
    await driveTransactionsToSuccess(page, wallet, [deleteSubnameTx(child)])
  }

  test('its holder deletes a subname left in the V1 registry', async ({
    portalPage: page,
    wallet,
    accounts,
  }) => {
    const user = privateKeyToAccount(accounts.getPrivateKey('user'))
    const { twoLd, parent } = await makeParent(user)
    const child = await makeV1RegistrySubname({
      parentName: parent.replace(/\.eth$/, ''),
      childLabel: 'rainbow',
      ownerAddress: user.address,
      parentOwnerAccount: user,
      seedLabel: false,
    })
    await setSubnodeOwner(
      user,
      V1_ENS_REGISTRY,
      twoLd,
      'secondary',
      zeroAddress,
    )
    expect(await ownerOf(V1_ENS_REGISTRY, parent)).toBe(zeroAddress)

    await serveSubnames(page, parent, child, 'ens_v1')
    await connectWithHeadlessWallet(page, wallet)
    await deleteOnDeletedParent(page, wallet, parent, child)

    expect(
      await ownerOf(V1_ENS_REGISTRY, child),
      'the delete should zero the subname in the V1 registry',
    ).toBe(zeroAddress)
  })

  test('its holder deletes a subname only in the 2017 registry, through that registry', async ({
    portalPage: page,
    wallet,
    accounts,
  }) => {
    const user = privateKeyToAccount(accounts.getPrivateKey('user'))
    const { twoLd, parent } = await makeParent(user)
    const oldRegistry = await publicClient.readContract({
      address: V1_ENS_REGISTRY,
      abi: V1_REGISTRY_ABI,
      functionName: 'old',
    })
    // The 2017 registry's `records` mapping sits at slot 0, owner first.
    await testClient.setStorageAt({
      address: oldRegistry,
      index: keccak256(
        encodeAbiParameters(
          [{ type: 'bytes32' }, { type: 'uint256' }],
          [namehash(parent), 0n],
        ),
      ),
      value: pad(user.address),
    })
    expect(await ownerOf(oldRegistry, parent)).toBe(user.address)
    await setSubnodeOwner(user, oldRegistry, parent, 'rainbow', user.address)
    await setSubnodeOwner(
      user,
      V1_ENS_REGISTRY,
      twoLd,
      'secondary',
      zeroAddress,
    )
    const child = `rainbow.${parent}`
    expect(
      await publicClient.readContract({
        address: V1_ENS_REGISTRY,
        abi: V1_REGISTRY_ABI,
        functionName: 'recordExists',
        args: [namehash(child)],
      }),
      'the V1 registry should only read the subname through the 2017 one',
    ).toBe(false)
    expect(await ownerOf(V1_ENS_REGISTRY, child)).toBe(user.address)

    await serveSubnames(page, parent, child, 'ens_v0')
    await connectWithHeadlessWallet(page, wallet)
    await deleteOnDeletedParent(page, wallet, parent, child)

    expect(
      await ownerOf(oldRegistry, child),
      'the delete should zero the subname in the 2017 registry',
    ).toBe(zeroAddress)
    expect(await ownerOf(V1_ENS_REGISTRY, child)).toBe(zeroAddress)
  })
})
