import { match } from 'ts-pattern'
import {
  type Address,
  createClient,
  custom,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  type Hex,
  parseAbi,
  parseAbiParameters,
  RpcRequestError,
} from 'viem'
import { mainnet } from 'viem/chains'
import { describe, expect, it } from 'vitest'
import {
  classifyFactoryAnswers,
  decodeImplementationAddress,
  filterPermissionedResolverAddresses,
  getVerifiedProxyImplementation,
  isVerifiedPermissionedResolver,
  type PermissionedResolverChain,
  type ProxyDeployedLog,
} from './permissionedResolver'

describe('decodeImplementationAddress', () => {
  it('returns null for null/undefined input', () => {
    expect(decodeImplementationAddress(null)).toBeNull()
    expect(decodeImplementationAddress(undefined)).toBeNull()
  })

  it('returns null for empty hex', () => {
    expect(decodeImplementationAddress('0x')).toBeNull()
  })

  it('returns null for zero-padded storage', () => {
    expect(
      decodeImplementationAddress(
        '0x0000000000000000000000000000000000000000000000000000000000000000',
      ),
    ).toBeNull()
  })

  it('decodes a valid address from 32-byte storage slot', () => {
    const address = '0x1234567890abcdef1234567890abcdef12345678'
    const storageValue = `0x000000000000000000000000${address.slice(2)}` as Hex

    const result = decodeImplementationAddress(storageValue)
    expect(result?.toLowerCase()).toBe(address.toLowerCase())
  })

  it('returns null for invalid address data', () => {
    expect(decodeImplementationAddress('0xinvalid' as Hex)).toBeNull()
  })
})

describe('filterPermissionedResolverAddresses', () => {
  const expectedImpl = '0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' as Address

  it('returns empty array for empty logs', () => {
    expect(filterPermissionedResolverAddresses([], expectedImpl)).toEqual([])
  })

  it('filters logs by implementation address', () => {
    const logs: ProxyDeployedLog[] = [
      {
        args: {
          implementation: expectedImpl,
          proxyAddress: '0x1111111111111111111111111111111111111111' as Address,
        },
      },
      {
        args: {
          implementation:
            '0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB' as Address,
          proxyAddress: '0x2222222222222222222222222222222222222222' as Address,
        },
      },
    ]

    const result = filterPermissionedResolverAddresses(logs, expectedImpl)
    expect(result).toHaveLength(1)
    expect(result[0]?.toLowerCase()).toBe(
      '0x1111111111111111111111111111111111111111',
    )
  })

  it('deduplicates addresses (case-insensitive)', () => {
    const proxy = '0x1111111111111111111111111111111111111111' as Address
    const logs: ProxyDeployedLog[] = [
      { args: { implementation: expectedImpl, proxyAddress: proxy } },
      { args: { implementation: expectedImpl, proxyAddress: proxy } },
    ]

    const result = filterPermissionedResolverAddresses(logs, expectedImpl)
    expect(result).toHaveLength(1)
  })

  it('returns addresses in reverse log order (most recent first)', () => {
    const logs: ProxyDeployedLog[] = [
      {
        args: {
          implementation: expectedImpl,
          proxyAddress: '0x1111111111111111111111111111111111111111' as Address,
        },
      },
      {
        args: {
          implementation: expectedImpl,
          proxyAddress: '0x2222222222222222222222222222222222222222' as Address,
        },
      },
    ]

    const result = filterPermissionedResolverAddresses(logs, expectedImpl)
    expect(result).toHaveLength(2)
    expect(result[0]?.toLowerCase()).toBe(
      '0x2222222222222222222222222222222222222222',
    )
    expect(result[1]?.toLowerCase()).toBe(
      '0x1111111111111111111111111111111111111111',
    )
  })
})

describe('getVerifiedProxyImplementation', () => {
  const FACTORY = '0xda70306c98e97ece36f997a21368e53298572991'
  const PROXY = '0x907ccb4f76ea54976c8a857ee7fbab2624058f56'
  const IMPLEMENTATION = '0x115eb53f0c60696633855f90b138178fb40b2b2c'

  const clientAnswering = (
    respond: (calldata: Hex) => Promise<Hex>,
    onCall?: (request: { to: Address; data: Hex }) => void,
  ) =>
    createClient({
      transport: custom({
        request: async ({ method, params }) => {
          if (method !== 'eth_call') throw new Error(`unexpected ${method}`)
          const [request] = params as [{ to: Address; data: Hex }]
          onCall?.(request)
          return respond(request.data)
        },
      }),
    })

  // The deployed factory answers with the implementation the proxy currently
  // delegates to, not a boolean.
  it('returns the implementation the factory reports', async () => {
    let seen: { to: Address; data: Hex } | undefined
    const client = clientAnswering(
      async () =>
        encodeAbiParameters(parseAbiParameters('address'), [IMPLEMENTATION]),
      (request) => {
        seen = request
      },
    )

    await expect(
      getVerifiedProxyImplementation({
        client,
        factoryAddress: FACTORY,
        proxyAddress: PROXY,
      }),
    ).resolves.toBe(getAddress(IMPLEMENTATION))
    expect(seen?.to).toBe(FACTORY)
    expect(seen?.data).toBe(
      encodeFunctionData({
        abi: parseAbi([
          'function verifyContract(address proxy) view returns (address)',
        ]),
        args: [PROXY],
      }),
    )
  })

  // The factory reverts for a proxy it did not deploy, which is an answer.
  it('treats a reverted verification as no implementation', async () => {
    const client = clientAnswering(async () => {
      throw new RpcRequestError({
        body: {},
        error: {
          code: 3,
          message: 'execution reverted',
          // ProxyNotFromFactory(address)
          data: `0x4c87e2b6${'0'.repeat(64)}`,
        },
        url: 'http://localhost',
      })
    })

    await expect(
      getVerifiedProxyImplementation({
        client,
        factoryAddress: FACTORY,
        proxyAddress: PROXY,
      }),
    ).resolves.toBeNull()
  })

  // Guards the whole point of isRevert: a mutation making it always true would
  // otherwise pass, putting back the behaviour where a blip costs a genuine
  // proxy its badge.
  it('surfaces a transport failure instead of answering', async () => {
    const client = clientAnswering(async () => {
      throw new Error('fetch failed')
    })

    await expect(
      getVerifiedProxyImplementation({
        client,
        factoryAddress: FACTORY,
        proxyAddress: PROXY,
      }),
    ).rejects.toThrow()
  })
})

describe('classifyFactoryAnswers', () => {
  const IMPLEMENTATION = getAddress(
    '0x565b0f456a04ac9b48758190e90030623cff57c5',
  )
  const vouches = (
    value: Address | null,
  ): PromiseSettledResult<Address | null> => ({ status: 'fulfilled', value })
  const fails: PromiseSettledResult<Address | null> = {
    status: 'rejected',
    reason: new Error('fetch failed'),
  }

  it.each<[string, PromiseSettledResult<Address | null>[], string]>([
    [
      'either factory vouches',
      [vouches(null), vouches(IMPLEMENTATION)],
      'verified',
    ],
    [
      'one vouches while the other read fails',
      [fails, vouches(IMPLEMENTATION)],
      'verified',
    ],
    ['neither factory vouches', [vouches(null), vouches(null)], 'unverified'],
    [
      'a factory vouches for another implementation',
      [
        vouches(getAddress('0xdeaddeaddeaddeaddeaddeaddeaddeaddeaddead')),
        vouches(null),
      ],
      'unverified',
    ],
    ['no factory vouches and a read fails', [vouches(null), fails], 'failed'],
  ])('%s', (_, answers, kind) => {
    expect(
      classifyFactoryAnswers(answers, IMPLEMENTATION.toLowerCase()).kind,
    ).toBe(kind)
  })
})

describe('isVerifiedPermissionedResolver', () => {
  const IMPLEMENTATION = getAddress(
    '0x565b0f456a04ac9b48758190e90030623cff57c5',
  )
  const VERIFIABLE_FACTORY = getAddress(
    '0x77510ba162dfea3d8989e3f0928a691b345730d2',
  )
  const USER_REGISTRY_FACTORY = getAddress(
    '0x6b9bcaad92b05ed24d3e01950048b73e8633053f',
  )
  const PROXY = getAddress('0x4d6cac0e735c04303c4e9d828eadfe5c77bbf87d')

  type Answer = 'implementation' | 'revert' | 'transport'

  const word = (address: Address) =>
    encodeAbiParameters(parseAbiParameters('address'), [address])

  const run = ({
    verifiableFactory,
    userRegistryFactory,
    userRegistryFactoryAddress = USER_REGISTRY_FACTORY,
  }: {
    readonly verifiableFactory: Answer
    readonly userRegistryFactory: Answer
    readonly userRegistryFactoryAddress?: Address
  }) => {
    const factoryCalls: Address[] = []
    const answers = new Map<string, Answer>([
      [userRegistryFactoryAddress.toLowerCase(), userRegistryFactory],
      [VERIFIABLE_FACTORY.toLowerCase(), verifiableFactory],
    ])
    const chain = {
      ...mainnet,
      contracts: {
        ...mainnet.contracts,
        ensPermissionedResolverImpl: { address: IMPLEMENTATION },
        ensVerifiableFactory: { address: VERIFIABLE_FACTORY },
        ensUserRegistryFactory: { address: userRegistryFactoryAddress },
      },
    } satisfies PermissionedResolverChain
    const client = createClient({
      chain,
      transport: custom(
        {
          request: async ({ method, params }) => {
            if (method === 'eth_getStorageAt') return word(IMPLEMENTATION)
            if (method !== 'eth_call') throw new Error(`unexpected ${method}`)
            const [request] = params as [{ to: Address }]
            factoryCalls.push(getAddress(request.to))
            return match(answers.get(request.to.toLowerCase()))
              .with('implementation', () => word(IMPLEMENTATION))
              .with('transport', () => {
                throw new Error('fetch failed')
              })
              .with('revert', () => {
                throw new RpcRequestError({
                  body: {},
                  error: {
                    code: 3,
                    message: 'execution reverted',
                    // VerificationFailed(address)
                    data: `0x4c87e2b6${'0'.repeat(64)}`,
                  },
                  url: 'http://localhost',
                })
              })
              .with(undefined, () => {
                throw new Error(`unexpected factory ${request.to}`)
              })
              .exhaustive()
          },
        },
        { retryCount: 0 },
      ),
    })
    return {
      factoryCalls,
      verified: isVerifiedPermissionedResolver({ client, address: PROXY }),
    }
  }

  it.each<[string, Answer, Answer]>([
    ['the VerifiableFactory', 'implementation', 'revert'],
    ['the UserRegistry factory', 'revert', 'implementation'],
  ])(
    'accepts a proxy vouched for by %s',
    async (_, verifiableFactory, userRegistryFactory) => {
      await expect(
        run({ verifiableFactory, userRegistryFactory }).verified,
      ).resolves.toBe(true)
    },
  )

  it('surfaces a failed read when no factory vouches for the proxy', async () => {
    await expect(
      run({ verifiableFactory: 'revert', userRegistryFactory: 'transport' })
        .verified,
    ).rejects.toThrow('fetch failed')
  })

  it('asks a factory once when both names point at it', async () => {
    const { verified, factoryCalls } = run({
      verifiableFactory: 'implementation',
      userRegistryFactory: 'implementation',
      userRegistryFactoryAddress: VERIFIABLE_FACTORY,
    })
    await expect(verified).resolves.toBe(true)
    expect(factoryCalls).toEqual([VERIFIABLE_FACTORY])
  })
})
