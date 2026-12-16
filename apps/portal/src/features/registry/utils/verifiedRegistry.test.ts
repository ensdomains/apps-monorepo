import { match } from 'ts-pattern'
import {
  type Address,
  createClient,
  custom,
  encodeAbiParameters,
  getAddress,
  parseAbiParameters,
  RpcRequestError,
} from 'viem'
import { mainnet } from 'viem/chains'
import { describe, expect, it } from 'vitest'
import {
  isApprovedRegistryImplementation,
  isVerifiedUserRegistry,
  settledVerification,
  type VerifiedRegistryChain,
} from './verifiedRegistry'

const USER_REGISTRY_IMPL = getAddress(
  '0x3269b830b61b3186dc6d2f57cab118e2fbc3e2df',
)
const USER_REGISTRY_FACTORY = getAddress(
  '0x6b9bcaad92b05ed24d3e01950048b73e8633053f',
)
const REGISTRY = getAddress('0x4d6cac0e735c04303c4e9d828eadfe5c77bbf87d')

type Answer = 'approved' | 'other' | 'revert' | 'transport'

const run = (answer: Answer) => {
  const calledFactories: Address[] = []
  const chain = {
    ...mainnet,
    contracts: {
      ...mainnet.contracts,
      ensUserRegistryImpl: { address: USER_REGISTRY_IMPL },
      ensUserRegistryFactory: { address: USER_REGISTRY_FACTORY },
    },
  } satisfies VerifiedRegistryChain
  const client = createClient({
    chain,
    transport: custom(
      {
        request: async ({ method, params }) => {
          if (method !== 'eth_call') throw new Error(`unexpected ${method}`)
          const [request] = params as [{ to: Address }]
          calledFactories.push(getAddress(request.to))
          return match(answer)
            .with('approved', () =>
              encodeAbiParameters(parseAbiParameters('address'), [
                USER_REGISTRY_IMPL,
              ]),
            )
            .with('other', () =>
              encodeAbiParameters(parseAbiParameters('address'), [
                '0xdeaddeaddeaddeaddeaddeaddeaddeaddeaddead',
              ]),
            )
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
            .exhaustive()
        },
      },
      { retryCount: 0 },
    ),
  })
  return {
    calledFactories,
    verified: isVerifiedUserRegistry({ client, address: REGISTRY }),
  }
}

describe('isVerifiedUserRegistry', () => {
  it('accepts a registry the user-registry factory vouches for on the approved implementation', async () => {
    const { verified, calledFactories } = run('approved')
    await expect(verified).resolves.toBe(true)
    expect(calledFactories).toEqual([USER_REGISTRY_FACTORY])
  })

  it.each<[string, Answer]>([
    ['runs another implementation', 'other'],
    ['is not from the factory, or not a proxy at all', 'revert'],
  ])('rejects a registry that %s', async (_, answer) => {
    await expect(run(answer).verified).resolves.toBe(false)
  })

  it('surfaces a failed read instead of answering', async () => {
    await expect(run('transport').verified).rejects.toThrow('fetch failed')
  })
})

describe('isApprovedRegistryImplementation', () => {
  it.each<[string, Address | null, boolean]>([
    ['the factory vouches for nothing', null, false],
    ['it is the approved implementation', USER_REGISTRY_IMPL, true],
    [
      'it is another implementation',
      getAddress('0xdeaddeaddeaddeaddeaddeaddeaddeaddeaddead'),
      false,
    ],
  ])('when %s', (_, implementation, expected) => {
    expect(
      isApprovedRegistryImplementation(implementation, USER_REGISTRY_IMPL),
    ).toBe(expected)
  })
})

describe('settledVerification', () => {
  it.each<[string, boolean, boolean, boolean | undefined]>([
    ['a settled answer', false, false, true],
    ['a refetch in flight', true, false, undefined],
    ['a failed refetch', false, true, undefined],
  ])('for %s', (_, isFetching, isError, expected) => {
    expect(settledVerification({ data: true, isFetching, isError })).toBe(
      expected,
    )
  })
})
