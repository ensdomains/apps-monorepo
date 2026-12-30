/**
 * WEB-2373: a wallet that can set a name's `avatar` or `header` text record may
 * upload that image, not only the owner.
 *
 * Bug: the worker authorised uploads by ownership alone (owner, the owner's
 * HCA, or the parent owner of an unregistered subname). Wallets the resolver
 * lets write the record (V2 `ROLE_SET_TEXT` holders, V1 operators and
 * delegates) got a 403, and the Manager looped on publishing (WEB-2355).
 *
 * Fix (ens-avatar-worker #38): when the owner check fails, the worker finds
 * the name's resolver, trusts it only if it is a verified PermissionedResolver
 * proxy or a known V1 PublicResolver set on the name itself, and dry-runs
 * `setText` for that exact key as the signer, then as the signer's certified
 * HCA. Anything it doesn't recognise keeps the old owner-only refusal.
 *
 * What this reaches that the worker's own tests don't: every chain read there
 * is mocked. Here the worker runs against the Sepolia fork, so
 * `findResolver`, the V1 forwarder, `verifyContract`, the HCA prediction and
 * certification, and the resolvers' real role/approval checks all execute.
 * Each case also asserts its precondition on chain (can this wallet really
 * `setText`?), so the worker is compared with the resolver, not with the
 * fixture's intent.
 *
 * Beyond the PR's own cases: a subname that inherits its parent's resolver,
 * an RPC failure during the check (the worker must refuse, not allow), and an
 * expired signature from a wallet that may set the record. The RPC failure is
 * injected by the container's fault proxy (infra/avatar-worker/
 * rpc-fault-proxy.mjs) for RPC_FAULT_SIGNER only.
 *
 * "Role coverage" walks the rest of both resolvers' permission models: root
 * vs key roles, the admin bit, revocation, a role's scope being the resolver
 * rather than the name, an HCA that isn't deployed yet, and V1 approvals that
 * are per name, follow the owner, and don't include registry or NameWrapper
 * operators.
 */

import { ensL1Contracts, supportedL1Chains } from '@ensdomains/ensjs/chain'
import {
  computeResolverResource,
  RESOLVER_ROLE_SET_TEXT,
  RESOLVER_ROLE_SET_TEXT_ADMIN,
} from '@ensdomains/ensjs/utils/v2'
import { setResolver } from '@ensdomains/ensjs/wallet/v2'
import { expect, test } from '@playwright/test'
import {
  type Address,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  type Hex,
  http,
  type LocalAccount,
  labelhash,
  namehash,
  parseAbi,
  toHex,
} from 'viem'
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts'
import { packetToBytes } from 'viem/ens'
import { withChainSnapshot } from '../../../fixtures/chain-snapshot.js'
import { createMakeSubname } from '../../../fixtures/makeSubname.js'
import {
  createMakeV1Name,
  V1_ENS_REGISTRY,
  V1_NAME_WRAPPER,
  V1_PUBLIC_RESOLVER,
} from '../../../fixtures/makeV1Name.js'
import {
  createMakeV2Name,
  deployResolverProxy,
} from '../../../fixtures/makeV2Name.js'
import {
  publicClient,
  testClient,
  walletClient,
} from '../../../helpers/anvil-client.js'
import {
  type ImageKind,
  imageUrl,
  makeJpeg,
  uploadImage,
} from '../../../helpers/avatarWorker.js'
import {
  ETH_REGISTRY,
  grantNameRoles,
} from '../../../helpers/role-assertions.js'

const sepolia = ensL1Contracts[supportedL1Chains.sepolia]

const MNEMONIC = 'test test test test test test test test test test test junk'
/** Anvil's default account `addressIndex`, as the key-based account fixtures take. */
const wallet = (addressIndex: number) => {
  const key = mnemonicToAccount(MNEMONIC, { addressIndex }).getHdKey()
    .privateKey
  if (!key) throw new Error(`no private key for account ${addressIndex}`)
  return privateKeyToAccount(toHex(key))
}

/** Anvil account 0: owner of every V2 name here, and the resolver admin. */
const V2_OWNER = wallet(0)
const V1_OWNER = wallet(5)
const SIGNER_A = wallet(6)
const SIGNER_B = wallet(7)
const STRANGER = wallet(8)
const HCA_SIGNER = wallet(9)
/**
 * Anvil account 4: the worker's RPC proxy fails this wallet's `setText` dry
 * runs with a non-revert error (`RPC_FAULT_FROM` in infra/docker-compose.yml).
 */
const RPC_FAULT_SIGNER = wallet(4)
/** Receives a transferred name in the "follow the owner" cases. */
const NEW_OWNER = wallet(2)

const RESOLVER_ABI = parseAbi([
  'function findResolver(bytes name) view returns (address resolver, bytes32 node, uint256 offset)',
  'function grantSetterRoles(bytes setter, address account) returns (bool)',
  'function setApprovalForAll(address operator, bool approved)',
  'function approve(bytes32 node, address delegate, bool approved)',
  'function grantRootRoles(uint256 roleBitmap, address account) returns (bool)',
  'function revokeRoles(uint256 resource, uint256 roleBitmap, address account) returns (bool)',
  'function setOwner(bytes32 node, address owner)',
])

/** Send one call from `account` and require it to succeed. */
async function write(
  account: LocalAccount,
  to: Address,
  functionName:
    | 'setApprovalForAll'
    | 'approve'
    | 'grantRootRoles'
    | 'revokeRoles'
    | 'setOwner',
  args: readonly unknown[],
) {
  await send(
    account,
    to,
    encodeFunctionData({
      abi: RESOLVER_ABI,
      functionName,
      args,
    } as Parameters<typeof encodeFunctionData>[0]),
  )
}
const V2_SET_TEXT = parseAbi([
  'function setText(bytes name, string key, string value)',
])
const V1_SET_TEXT = parseAbi([
  'function setText(bytes32 node, string key, string value)',
])
const ETH_REGISTRY_ABI = parseAbi([
  'struct State { uint8 status; uint64 expiry; address latestOwner; uint256 tokenId; uint256 resource; }',
  'function getState(uint256 anyId) view returns (State state)',
  'function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes data)',
])
/** The 2LD's registry state: current token id and holder. */
const v2State = (name: string) =>
  publicClient.readContract({
    address: ETH_REGISTRY,
    abi: ETH_REGISTRY_ABI,
    functionName: 'getState',
    args: [BigInt(labelhash(labelOf(name)))],
  })

/** Move a V2 2LD's token from `from` to `to`. */
async function transferV2(name: string, from: LocalAccount, to: Address) {
  const { tokenId } = await v2State(name)
  await send(
    from,
    ETH_REGISTRY,
    encodeFunctionData({
      abi: ETH_REGISTRY_ABI,
      functionName: 'safeTransferFrom',
      args: [from.address, to, tokenId, 1n, '0x'],
    }),
  )
  expect((await v2State(name)).latestOwner).toBe(getAddress(to))
}

const HCA_FACTORY_ABI = parseAbi([
  'function deploy(address owner, address hcaImplementation, uint256 userSalt) returns (address)',
])

const dnsEncode = (name: string) => toHex(packetToBytes(name))

async function send(account: LocalAccount, to: Address, data: Hex) {
  const hash = await walletClient.sendTransaction({ account, to, data })
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  expect(receipt.status, `tx to ${to} from ${account.address}`).toBe('success')
}

/**
 * Well-known Anvil accounts carry code on Sepolia, which makes the worker's
 * signature check take the contract-signature path. Clear it, and fund them.
 */
async function prepareWallets(accounts: LocalAccount[]) {
  for (const { address } of accounts) {
    await testClient.setCode({ address, bytecode: '0x' })
    await testClient.setBalance({ address, value: 10n ** 18n })
  }
}

/** The chain's own answer: would `setText` from `caller` succeed right now? */
async function canSetText(caller: Address, resolver: Address, data: Hex) {
  return publicClient.call({ account: caller, to: resolver, data }).then(
    () => true,
    () => false,
  )
}

const v2SetText = (name: string, key: ImageKind) =>
  encodeFunctionData({
    abi: V2_SET_TEXT,
    functionName: 'setText',
    args: [dnsEncode(name), key, ''],
  })
const v1SetText = (name: string, key: ImageKind) =>
  encodeFunctionData({
    abi: V1_SET_TEXT,
    functionName: 'setText',
    args: [namehash(name), key, ''],
  })

/** The UniversalResolver's answer: the resolver, and how many labels up it sits. */
async function findResolverAt(name: string) {
  const [resolver, , offset] = await publicClient.readContract({
    address: sepolia.ensUniversalResolver.address,
    abi: RESOLVER_ABI,
    functionName: 'findResolver',
    args: [dnsEncode(name)],
  })
  return { resolver: getAddress(resolver), offset }
}

const findResolver = async (name: string) =>
  (await findResolverAt(name)).resolver

/** The standalone HCA the factory would deploy for `owner`, without deploying it. */
const HCA_DEPLOY = (owner: Address) =>
  ({
    address: sepolia.ensHcaFactory.address,
    abi: HCA_FACTORY_ABI,
    functionName: 'deploy',
    args: [owner, sepolia.ensHcaImplementation.address, 0n],
  }) as const

async function predictHca(owner: Address) {
  const { result } = await publicClient.simulateContract({
    ...HCA_DEPLOY(owner),
    account: V2_OWNER,
  })
  return result
}

async function deployHca(owner: Address) {
  const hca = await predictHca(owner)
  await send(
    V2_OWNER,
    sepolia.ensHcaFactory.address,
    encodeFunctionData(HCA_DEPLOY(owner)),
  )
  return hca
}

const labelOf = (name: string) => name.replace(/\.eth$/, '')

/** Point a V2 2LD at another resolver, as `account` (its owner by default). */
async function pointV2At(
  name: string,
  resolverAddress: Address,
  account: LocalAccount = V2_OWNER,
) {
  const client = createWalletClient({
    account,
    chain: publicClient.chain,
    transport: http(process.env.ANVIL_RPC_URL ?? 'http://127.0.0.1:8545'),
  })
  const hash = await setResolver(
    client as never,
    {
      registryAddress: ETH_REGISTRY,
      label: labelOf(name),
      resolverAddress,
    } as never,
  )
  await publicClient.waitForTransactionReceipt({ hash: hash as Hex })
}

/** Register a V2 name owned by V2_OWNER, whose HCA holds nothing on it. */
async function makeV2(label: string) {
  await prepareWallets([V2_OWNER])
  const name = await createMakeV2Name()({ label, owner: 'other' })
  return { name, resolver: await findResolver(name) }
}

/** Grant `ROLE_SET_TEXT` for exactly one key, as the resolver admin. */
async function grantTextKey(
  resolver: Address,
  name: string,
  key: ImageKind,
  account: Address,
) {
  await send(
    V2_OWNER,
    resolver,
    encodeFunctionData({
      abi: RESOLVER_ABI,
      functionName: 'grantSetterRoles',
      args: [v2SetText(name, key), account],
    }),
  )
}

const notOwner = (signer: LocalAccount, name: string) =>
  `Address ${getAddress(signer.address)} is not the owner of ${name}`
const refused = (
  signer: LocalAccount,
  name: string,
  key: ImageKind,
  resolver: Address,
) =>
  `${notOwner(signer, name)} and cannot set its ${key} record on resolver ${resolver}`
const unavailable = (signer: LocalAccount, name: string, key: ImageKind) =>
  `${notOwner(signer, name)}, and its ${key} record permission could not be checked`

type Request = Parameters<typeof uploadImage>[0]

async function expectUploaded(
  request: Request,
  account: LocalAccount,
  name: string,
  kind: ImageKind,
) {
  const bytes = makeJpeg(`${kind}:${account.address}`)
  const res = await uploadImage(request, { account, name, kind, bytes })
  expect(
    res.status(),
    `${kind} upload by ${account.address}: ${await res.text()}`,
  ).toBe(200)
  // The stored image is the one just uploaded, not a 200 that wrote nothing.
  const stored = await request.get(imageUrl(name, kind))
  expect(stored.status()).toBe(200)
  expect(await stored.body()).toEqual(bytes)
  return bytes
}

async function expectRefused(
  request: Request,
  account: LocalAccount,
  name: string,
  kind: ImageKind,
  message: string,
) {
  const bytes = makeJpeg(`${kind}:${account.address}`)
  const res = await uploadImage(request, { account, name, kind, bytes })
  expect(res.status(), await res.text()).toBe(403)
  expect(await res.text()).toBe(message)
}

test.describe('WEB-2373: wallets that can set the image record may upload it', () => {
  test.describe('V2 name on a PermissionedResolver', () => {
    test('a role scoped to one key allows that image only', async ({
      request,
    }) => {
      await withChainSnapshot(async () => {
        const { name, resolver } = await makeV2('aw-key-roles')
        await prepareWallets([SIGNER_A, SIGNER_B])
        await grantTextKey(resolver, name, 'avatar', SIGNER_A.address)
        await grantTextKey(resolver, name, 'header', SIGNER_B.address)

        // Preconditions, read from the resolver itself.
        expect(
          await canSetText(
            SIGNER_A.address,
            resolver,
            v2SetText(name, 'avatar'),
          ),
        ).toBe(true)
        expect(
          await canSetText(
            SIGNER_A.address,
            resolver,
            v2SetText(name, 'header'),
          ),
        ).toBe(false)
        expect(
          await canSetText(
            SIGNER_B.address,
            resolver,
            v2SetText(name, 'header'),
          ),
        ).toBe(true)
        expect(
          await canSetText(
            SIGNER_B.address,
            resolver,
            v2SetText(name, 'avatar'),
          ),
        ).toBe(false)

        await expectUploaded(request, SIGNER_A, name, 'avatar')
        await expectRefused(
          request,
          SIGNER_A,
          name,
          'header',
          refused(SIGNER_A, name, 'header', resolver),
        )
        await expectUploaded(request, SIGNER_B, name, 'header')
        await expectRefused(
          request,
          SIGNER_B,
          name,
          'avatar',
          refused(SIGNER_B, name, 'avatar', resolver),
        )
      })
    })

    test("a role held by the signer's HCA allows the signer", async ({
      request,
    }) => {
      await withChainSnapshot(async () => {
        const { name, resolver } = await makeV2('aw-hca-role')
        await prepareWallets([HCA_SIGNER])
        const hca = await deployHca(HCA_SIGNER.address)
        await grantTextKey(resolver, name, 'avatar', hca)

        // Only the HCA can write the record; the EOA that signs cannot.
        expect(
          await canSetText(
            HCA_SIGNER.address,
            resolver,
            v2SetText(name, 'avatar'),
          ),
        ).toBe(false)
        expect(await canSetText(hca, resolver, v2SetText(name, 'avatar'))).toBe(
          true,
        )

        await expectUploaded(request, HCA_SIGNER, name, 'avatar')
      })
    })

    test('the owner still uploads, and a wallet without the role is refused', async ({
      request,
    }) => {
      await withChainSnapshot(async () => {
        const { name, resolver } = await makeV2('aw-v2-stranger')
        await prepareWallets([STRANGER])
        expect(
          await canSetText(
            STRANGER.address,
            resolver,
            v2SetText(name, 'avatar'),
          ),
        ).toBe(false)

        await expectUploaded(request, V2_OWNER, name, 'avatar')
        await expectRefused(
          request,
          STRANGER,
          name,
          'avatar',
          refused(STRANGER, name, 'avatar', resolver),
        )
      })
    })
  })

  test.describe('V2 edge cases', () => {
    test("a subname without its own resolver follows the parent resolver's roles", async ({
      request,
    }) => {
      await withChainSnapshot(async () => {
        const { name: parent, resolver } = await makeV2('aw-inherited')
        await prepareWallets([SIGNER_A, STRANGER])
        const { name } = await createMakeSubname({ account: V2_OWNER })({
          parent,
          levels: [{ label: 'sub' }],
        })

        // The worker reaches the parent's resolver, one label up, not one of its own.
        const found = await findResolverAt(name)
        expect(found.resolver).toBe(resolver)
        expect(found.offset).toBeGreaterThan(0n)

        await grantTextKey(resolver, name, 'avatar', SIGNER_A.address)
        expect(
          await canSetText(
            SIGNER_A.address,
            resolver,
            v2SetText(name, 'avatar'),
          ),
        ).toBe(true)
        expect(
          await canSetText(
            STRANGER.address,
            resolver,
            v2SetText(name, 'avatar'),
          ),
        ).toBe(false)

        await expectUploaded(request, SIGNER_A, name, 'avatar')
        await expectRefused(
          request,
          STRANGER,
          name,
          'avatar',
          refused(STRANGER, name, 'avatar', resolver),
        )
      })
    })

    test('an RPC error during the check refuses the upload instead of allowing it', async ({
      request,
    }) => {
      await withChainSnapshot(async () => {
        const { name, resolver } = await makeV2('aw-rpc-fault')
        await prepareWallets([RPC_FAULT_SIGNER, SIGNER_A])
        await grantTextKey(resolver, name, 'avatar', RPC_FAULT_SIGNER.address)
        await grantTextKey(resolver, name, 'avatar', SIGNER_A.address)
        // On the chain itself the faulted wallet may set the record, so only
        // the failed check can explain a refusal.
        expect(
          await canSetText(
            RPC_FAULT_SIGNER.address,
            resolver,
            v2SetText(name, 'avatar'),
          ),
        ).toBe(true)

        // Control: the same check through the same proxy works for another wallet.
        const stored = await expectUploaded(request, SIGNER_A, name, 'avatar')
        await expectRefused(
          request,
          RPC_FAULT_SIGNER,
          name,
          'avatar',
          unavailable(RPC_FAULT_SIGNER, name, 'avatar'),
        )
        const after = await request.get(imageUrl(name, 'avatar'))
        expect(await after.body()).toEqual(stored)
      })
    })

    test('an expired signature is refused even from a wallet that may set the record', async ({
      request,
    }) => {
      await withChainSnapshot(async () => {
        const { name, resolver } = await makeV2('aw-expired')
        await prepareWallets([SIGNER_A])
        await grantTextKey(resolver, name, 'avatar', SIGNER_A.address)
        expect(
          await canSetText(
            SIGNER_A.address,
            resolver,
            v2SetText(name, 'avatar'),
          ),
        ).toBe(true)

        const res = await uploadImage(request, {
          account: SIGNER_A,
          name,
          kind: 'avatar',
          bytes: makeJpeg('expired'),
          expiresInMs: -60_000,
        })
        expect(res.status(), await res.text()).toBe(403)
        expect(await res.text()).toBe('Signature expired')
        expect((await request.get(imageUrl(name, 'avatar'))).status()).toBe(404)

        // Control: the same wallet with a live signature.
        await expectUploaded(request, SIGNER_A, name, 'avatar')
      })
    })
  })

  test.describe('V1 name on a PublicResolver (through the V1 forwarder)', () => {
    test('an operator and a delegate may upload; a stranger is refused', async ({
      request,
    }) => {
      await withChainSnapshot(async () => {
        await prepareWallets([V1_OWNER, SIGNER_A, SIGNER_B, STRANGER])
        const name = await createMakeV1Name({ userAccount: V1_OWNER })({
          label: 'aw-v1-approvals',
          // Any record makes the fixture set V1_PUBLIC_RESOLVER on the name.
          records: { texts: [{ key: 'url', value: 'https://example.com' }] },
        })
        await send(
          V1_OWNER,
          V1_PUBLIC_RESOLVER,
          encodeFunctionData({
            abi: RESOLVER_ABI,
            functionName: 'setApprovalForAll',
            args: [SIGNER_A.address, true],
          }),
        )
        await send(
          V1_OWNER,
          V1_PUBLIC_RESOLVER,
          encodeFunctionData({
            abi: RESOLVER_ABI,
            functionName: 'approve',
            args: [namehash(name), SIGNER_B.address, true],
          }),
        )

        expect(
          await canSetText(
            SIGNER_A.address,
            V1_PUBLIC_RESOLVER,
            v1SetText(name, 'avatar'),
          ),
        ).toBe(true)
        expect(
          await canSetText(
            SIGNER_B.address,
            V1_PUBLIC_RESOLVER,
            v1SetText(name, 'header'),
          ),
        ).toBe(true)
        expect(
          await canSetText(
            STRANGER.address,
            V1_PUBLIC_RESOLVER,
            v1SetText(name, 'avatar'),
          ),
        ).toBe(false)

        await expectUploaded(request, SIGNER_A, name, 'avatar')
        await expectUploaded(request, SIGNER_B, name, 'header')
        await expectRefused(
          request,
          STRANGER,
          name,
          'avatar',
          refused(STRANGER, name, 'avatar', getAddress(V1_PUBLIC_RESOLVER)),
        )
      })
    })

    // Guard: green before and after the fix. With no resolver of its own the
    // worker has nothing to ask, so it must keep the pre-fix refusal text.
    test('a name without its own resolver keeps the owner-only refusal', async ({
      request,
    }) => {
      await withChainSnapshot(async () => {
        await prepareWallets([V1_OWNER, STRANGER])
        const name = await createMakeV1Name({ userAccount: V1_OWNER })({
          label: 'aw-v1-noresolver',
        })
        await expectRefused(
          request,
          STRANGER,
          name,
          'avatar',
          notOwner(STRANGER, name),
        )
      })
    })
  })

  test.describe('Role coverage', () => {
    test.describe('V2 PermissionedResolver', () => {
      test('a root text role allows both images', async ({ request }) => {
        await withChainSnapshot(async () => {
          const { name, resolver } = await makeV2('aw-root-role')
          await prepareWallets([SIGNER_A])
          await write(V2_OWNER, resolver, 'grantRootRoles', [
            RESOLVER_ROLE_SET_TEXT,
            SIGNER_A.address,
          ])
          for (const kind of ['avatar', 'header'] as const) {
            expect(
              await canSetText(
                SIGNER_A.address,
                resolver,
                v2SetText(name, kind),
              ),
            ).toBe(true)
            await expectUploaded(request, SIGNER_A, name, kind)
          }
        })
      })

      test('the admin bit alone (may grant, may not set) is refused', async ({
        request,
      }) => {
        await withChainSnapshot(async () => {
          const { name, resolver } = await makeV2('aw-admin-only')
          await prepareWallets([SIGNER_B])
          await write(V2_OWNER, resolver, 'grantRootRoles', [
            RESOLVER_ROLE_SET_TEXT_ADMIN,
            SIGNER_B.address,
          ])
          // The admin bit is real: this wallet could grant the role to anyone.
          await publicClient.simulateContract({
            account: SIGNER_B,
            address: resolver,
            abi: RESOLVER_ABI,
            functionName: 'grantSetterRoles',
            args: [v2SetText(name, 'avatar'), STRANGER.address],
          })
          // But it can't set the record itself, so it may not upload.
          expect(
            await canSetText(
              SIGNER_B.address,
              resolver,
              v2SetText(name, 'avatar'),
            ),
          ).toBe(false)
          await expectRefused(
            request,
            SIGNER_B,
            name,
            'avatar',
            refused(SIGNER_B, name, 'avatar', resolver),
          )
        })
      })

      test('a revoked role stops the next upload', async ({ request }) => {
        await withChainSnapshot(async () => {
          const { name, resolver } = await makeV2('aw-revoked')
          await prepareWallets([SIGNER_A])
          await grantTextKey(resolver, name, 'avatar', SIGNER_A.address)
          await expectUploaded(request, SIGNER_A, name, 'avatar')

          await write(V2_OWNER, resolver, 'revokeRoles', [
            computeResolverResource({ kind: 'text', key: 'avatar' }),
            RESOLVER_ROLE_SET_TEXT,
            SIGNER_A.address,
          ])
          expect(
            await canSetText(
              SIGNER_A.address,
              resolver,
              v2SetText(name, 'avatar'),
            ),
          ).toBe(false)
          await expectRefused(
            request,
            SIGNER_A,
            name,
            'avatar',
            refused(SIGNER_A, name, 'avatar', resolver),
          )
        })
      })

      test('a role counts on the resolver it was granted on, for any name using it', async ({
        request,
      }) => {
        await withChainSnapshot(async () => {
          const a = await makeV2('aw-res-a')
          const b = await makeV2('aw-res-b')
          expect(b.resolver).not.toBe(a.resolver)
          await prepareWallets([SIGNER_A])
          await grantTextKey(a.resolver, a.name, 'avatar', SIGNER_A.address)

          // b has its own resolver, where SIGNER_A holds nothing.
          await expectRefused(
            request,
            SIGNER_A,
            b.name,
            'avatar',
            refused(SIGNER_A, b.name, 'avatar', b.resolver),
          )

          // Once b uses a's resolver, a's key role writes b's record too.
          await pointV2At(b.name, a.resolver)
          expect(await findResolver(b.name)).toBe(a.resolver)
          expect(
            await canSetText(
              SIGNER_A.address,
              a.resolver,
              v2SetText(b.name, 'avatar'),
            ),
          ).toBe(true)
          await expectUploaded(request, SIGNER_A, b.name, 'avatar')
        })
      })

      test("a role granted to the signer's HCA counts only once the HCA is deployed", async ({
        request,
      }) => {
        await withChainSnapshot(async () => {
          const { name, resolver } = await makeV2('aw-hca-undeployed')
          await prepareWallets([HCA_SIGNER])
          const hca = await predictHca(HCA_SIGNER.address)
          expect(await publicClient.getCode({ address: hca })).toBeUndefined()
          await grantTextKey(resolver, name, 'avatar', hca)

          // Nothing can call from an address without code yet, and the
          // factory can't certify it, so the worker refuses.
          await expectRefused(
            request,
            HCA_SIGNER,
            name,
            'avatar',
            refused(HCA_SIGNER, name, 'avatar', resolver),
          )

          expect(await deployHca(HCA_SIGNER.address)).toBe(hca)
          await expectUploaded(request, HCA_SIGNER, name, 'avatar')
        })
      })
    })

    test.describe('V2 registry roles and transfers', () => {
      test('registry roles on the name allow no upload until the resolver is repointed', async ({
        request,
      }) => {
        await withChainSnapshot(async () => {
          const { name, resolver } = await makeV2('aw-registry-roles')
          const target = await makeV2('aw-registry-target')
          await prepareWallets([SIGNER_A])
          await grantNameRoles(
            { label: labelOf(name) },
            SIGNER_A.address,
            // The registry roles an owner can hand out per name (ROLE_RENEW stays
            // with the registrar: the owner lacks its admin bit).
            ['ROLE_SET_RESOLVER', 'ROLE_SET_SUBREGISTRY'],
            V2_OWNER,
          )
          // Registry roles say nothing about the resolver's records.
          expect(
            await canSetText(
              SIGNER_A.address,
              resolver,
              v2SetText(name, 'avatar'),
            ),
          ).toBe(false)
          await expectRefused(
            request,
            SIGNER_A,
            name,
            'avatar',
            refused(SIGNER_A, name, 'avatar', resolver),
          )

          // ROLE_SET_RESOLVER is a route to the record, but only once used:
          // the worker judges the resolver the name points at now.
          await grantTextKey(
            target.resolver,
            target.name,
            'avatar',
            SIGNER_A.address,
          )
          await pointV2At(name, target.resolver, SIGNER_A)
          expect(await findResolver(name)).toBe(target.resolver)
          await expectUploaded(request, SIGNER_A, name, 'avatar')
        })
      })

      test('after a transfer the old owner keeps uploading until the new owner repoints the resolver', async ({
        request,
      }) => {
        await withChainSnapshot(async () => {
          const { name, resolver } = await makeV2('aw-v2-transferred')
          await prepareWallets([NEW_OWNER, SIGNER_A])
          await grantTextKey(resolver, name, 'avatar', SIGNER_A.address)
          await transferV2(name, V2_OWNER, NEW_OWNER.address)

          // The new owner uploads through the owner check, even though the
          // resolver the name still uses is the old owner's.
          expect(
            await canSetText(
              NEW_OWNER.address,
              resolver,
              v2SetText(name, 'header'),
            ),
          ).toBe(false)
          await expectUploaded(request, NEW_OWNER, name, 'header')

          // The old owner, and the wallet it gave a role, can still set the
          // record on that resolver, so they may still upload.
          expect(
            await canSetText(
              V2_OWNER.address,
              resolver,
              v2SetText(name, 'avatar'),
            ),
          ).toBe(true)
          await expectUploaded(request, V2_OWNER, name, 'avatar')
          await expectUploaded(request, SIGNER_A, name, 'avatar')

          // Once the new owner points the name at a resolver of its own, they can't.
          const own = getAddress(
            await deployResolverProxy(
              `aw-new-owner-${Date.now()}`,
              NEW_OWNER.address,
            ),
          )
          await pointV2At(name, own, NEW_OWNER)
          expect(await findResolver(name)).toBe(own)
          await expectRefused(
            request,
            V2_OWNER,
            name,
            'avatar',
            refused(V2_OWNER, name, 'avatar', own),
          )
          await expectRefused(
            request,
            SIGNER_A,
            name,
            'avatar',
            refused(SIGNER_A, name, 'avatar', own),
          )
          await expectUploaded(request, NEW_OWNER, name, 'avatar')
        })
      })
    })

    test.describe('V1 PublicResolver', () => {
      const makeV1 = (label: string, type?: 'wrapped') =>
        createMakeV1Name({ userAccount: V1_OWNER })({
          label,
          type,
          // Any record makes the fixture set V1_PUBLIC_RESOLVER on the name.
          records: { texts: [{ key: 'url', value: 'https://example.com' }] },
        })

      test('a delegate is approved for one name, and a revoked operator is refused', async ({
        request,
      }) => {
        await withChainSnapshot(async () => {
          await prepareWallets([V1_OWNER, SIGNER_A, SIGNER_B])
          const delegated = await makeV1('aw-v1-delegated')
          const sibling = await makeV1('aw-v1-sibling')
          await write(V1_OWNER, V1_PUBLIC_RESOLVER, 'approve', [
            namehash(delegated),
            SIGNER_B.address,
            true,
          ])
          expect(
            await canSetText(
              SIGNER_B.address,
              V1_PUBLIC_RESOLVER,
              v1SetText(sibling, 'avatar'),
            ),
          ).toBe(false)
          await expectUploaded(request, SIGNER_B, delegated, 'avatar')
          await expectRefused(
            request,
            SIGNER_B,
            sibling,
            'avatar',
            refused(
              SIGNER_B,
              sibling,
              'avatar',
              getAddress(V1_PUBLIC_RESOLVER),
            ),
          )

          await write(V1_OWNER, V1_PUBLIC_RESOLVER, 'setApprovalForAll', [
            SIGNER_A.address,
            true,
          ])
          await expectUploaded(request, SIGNER_A, sibling, 'avatar')
          await write(V1_OWNER, V1_PUBLIC_RESOLVER, 'setApprovalForAll', [
            SIGNER_A.address,
            false,
          ])
          await expectRefused(
            request,
            SIGNER_A,
            sibling,
            'header',
            refused(
              SIGNER_A,
              sibling,
              'header',
              getAddress(V1_PUBLIC_RESOLVER),
            ),
          )
        })
      })

      test('resolver approvals follow the owner', async ({ request }) => {
        await withChainSnapshot(async () => {
          await prepareWallets([V1_OWNER, NEW_OWNER, SIGNER_A])
          const name = await makeV1('aw-v1-transferred')
          await write(V1_OWNER, V1_PUBLIC_RESOLVER, 'setApprovalForAll', [
            SIGNER_A.address,
            true,
          ])
          await expectUploaded(request, SIGNER_A, name, 'avatar')

          // The old owner's operator loses the name with the owner.
          await write(V1_OWNER, V1_ENS_REGISTRY, 'setOwner', [
            namehash(name),
            NEW_OWNER.address,
          ])
          expect(
            await canSetText(
              SIGNER_A.address,
              V1_PUBLIC_RESOLVER,
              v1SetText(name, 'avatar'),
            ),
          ).toBe(false)
          await expectRefused(
            request,
            SIGNER_A,
            name,
            'avatar',
            refused(SIGNER_A, name, 'avatar', getAddress(V1_PUBLIC_RESOLVER)),
          )

          // And regains it when the new owner approves it.
          await write(NEW_OWNER, V1_PUBLIC_RESOLVER, 'setApprovalForAll', [
            SIGNER_A.address,
            true,
          ])
          await expectUploaded(request, SIGNER_A, name, 'avatar')
        })
      })

      test('a registry operator, not approved on the resolver, is refused', async ({
        request,
      }) => {
        await withChainSnapshot(async () => {
          await prepareWallets([V1_OWNER, STRANGER])
          const name = await makeV1('aw-v1-registry-op')
          await write(V1_OWNER, V1_ENS_REGISTRY, 'setApprovalForAll', [
            STRANGER.address,
            true,
          ])
          expect(
            await canSetText(
              STRANGER.address,
              V1_PUBLIC_RESOLVER,
              v1SetText(name, 'avatar'),
            ),
          ).toBe(false)
          await expectRefused(
            request,
            STRANGER,
            name,
            'avatar',
            refused(STRANGER, name, 'avatar', getAddress(V1_PUBLIC_RESOLVER)),
          )
        })
      })

      test("wrapped name: the wrapped owner's resolver operator may upload, a NameWrapper operator may not", async ({
        request,
      }) => {
        await withChainSnapshot(async () => {
          await prepareWallets([V1_OWNER, SIGNER_A, SIGNER_B])
          const name = await makeV1('aw-v1-wrapped', 'wrapped')
          await write(V1_OWNER, V1_PUBLIC_RESOLVER, 'setApprovalForAll', [
            SIGNER_A.address,
            true,
          ])
          await write(V1_OWNER, V1_NAME_WRAPPER, 'setApprovalForAll', [
            SIGNER_B.address,
            true,
          ])
          expect(
            await canSetText(
              SIGNER_A.address,
              V1_PUBLIC_RESOLVER,
              v1SetText(name, 'avatar'),
            ),
          ).toBe(true)
          expect(
            await canSetText(
              SIGNER_B.address,
              V1_PUBLIC_RESOLVER,
              v1SetText(name, 'avatar'),
            ),
          ).toBe(false)
          await expectUploaded(request, SIGNER_A, name, 'avatar')
          await expectRefused(
            request,
            SIGNER_B,
            name,
            'avatar',
            refused(SIGNER_B, name, 'avatar', getAddress(V1_PUBLIC_RESOLVER)),
          )
        })
      })
    })
  })
})
