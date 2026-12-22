import { encodeSetEthAddressCall } from '@ens-apps/transaction-manager'
import { ok } from 'neverthrow'
import {
  type Address,
  createClient,
  custom,
  encodeErrorResult,
  type Hex,
  parseAbi,
  RpcRequestError,
} from 'viem'
import { sepolia } from 'viem/chains'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const RESOLVER = '0x8fade66b79cc9f707ab26799354482eb93a5b7dd' as Address
const ACCOUNT = '0x1111111111111111111111111111111111111111' as Address

const ethCall =
  vi.fn<
    (request: {
      readonly from?: Address
      readonly to: Address
      readonly data?: Hex
    }) => Promise<Hex>
  >()
const gateway = vi.fn(async (): Promise<Hex> => {
  throw new Error('gateway.test is unreachable')
})

vi.mock('@/lib/wagmi/helpers', () => ({
  safeGetClient: () =>
    ok(
      createClient({
        chain: sepolia,
        ccipRead: { request: gateway },
        transport: custom(
          {
            request: async ({ method, params }) => {
              if (method === 'eth_call') return ethCall(params[0])
              throw new Error(`unexpected ${method}`)
            },
          },
          { retryCount: 0 },
        ),
      }),
    ),
}))

const {
  getCanSetEthAddressOnResolver,
  getCanSetEthAddressOnResolverQueryOptions,
} = await import('./getCanSetEthAddressOnResolver')

const revertWith = (data: Hex = '0x') =>
  Promise.reject(
    new RpcRequestError({
      body: {},
      error: { code: 3, message: 'execution reverted', data },
      url: 'http://rpc.test',
    }),
  )

const offchainLookup = () =>
  revertWith(
    encodeErrorResult({
      abi: parseAbi([
        'error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)',
      ]),
      errorName: 'OffchainLookup',
      args: [
        RESOLVER,
        ['https://gateway.test/{sender}/{data}.json'],
        '0x',
        '0x00000000',
        '0x',
      ],
    }),
  )

const probe = () =>
  getCanSetEthAddressOnResolver({
    resolverAddress: RESOLVER,
    name: 'alice.eth',
    account: ACCOUNT,
  })

describe('getCanSetEthAddressOnResolver', () => {
  beforeEach(() => vi.clearAllMocks())

  it('dry-runs the exact setAddress call registration makes, from the wallet', async () => {
    ethCall.mockResolvedValue('0x')

    expect((await probe())._unsafeUnwrap()).toBe(true)
    expect(ethCall).toHaveBeenCalledTimes(1)
    expect(ethCall).toHaveBeenCalledWith(
      expect.objectContaining({
        from: ACCOUNT,
        to: RESOLVER,
        data: encodeSetEthAddressCall({
          name: 'alice.eth',
          owner: ACCOUNT,
          resolverAddress: RESOLVER,
        }).data,
      }),
    )
  })

  it('dry-runs a mixed-case name as its normalized form, the name the hash is taken over', async () => {
    ethCall.mockResolvedValue('0x')

    const result = await getCanSetEthAddressOnResolver({
      resolverAddress: RESOLVER,
      name: 'Alice.eth',
      account: ACCOUNT,
    })

    expect(result.isOk() && result.value).toBe(true)
    expect(ethCall).toHaveBeenCalledWith(
      expect.objectContaining({
        data: encodeSetEthAddressCall({
          name: 'alice.eth',
          owner: ACCOUNT,
          resolverAddress: RESOLVER,
        }).data,
      }),
    )
  })

  it('caches a mixed-case name under its normalized key', () => {
    const key = (name: string) =>
      getCanSetEthAddressOnResolverQueryOptions({
        resolverAddress: RESOLVER,
        name,
        account: ACCOUNT,
      }).queryKey

    expect(key('Alice.eth')).toEqual(key('alice.eth'))
  })

  it('refuses a name ENS cannot normalize without making the call', async () => {
    const result = await getCanSetEthAddressOnResolver({
      resolverAddress: RESOLVER,
      name: 'al ice.eth',
      account: ACCOUNT,
    })

    expect(result.isErr()).toBe(true)
    expect(ethCall).not.toHaveBeenCalled()
  })

  // A wallet that may only edit text records passes the record editor's probe,
  // but registration would pay for the name and then fail here.
  it('reads a revert on setAddress as not allowed', async () => {
    ethCall.mockImplementation(() => revertWith())

    expect((await probe())._unsafeUnwrap()).toBe(false)
  })

  it('reads an OffchainLookup answer as a refusal without a gateway request', async () => {
    ethCall.mockImplementation(offchainLookup)

    expect((await probe())._unsafeUnwrap()).toBe(false)
    expect(gateway).not.toHaveBeenCalled()
  })

  it('fails rather than answering when the call never reached the resolver', async () => {
    ethCall.mockRejectedValue(new Error('network down'))

    expect((await probe())._unsafeUnwrapErr()._tag).toBe(
      'CanSetEthAddressOnResolverError',
    )
  })
})
