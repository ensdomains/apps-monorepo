import type { PermissionRow } from '@ens-apps/indexer/bigname'
import { err, ok } from 'neverthrow'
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
  getVerifiedProxyImplementation,
  isVerifiedPermissionedResolver,
  type PermissionedResolverChain,
  selectContractsHoldingRoles,
  selectIndexedRootResolvers,
  UnknownGrantResourceError,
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

describe('selectContractsHoldingRoles', () => {
  const REQUIRED = 0b1010n
  const A = getAddress('0xa111111111111111111111111111111111111111')
  const B = getAddress('0xb222222222222222222222222222222222222222')
  const log = (address: Address, newRoleBitmap: bigint) => ({
    address,
    args: { newRoleBitmap },
  })

  it.each([
    ['nothing for no logs', [], []],
    ['a contract granting every required role', [log(A, REQUIRED)], [A]],
    ['a contract granting more than required', [log(A, 0b1111n)], [A]],
    ['not a contract granting only some', [log(A, 0b1000n)], []],
    [
      'not a contract whose roles were later revoked',
      [log(A, REQUIRED), log(B, REQUIRED), log(A, 0n)],
      [B],
    ],
    [
      'a contract whose roles were granted again after a revoke',
      [log(A, REQUIRED), log(A, 0n), log(A, REQUIRED)],
      [A],
    ],
    [
      'each contract once, most recently changed first',
      [log(A, REQUIRED), log(B, REQUIRED), log(A, REQUIRED)],
      [A, B],
    ],
    [
      'one checksummed contract across address casing',
      [log(A, 0n), log(A.toLowerCase() as Address, REQUIRED)],
      [A],
    ],
  ])('lists %s', (_, logs, expected) => {
    expect(selectContractsHoldingRoles(logs, REQUIRED)).toEqual(expected)
  })
})

describe('selectIndexedRootResolvers', () => {
  const CHAIN = 1
  const REQUIRED = 1n << 128n
  const A = getAddress('0xa111111111111111111111111111111111111111')
  const B = getAddress('0xb222222222222222222222222222222222222222')
  const SCOPED = '18446744073709551617'
  const row = (
    resolver: Address,
    overrides: Partial<PermissionRow> = {},
  ): PermissionRow => ({
    address: '0x173e184a4cabe64778f7662d756d042ea6767fd6',
    grant_scope: {
      kind: 'resolver',
      detail: { resolver: { chain_id: CHAIN, address: resolver } },
    },
    powers: ['set_addr', 'admin_set_addr'],
    eac_resource: '0',
    ...overrides,
  })
  const select = (rows: readonly PermissionRow[]) =>
    selectIndexedRootResolvers(rows, CHAIN, REQUIRED)

  it.each([
    ['a resolver whose root grant holds the required roles', [row(A)], [A]],
    [
      'not a resolver whose root grant lacks them',
      [row(A, { powers: ['set_addr'] })],
      [],
    ],
    // bigname omits `record_resource` on an admin-only scoped grant, so only the resource tells it from root.
    [
      'not a resolver holding them on a setter argument only',
      [row(A, { eac_resource: SCOPED })],
      [],
    ],
    [
      'a resolver with a root grant, whatever its scoped grants hold, in either row order',
      [
        row(A, { eac_resource: SCOPED, powers: ['set_text'] }),
        row(A),
        row(B),
        row(B, { eac_resource: SCOPED, powers: ['set_text'] }),
      ],
      [A, B],
    ],
    [
      'not a resolver whose root grant lacks them though a scoped grant holds them',
      [row(A, { powers: ['set_addr'] }), row(A, { eac_resource: SCOPED })],
      [],
    ],
    ['resolvers by address, not by row order', [row(B), row(A)], [A, B]],
    [
      'not a resolver on another chain',
      [
        row(A, {
          grant_scope: {
            kind: 'resolver',
            detail: { resolver: { chain_id: 10, address: A } },
          },
        }),
      ],
      [],
    ],
    [
      'not a registry',
      [
        row(A, {
          grant_scope: {
            kind: 'root',
            detail: { registry: { chain_id: CHAIN, address: A } },
          },
        }),
      ],
      [],
    ],
    // An ENSv1 resolver's control power has no EAC resource and none of these roles.
    [
      'past a row with none of the resolver roles and no resource',
      [
        row(A),
        row(B, { powers: ['resolver_control'], eac_resource: undefined }),
      ],
      [A],
    ],
  ])('lists %s', (_, rows, expected) => {
    expect(select(rows)).toEqual(ok(expected))
  })

  it('refuses to answer when a grant of these roles states no resource', () => {
    expect(select([row(A), row(B, { eac_resource: undefined })])).toEqual(
      err(new UnknownGrantResourceError({ resolver: B })),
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
