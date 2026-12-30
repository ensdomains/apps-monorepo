import {
  type Address,
  decodeFunctionData,
  type PublicClient,
  parseAbi,
  type WalletClient,
} from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@ens-apps/transaction-manager', () => ({
  transactionManager: { startTransaction: vi.fn(() => 'tx-bundle') },
  waitForTransaction: vi.fn(async () => ({ hash: '0xhash' })),
}))
vi.mock('@/features/migration/service/ensureOwnedPermRes', () => ({
  buildDeployOwnedPermResCall: vi.fn(() => DEPLOY_CALL),
  findExistingPermRes: vi.fn(),
  simulateOwnedPermResAddress: vi.fn(async () => RESOLVER),
}))
vi.mock('@/features/migration/service/migrationInvariants', () => ({
  checkMigrationResolverReadiness: vi.fn(async () => ({
    status: 'verified',
    walletHasWildcardRoles: true,
  })),
}))
vi.mock('./changeResolver', () => ({
  buildSetResolverCall: vi.fn(() => SET_RESOLVER_CALL),
  resolveNameRegistry: vi.fn(async () => LOCATION),
  readNameResolver: vi.fn(
    async () => '0x5555555555555555555555555555555555555555',
  ),
  NameRegistryNotFoundError: class NameRegistryNotFoundError extends Error {},
}))
vi.mock('./resolverImport', () => ({
  verifyResolverRecords: vi.fn(async () => {}),
}))
vi.mock('./profileRecordTransactions', () => ({
  saveRecords: vi.fn(async () => ({ hash: '0xrecords' })),
}))
vi.mock('./setResolverAccess', () => ({
  canSetNameResolver: vi.fn(async () => true),
}))

import {
  type EOASigner,
  transactionManager,
  waitForTransaction,
} from '@ens-apps/transaction-manager'
import {
  buildDeployOwnedPermResCall,
  findExistingPermRes,
} from '@/features/migration/service/ensureOwnedPermRes'
import { checkMigrationResolverReadiness } from '@/features/migration/service/migrationInvariants'
import {
  buildSetResolverCall,
  NameRegistryNotFoundError,
  resolveNameRegistry,
} from './changeResolver'
import { saveRecords } from './profileRecordTransactions'
import { type ResolverImport, verifyResolverRecords } from './resolverImport'
import { canSetNameResolver } from './setResolverAccess'
import {
  OwnedResolverNotReadyError,
  ResolverChangeNotAuthorizedError,
  setupControlledResolver,
} from './setupControlledResolver'

const OWNER = '0x1111111111111111111111111111111111111111' as Address
const RESOLVER = '0x3333333333333333333333333333333333333333' as Address
const DEPLOY_CALL = {
  to: '0x00000000000000000000000000000000000000a1' as Address,
  data: '0xdeploy' as const,
  value: 0n,
}
const REGISTRY = '0x2222222222222222222222222222222222222222' as Address
const LOCATION = { label: 'leon', registryAddress: REGISTRY }
const SET_RESOLVER_CALL = {
  to: '0x00000000000000000000000000000000000000a2' as Address,
  data: '0xsetresolver' as const,
  value: 0n,
}
const CHAIN_ID = 11155111
const publicClient = {} as PublicClient

const signer: EOASigner = {
  type: 'eoa',
  walletClient: {
    account: { address: OWNER },
    getChainId: async () => CHAIN_ID,
    getAddresses: async () => [OWNER],
  } as unknown as WalletClient,
}

const snapshots = {
  before: {
    texts: [{ key: 'description', value: 'Retained source description' }],
    coins: [],
  },
  after: {
    texts: [{ key: 'description', value: 'Retained source description' }],
    coins: [{ coinType: 60, value: OWNER }],
  },
}

const startTransaction = vi.mocked(transactionManager.startTransaction)
const findExisting = vi.mocked(findExistingPermRes)
const deployOwnedResolver = vi.mocked(buildDeployOwnedPermResCall)
const writeRecords = vi.mocked(saveRecords)
const checkSetResolverAccess = vi.mocked(canSetNameResolver)
const checkResolverReadiness = vi.mocked(checkMigrationResolverReadiness)
const locateRegistry = vi.mocked(resolveNameRegistry)
// Loaded with the file: inside a test, the import alone can exceed the timeout.
const { saveRecords: realSaveRecords } = await vi.importActual<
  typeof import('./profileRecordTransactions')
>('./profileRecordTransactions')

const submittedRequests = () =>
  startTransaction.mock.calls.map(([intent]) =>
    'request' in intent ? intent.request : intent,
  )

beforeEach(() => {
  vi.clearAllMocks()
  writeRecords.mockReset()
  findExisting.mockResolvedValue(null)
  checkSetResolverAccess.mockResolvedValue(true)
  locateRegistry.mockResolvedValue(LOCATION)
})

describe('setupControlledResolver', () => {
  it('replaces a resolver with an explicitly reviewed empty profile without copying inherited records or target defaults', async () => {
    writeRecords.mockImplementationOnce(realSaveRecords)
    const onTxId = vi.fn()
    await setupControlledResolver({
      name: 'transferred.eth',
      signer,
      ownerAddress: OWNER,
      chainId: CHAIN_ID,
      publicClient: {
        multicall: async () => [{ status: 'success', result: true }],
      } as unknown as PublicClient,
      before: {
        texts: [
          { key: 'com.twitter', value: 'https://twitter.com/previousowner' },
        ],
        coins: [],
      },
      after: { texts: [], coins: [] },
      recordReview: { editedKeys: ['text:com.twitter'], writes: [] },
      onTxId,
    })
    // Deploy, record write and setResolver: the record write reports its own.
    expect(onTxId.mock.calls).toEqual([
      ['tx-bundle'],
      ['tx-bundle'],
      ['tx-bundle'],
    ])
    const request = submittedRequests().find(
      (request) => 'to' in request && request.to === RESOLVER,
    )
    if (!request || !('data' in request) || !request.data)
      throw new Error('Missing resolver transaction')
    const batch = decodeFunctionData({
      abi: parseAbi(['function multicall(bytes[] data)']),
      data: request.data,
    }).args[0]
    const abi = parseAbi([
      'function linkToRecord(bytes,uint256)',
      'function setText(bytes,string,string)',
    ])
    expect(
      batch.map((data) => {
        const call = decodeFunctionData({ abi, data })
        return { name: call.functionName, args: call.args.slice(1) }
      }),
    ).toEqual([
      { name: 'linkToRecord', args: [0n] },
      { name: 'setText', args: ['description', ''] },
    ])
    expect(verifyResolverRecords).toHaveBeenCalledWith(
      'transferred.eth',
      RESOLVER,
      { texts: [], coins: [] },
      expect.anything(),
    )
  })

  it('writes only description when replacing a transferred name with nine inherited URL-shaped socials', async () => {
    const inherited = [
      ['com.twitter', 'https://twitter.com/previousowner'],
      ['org.telegram', 'https://t.me/previousowner'],
      ['com.github', 'https://github.com/previousowner'],
      ['com.instagram', 'https://instagram.com/previousowner'],
      ['com.linkedin', 'https://linkedin.com/in/previousowner'],
      ['com.reddit', 'https://reddit.com/u/previousowner'],
      ['com.twitch', 'https://twitch.tv/previousowner'],
      ['com.youtube', 'https://youtube.com/@previousowner'],
      ['com.tiktok', 'https://tiktok.com/@previousowner'],
    ].map(([key = '', value = '']) => ({ key, value }))
    writeRecords.mockImplementationOnce(realSaveRecords)
    const inheritedRecords = {
      texts: inherited,
      coins: [{ coinType: 60, value: OWNER }],
      contentHash:
        'ipfs://bafybeibj6lixxzqtsb45ysdjnupvqkufgdvzqbnvmhw2kf7cfkesy7r7d4',
      abi: '[]',
    }
    await setupControlledResolver({
      name: 'transferred.eth',
      signer,
      ownerAddress: OWNER,
      publicClient: {
        multicall: async () => [{ status: 'success', result: true }],
      } as unknown as PublicClient,
      chainId: CHAIN_ID,
      before: inheritedRecords,
      after: {
        ...inheritedRecords,
        texts: [...inherited, { key: 'description', value: 'My description' }],
      },
      recordReview: {
        editedKeys: ['text:description'],
        writes: [{ key: 'text:description', value: 'My description' }],
      },
    })
    const recordRequest = submittedRequests().find(
      (request) => 'to' in request && request.to === RESOLVER,
    )
    if (!recordRequest || !('data' in recordRequest) || !recordRequest.data)
      throw new Error('Missing resolver transaction')
    const batch = decodeFunctionData({
      abi: parseAbi(['function multicall(bytes[] data)']),
      data: recordRequest.data,
    }).args[0]
    const abi = parseAbi([
      'function linkToRecord(bytes,uint256)',
      'function setText(bytes,string,string)',
    ])
    const setters = batch
      .map((data) => decodeFunctionData({ abi, data }))
      .filter((call) => call.functionName === 'setText')
    expect(setters.map((call) => call.args.slice(1))).toEqual([
      ['description', 'My description'],
    ])
    expect(verifyResolverRecords).toHaveBeenCalledWith(
      'transferred.eth',
      RESOLVER,
      { texts: [{ key: 'description', value: 'My description' }], coins: [] },
      expect.anything(),
    )
  })

  it.each([
    { editedKeys: [], value: 'My description', error: /not edited/ },
    {
      editedKeys: ['text:description'],
      value: 'Changed after review',
      error: /review/,
    },
  ])(
    'rejects an unedited or unreviewed write before any transaction: $value',
    async ({ editedKeys, value, error }) => {
      await expect(
        setupControlledResolver({
          name: 'leon.eth',
          signer,
          ownerAddress: OWNER,
          publicClient,
          chainId: CHAIN_ID,
          before: { texts: [], coins: [] },
          after: { texts: [{ key: 'description', value }], coins: [] },
          recordReview: {
            editedKeys,
            writes: [{ key: 'text:description', value: 'My description' }],
          },
        }),
      ).rejects.toThrow(error)
      expect(startTransaction).not.toHaveBeenCalled()
      expect(writeRecords).not.toHaveBeenCalled()
    },
  )

  it('refuses a blocked import before sending any transaction', async () => {
    const resolverImport: ResolverImport = {
      source: {
        kind: 'copy',
        resolver: '0x5555555555555555555555555555555555555555',
        location: LOCATION,
        wallet: OWNER,
        chainId: CHAIN_ID,
      },
      records: { texts: [], coins: [] },
      blockedKeys: ['pubkey'],
      warnings: [],
    }
    await expect(
      setupControlledResolver({
        name: 'leon.eth',
        signer,
        ownerAddress: OWNER,
        publicClient,
        chainId: CHAIN_ID,
        ...snapshots,
        resolverImport,
      }),
    ).rejects.toThrow(/cannot be preserved/)
    expect(startTransaction).not.toHaveBeenCalled()
    expect(writeRecords).not.toHaveBeenCalled()
  })

  it('does not copy unedited imported interface and data records to the replacement', async () => {
    const supplemental = {
      interfaces: [{ interfaceId: '0x12345678' as const, implementer: OWNER }],
      data: [{ key: 'binary', value: '0x00ff' as const }],
    }
    const resolverImport: ResolverImport = {
      source: {
        kind: 'copy',
        resolver: '0x5555555555555555555555555555555555555555',
        location: LOCATION,
        wallet: OWNER,
        chainId: CHAIN_ID,
      },
      records: { texts: [], coins: [], ...supplemental },
      blockedKeys: [],
      warnings: [],
    }
    await setupControlledResolver({
      name: 'leon.eth',
      signer,
      ownerAddress: OWNER,
      publicClient,
      chainId: CHAIN_ID,
      before: { texts: [], coins: [] },
      after: { texts: [], coins: [] },
      resolverImport,
    })
    expect(writeRecords).not.toHaveBeenCalled()
    expect(verifyResolverRecords).toHaveBeenCalledWith(
      'leon.eth',
      RESOLVER,
      { texts: [], coins: [] },
      publicClient,
    )
    const [verifiedAt] = vi.mocked(verifyResolverRecords).mock
      .invocationCallOrder
    if (verifiedAt === undefined) throw new Error('Records were not verified')
    expect(startTransaction.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
      verifiedAt,
    )
  })
  it('deploys, writes records, then sets the resolver from the owner EOA', async () => {
    await expect(
      setupControlledResolver({
        name: 'leon.eth',
        signer,
        ownerAddress: OWNER,
        publicClient,
        chainId: CHAIN_ID,
        ...snapshots,
      }),
    ).resolves.toBe(RESOLVER)

    expect(findExisting).toHaveBeenCalledWith({
      eoa: OWNER,
      publicClient,
    })
    expect(deployOwnedResolver).toHaveBeenCalledWith(OWNER)
    expect(checkResolverReadiness).toHaveBeenCalledWith({
      resolver: RESOLVER,
      hca: OWNER,
      wallet: OWNER,
      publicClient,
    })
    expect(locateRegistry).toHaveBeenCalledWith('leon.eth', publicClient)
    expect(buildSetResolverCall).toHaveBeenCalledWith({
      ...LOCATION,
      newResolver: RESOLVER,
    })
    expect(checkSetResolverAccess).toHaveBeenCalledTimes(2)
    expect(checkSetResolverAccess).toHaveBeenCalledWith(
      expect.objectContaining({ location: LOCATION, resolver: RESOLVER }),
    )
    expect(submittedRequests()).toEqual([
      { type: 'eoa', from: OWNER, chainId: CHAIN_ID, ...DEPLOY_CALL },
      { type: 'eoa', from: OWNER, chainId: CHAIN_ID, ...SET_RESOLVER_CALL },
    ])
    expect(writeRecords).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'leon.eth',
        signer,
        accountAddress: OWNER,
        resolverAddress: RESOLVER,
        shouldClearRecords: true,
        before: { texts: [], coins: [] },
        after: { texts: [], coins: [{ coinType: 60, value: OWNER }] },
      }),
    )
    expect(startTransaction.mock.invocationCallOrder[0]).toBeLessThan(
      writeRecords.mock.invocationCallOrder[0] ?? 0,
    )
    expect(writeRecords.mock.invocationCallOrder[0]).toBeLessThan(
      startTransaction.mock.invocationCallOrder[1] ?? 0,
    )
  })

  it('reports the transactions it starts and hands the reporter to the record write', async () => {
    startTransaction
      .mockReturnValueOnce('tx-deploy')
      .mockReturnValueOnce('tx-set-resolver')
    const onTxId = vi.fn()

    await setupControlledResolver({
      name: 'leon.eth',
      signer,
      ownerAddress: OWNER,
      publicClient,
      chainId: CHAIN_ID,
      ...snapshots,
      onTxId,
    })

    expect(onTxId.mock.calls).toEqual([['tx-deploy'], ['tx-set-resolver']])
    expect(writeRecords).toHaveBeenCalledWith(
      expect.objectContaining({ onTxId }),
    )
  })

  it('skips deployment when an owner-controlled resolver already exists', async () => {
    findExisting.mockResolvedValue(RESOLVER)

    await setupControlledResolver({
      name: 'leon.eth',
      signer,
      ownerAddress: OWNER,
      publicClient,
      chainId: CHAIN_ID,
      ...snapshots,
    })

    expect(deployOwnedResolver).not.toHaveBeenCalled()
    expect(submittedRequests()).toEqual([
      { type: 'eoa', from: OWNER, chainId: CHAIN_ID, ...SET_RESOLVER_CALL },
    ])
  })

  it('does not repoint the name when writing records fails', async () => {
    findExisting.mockResolvedValue(RESOLVER)
    writeRecords.mockRejectedValueOnce(new Error('user rejected'))

    await expect(
      setupControlledResolver({
        name: 'leon.eth',
        signer,
        ownerAddress: OWNER,
        publicClient,
        chainId: CHAIN_ID,
        ...snapshots,
      }),
    ).rejects.toThrow('user rejected')

    expect(submittedRequests()).toEqual([])
  })

  it('omits the record write when both snapshots are empty', async () => {
    await setupControlledResolver({
      name: 'leon.eth',
      signer,
      ownerAddress: OWNER,
      publicClient,
      chainId: CHAIN_ID,
      before: { texts: [], coins: [] },
      after: { texts: [], coins: [] },
    })

    expect(writeRecords).not.toHaveBeenCalled()
    expect(submittedRequests()).toEqual([
      { type: 'eoa', from: OWNER, chainId: CHAIN_ID, ...DEPLOY_CALL },
      { type: 'eoa', from: OWNER, chainId: CHAIN_ID, ...SET_RESOLVER_CALL },
    ])
  })

  it('clears an existing resolver node even when both snapshots are empty', async () => {
    findExisting.mockResolvedValue(RESOLVER)
    const emptySnapshots = {
      before: { texts: [], coins: [] },
      after: { texts: [], coins: [] },
    }

    await setupControlledResolver({
      name: 'leon.eth',
      signer,
      ownerAddress: OWNER,
      publicClient,
      chainId: CHAIN_ID,
      ...emptySnapshots,
    })

    expect(writeRecords).toHaveBeenCalledWith(
      expect.objectContaining({
        ...emptySnapshots,
        shouldClearRecords: true,
        resolverAddress: RESOLVER,
      }),
    )
  })

  it('stops before the first transaction when the owner cannot set the resolver', async () => {
    checkSetResolverAccess.mockResolvedValue(false)

    await expect(
      setupControlledResolver({
        name: 'leon.eth',
        signer,
        ownerAddress: OWNER,
        publicClient,
        chainId: CHAIN_ID,
        ...snapshots,
      }),
    ).rejects.toBeInstanceOf(ResolverChangeNotAuthorizedError)

    expect(startTransaction).not.toHaveBeenCalled()
    expect(writeRecords).not.toHaveBeenCalled()
  })

  it('does not use an existing resolver that fails readiness checks', async () => {
    findExisting.mockResolvedValue(RESOLVER)
    checkResolverReadiness.mockResolvedValueOnce({
      status: 'deployment-required',
      resolver: RESOLVER,
    })

    await expect(
      setupControlledResolver({
        name: 'leon.eth',
        signer,
        ownerAddress: OWNER,
        publicClient,
        chainId: CHAIN_ID,
        ...snapshots,
      }),
    ).rejects.toBeInstanceOf(OwnedResolverNotReadyError)

    expect(startTransaction).not.toHaveBeenCalled()
    expect(writeRecords).not.toHaveBeenCalled()
  })

  it('rechecks resolver authority before the final transaction', async () => {
    findExisting.mockResolvedValue(RESOLVER)
    checkSetResolverAccess
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)

    await expect(
      setupControlledResolver({
        name: 'leon.eth',
        signer,
        ownerAddress: OWNER,
        publicClient,
        chainId: CHAIN_ID,
        ...snapshots,
      }),
    ).rejects.toBeInstanceOf(ResolverChangeNotAuthorizedError)

    expect(writeRecords).toHaveBeenCalledOnce()
    expect(startTransaction).not.toHaveBeenCalled()
  })

  it('stops before the first transaction when the access preflight is unavailable', async () => {
    findExisting.mockResolvedValue(RESOLVER)
    checkSetResolverAccess.mockRejectedValue(new Error('rpc unavailable'))

    await expect(
      setupControlledResolver({
        name: 'leon.eth',
        signer,
        ownerAddress: OWNER,
        publicClient,
        chainId: CHAIN_ID,
        ...snapshots,
      }),
    ).rejects.toThrow('rpc unavailable')

    expect(startTransaction).not.toHaveBeenCalled()
    expect(writeRecords).not.toHaveBeenCalled()
  })

  it('surfaces a resolver transaction failure', async () => {
    findExisting.mockResolvedValue(RESOLVER)
    vi.mocked(waitForTransaction).mockRejectedValueOnce(
      new Error('execution reverted: Unauthorized'),
    )

    await expect(
      setupControlledResolver({
        name: 'leon.eth',
        signer,
        ownerAddress: OWNER,
        publicClient,
        chainId: CHAIN_ID,
        ...snapshots,
      }),
    ).rejects.toThrow('execution reverted: Unauthorized')
  })

  it("points a subname's resolver from its parent registry", async () => {
    const PARENT_REGISTRY =
      '0x4444444444444444444444444444444444444444' as Address
    locateRegistry.mockResolvedValue({
      label: 'sub',
      registryAddress: PARENT_REGISTRY,
    })

    await expect(
      setupControlledResolver({
        name: 'sub.leon.eth',
        signer,
        ownerAddress: OWNER,
        publicClient,
        chainId: CHAIN_ID,
        ...snapshots,
      }),
    ).resolves.toBe(RESOLVER)

    expect(locateRegistry).toHaveBeenCalledWith('sub.leon.eth', publicClient)
    expect(buildSetResolverCall).toHaveBeenCalledWith({
      label: 'sub',
      registryAddress: PARENT_REGISTRY,
      newResolver: RESOLVER,
    })
  })

  it('qualifies a bare label with .eth', async () => {
    await setupControlledResolver({
      name: 'leon',
      signer,
      ownerAddress: OWNER,
      publicClient,
      chainId: CHAIN_ID,
      ...snapshots,
    })

    expect(locateRegistry).toHaveBeenCalledWith('leon.eth', publicClient)
  })

  it('leaves a name that already carries a TLD alone', async () => {
    // An imported DNS name reached here as `jobintime.xyz.eth`, which no
    // registry holds, so the setup failed naming a name never typed.
    locateRegistry.mockRejectedValue(
      new NameRegistryNotFoundError('jobintime.xyz'),
    )

    await expect(
      setupControlledResolver({
        name: 'jobintime.xyz',
        signer,
        ownerAddress: OWNER,
        publicClient,
        chainId: CHAIN_ID,
        ...snapshots,
      }),
    ).rejects.toBeInstanceOf(NameRegistryNotFoundError)

    expect(locateRegistry).toHaveBeenCalledWith('jobintime.xyz', publicClient)
    expect(startTransaction).not.toHaveBeenCalled()
  })

  it('fails before any on-chain work when no registry holds the name', async () => {
    locateRegistry.mockRejectedValue(new Error('No V2 registry holds x.eth'))

    await expect(
      setupControlledResolver({
        name: 'x.eth',
        signer,
        ownerAddress: OWNER,
        publicClient,
        chainId: CHAIN_ID,
        ...snapshots,
      }),
    ).rejects.toThrow(/no v2 registry/i)

    expect(startTransaction).not.toHaveBeenCalled()
    expect(findExisting).not.toHaveBeenCalled()
  })
})
