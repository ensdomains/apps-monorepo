import {
  computeResolverAddress,
  computeResolverSalt,
} from '@ens-apps/smart-account'
import { ensL1Contracts, extendChainWithEns } from '@ensdomains/ensjs/chain'
import { publicResolverMultiAddrSnippet } from '@ensdomains/ensjs-abi/v1/publicResolver'
import {
  permissionedResolverHasRootRolesSnippet,
  permissionedResolverResolveSnippet,
  permissionedResolverSetAddressSnippet,
} from '@ensdomains/ensjs-abi/v2/permissionedResolver'
import type { Address, Hex, PublicClient, WalletClient } from 'viem'
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  pad,
  toEventSelector,
} from 'viem'
import { sepolia } from 'viem/chains'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { VERIFIABLE_FACTORY_ABI } from '../../contracts/abis/VerifiableFactory.abi'
import type { EOASigner } from '../../types/signer.types'
import type { EoaTransactionRequest } from '../../types/transaction.types'
import {
  checkResolverDeploymentActor,
  computeDedicatedResolverAddress,
  readEthAddressActor,
  resolveResolverDeploymentActor,
  submitEthAddressActor,
  submitResolverDeploymentActor,
} from './registration.actors'

const mocks = vi.hoisted(() => ({
  startTransaction: vi.fn(
    (
      _intent: { readonly request: EoaTransactionRequest },
      _signer: unknown,
      _options: { readonly id?: string },
    ) => 'tx-1',
  ),
  waitForTransactionReceiptById: vi.fn(),
}))

vi.mock('../../providers/transactionManager', () => ({
  transactionManager: {
    startTransaction: mocks.startTransaction,
  },
}))

vi.mock('../../helpers/transaction-status.helpers', () => ({
  waitForTransactionReceiptById: mocks.waitForTransactionReceiptById,
}))

const WALLET = '0x1111111111111111111111111111111111111111' as Address
const OTHER_WALLET = '0x2222222222222222222222222222222222222222' as Address
const CONTRACTS = ensL1Contracts[sepolia.id]
const signer = {
  type: 'eoa',
  walletClient: { account: { address: WALLET } } as WalletClient,
} satisfies EOASigner

const publicClientWithCode = (code: string | undefined) => {
  const getCode = vi.fn(async () => code)
  return {
    getCode,
    publicClient: {
      chain: extendChainWithEns(sepolia),
      getCode,
    } as unknown as PublicClient,
  }
}

/** A client where `deployed` resolvers have code and `hasRootRoles` answers `hasRoles`, recording each code read. */
const walletResolvers = ({
  deployed,
  hasRoles,
}: {
  readonly deployed: readonly Address[]
  readonly hasRoles: boolean
}) => {
  const codeReads: Address[] = []
  const publicClient = createPublicClient({
    chain: extendChainWithEns(sepolia),
    transport: custom({
      request: async ({ method, params }) => {
        if (method === 'eth_getCode') {
          const [address] = params as readonly [Address]
          codeReads.push(address)
          return deployed.includes(address) ? '0x6080' : '0x'
        }
        if (method === 'eth_call') {
          return encodeFunctionResult({
            abi: permissionedResolverHasRootRolesSnippet,
            functionName: 'hasRootRoles',
            result: hasRoles,
          })
        }
        throw new Error(`unexpected ${method}`)
      },
    }),
  })
  return { codeReads, publicClient }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('computeDedicatedResolverAddress', () => {
  it("lands on the same address as manager's resolver for that account", () => {
    expect(
      computeDedicatedResolverAddress({
        chainId: sepolia.id,
        deployer: WALLET,
        owner: WALLET,
      }),
    ).toBe(computeResolverAddress({ chainId: sepolia.id, hca: WALLET }))
  })

  it('gives each wallet its own resolver', () => {
    expect(
      computeDedicatedResolverAddress({
        chainId: sepolia.id,
        deployer: WALLET,
        owner: WALLET,
      }),
    ).not.toBe(
      computeDedicatedResolverAddress({
        chainId: sepolia.id,
        deployer: OTHER_WALLET,
        owner: OTHER_WALLET,
      }),
    )
  })
})

describe('checkResolverDeploymentActor', () => {
  const expected = computeDedicatedResolverAddress({
    chainId: sepolia.id,
    deployer: WALLET,
    owner: WALLET,
  })

  it('reports the resolver as deployed when it has code', async () => {
    // The wallet still holds its roles there.
    const { codeReads, publicClient } = walletResolvers({
      deployed: [expected],
      hasRoles: true,
    })

    const result = await checkResolverDeploymentActor({
      owner: WALLET,
      signer,
      publicClient,
    })

    expect(result._unsafeUnwrap()).toEqual({
      resolverAddress: expected,
      deployed: true,
      nonce: 0n,
    })
    expect(codeReads[0]).toBe(expected)
  })

  it('reports the resolver as missing when it has no code', async () => {
    const { publicClient } = publicClientWithCode(undefined)

    const result = await checkResolverDeploymentActor({
      owner: WALLET,
      signer,
      publicClient,
    })

    expect(result._unsafeUnwrap()).toEqual({
      resolverAddress: expected,
      deployed: false,
      nonce: 0n,
    })
  })

  // WEB-1649: a wallet can remove its own roles on its resolver, and every
  // later registration used to land there anyway, on a resolver it can't write.
  it('moves a wallet whose resolver lost its roles to a fresh one', async () => {
    const atNonce = (nonce: bigint) =>
      computeDedicatedResolverAddress({
        chainId: sepolia.id,
        deployer: WALLET,
        owner: WALLET,
        nonce,
      })
    // The wallet stripped its own roles on its nonce-0 resolver.
    const { publicClient } = walletResolvers({
      deployed: [atNonce(0n)],
      hasRoles: false,
    })

    const result = await checkResolverDeploymentActor({
      owner: WALLET,
      signer,
      publicClient,
    })

    expect(result._unsafeUnwrap()).toEqual({
      resolverAddress: atNonce(1n),
      deployed: false,
      nonce: 1n,
    })
  })

  it('fails when the code read fails', async () => {
    const publicClient = {
      chain: extendChainWithEns(sepolia),
      getCode: vi.fn(async () => {
        throw new Error('rpc down')
      }),
    } as unknown as PublicClient

    const result = await checkResolverDeploymentActor({
      owner: WALLET,
      signer,
      publicClient,
    })

    expect(result._unsafeUnwrapErr().message).toMatch(/rpc down/)
  })
})

describe('submitResolverDeploymentActor', () => {
  it("deploys with the owner's fixed salt", async () => {
    const { publicClient } = publicClientWithCode(undefined)

    const result = await submitResolverDeploymentActor({
      name: 'leon',
      owner: WALLET,
      signer,
      publicClient,
    })

    const salt = computeResolverSalt(WALLET)
    expect(result._unsafeUnwrap()).toEqual({ txId: 'tx-1', salt })

    const [intent] = mocks.startTransaction.mock.calls.at(-1) as unknown as [
      { request: EoaTransactionRequest },
    ]
    expect(intent.request.to).toBe(CONTRACTS.ensVerifiableFactory.address)
    const { functionName, args } = decodeFunctionData({
      abi: VERIFIABLE_FACTORY_ABI,
      data: intent.request.data,
    })
    expect(functionName).toBe('deployProxy')
    expect(args?.[0]).toBe(CONTRACTS.ensPermissionedResolverImpl.address)
    expect(args?.[1]).toBe(salt)
  })
})

describe('resolveResolverDeploymentActor', () => {
  const WRAPPER = '0x3333333333333333333333333333333333333333' as const
  const RESOLVER = '0x4444444444444444444444444444444444444444' as const
  const OTHER_RESOLVER = '0x5555555555555555555555555555555555555555' as const

  const proxyDeployedLog = (emitter: Address, proxyAddress: Address) => ({
    address: emitter,
    topics: [
      toEventSelector('ProxyDeployed(address,address,uint256,address)'),
      pad(WALLET),
      pad(proxyAddress),
    ],
    data: encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'address' }],
      [1n, CONTRACTS.ensPermissionedResolverImpl.address],
    ),
  })

  it('reads the resolver the factory deployed, not a wrapper log', async () => {
    // Anyone can carry a signed Safe transaction, so the wrapper that does
    // may announce its own proxy first.
    mocks.waitForTransactionReceiptById.mockResolvedValue({
      logs: [
        proxyDeployedLog(WRAPPER, OTHER_RESOLVER),
        proxyDeployedLog(CONTRACTS.ensVerifiableFactory.address, RESOLVER),
      ],
    })

    const result = await resolveResolverDeploymentActor({
      txId: 'tx-deploy',
      chainId: sepolia.id,
    })

    expect(result._unsafeUnwrap()).toEqual({ resolverAddress: RESOLVER })
  })

  it('refuses a receipt in which the factory announced two proxies', async () => {
    mocks.waitForTransactionReceiptById.mockResolvedValue({
      logs: [
        proxyDeployedLog(CONTRACTS.ensVerifiableFactory.address, RESOLVER),
        proxyDeployedLog(
          CONTRACTS.ensVerifiableFactory.address,
          OTHER_RESOLVER,
        ),
      ],
    })

    const result = await resolveResolverDeploymentActor({
      txId: 'tx-deploy',
      chainId: sepolia.id,
    })

    expect(result._unsafeUnwrapErr().message).toMatch(
      /Expected one ProxyDeployed log/,
    )
  })
})

describe('submitEthAddressActor', () => {
  it("points the name at its owner on the wallet's resolver", async () => {
    const { publicClient } = publicClientWithCode(undefined)
    const resolverAddress = computeDedicatedResolverAddress({
      chainId: sepolia.id,
      deployer: WALLET,
      owner: WALLET,
    })

    const result = await submitEthAddressActor({
      name: 'leon.eth',
      owner: WALLET,
      resolverAddress,
      signer,
      publicClient,
      id: 'tx-eth',
    })

    expect(result._unsafeUnwrap()).toBe('tx-1')
    const lastCall = mocks.startTransaction.mock.lastCall
    expect(lastCall?.[2].id).toBe('tx-eth')
    expect(lastCall?.[0].request.to).toBe(resolverAddress)
    const { functionName, args } = decodeFunctionData({
      abi: permissionedResolverSetAddressSnippet,
      data: lastCall?.[0].request.data ?? '0x',
    })
    expect(functionName).toBe('setAddress')
    // DNS wire format of leon.eth, ETH's coin type, the owner.
    expect(args).toEqual(['0x046c656f6e0365746800', 60n, WALLET])
  })
})

describe('readEthAddressActor', () => {
  const RESOLVER = '0xcccc000000000000000000000000000000000003' as Address

  /** A client whose resolver answers `addr(60)` with `stored`, recording each call. */
  const resolverHolding = (stored: Hex) => {
    const calls: { to: Address; data: Hex }[] = []
    const publicClient = createPublicClient({
      chain: sepolia,
      transport: custom({
        request: async ({ method, params }) => {
          if (method !== 'eth_call') throw new Error(`unexpected ${method}`)
          const [call] = params as readonly [{ to: Address; data: Hex }]
          calls.push(call)
          return encodeFunctionResult({
            abi: permissionedResolverResolveSnippet,
            functionName: 'resolve',
            result: encodeFunctionResult({
              abi: publicResolverMultiAddrSnippet,
              functionName: 'addr',
              result: stored,
            }),
          })
        },
      }),
    })
    return { calls, publicClient }
  }

  it.each([
    ['points at the owner', WALLET, true],
    ['points elsewhere', OTHER_WALLET, false],
    ['is unset', '0x', false],
  ] as const)('reads whether the record %s', async (_, stored, isSet) => {
    const { calls, publicClient } = resolverHolding(stored)

    const result = await readEthAddressActor({
      name: 'leon.eth',
      owner: WALLET,
      resolverAddress: RESOLVER,
      publicClient,
    })

    expect(result._unsafeUnwrap()).toBe(isSet)
    const [call] = calls
    expect(call?.to.toLowerCase()).toBe(RESOLVER)
    const { args } = decodeFunctionData({
      abi: permissionedResolverResolveSnippet,
      data: call?.data ?? '0x',
    })
    // Through ENSIP-10 `resolve`, for leon.eth's DNS wire format.
    expect(args?.[0]).toBe('0x046c656f6e0365746800')
  })
})
