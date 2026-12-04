import { ok, okAsync } from 'neverthrow'
import type { Address, CallParameters, PublicClient } from 'viem'
import {
  ContractFunctionExecutionError,
  createClient,
  custom,
  ExecutionRevertedError,
  encodeErrorResult,
  parseAbi,
  RpcRequestError,
  toFunctionSelector,
  zeroAddress,
} from 'viem'
import { call } from 'viem/actions'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasV2NameEntry, readNameResolver } from './changeResolver'
import { getProfileEthAddressSnapshot } from './profileEthAddress'

const RESOLVER = '0x3333333333333333333333333333333333333333' as Address
const OWNER = '0x1111111111111111111111111111111111111111' as Address
const V1_RESOLVER = '0x4444444444444444444444444444444444444444' as Address
const V2_RESOLVER = '0x5555555555555555555555555555555555555555' as Address
const FALLBACK_RESOLVER =
  '0x6666666666666666666666666666666666666666' as Address

const client = vi.hoisted(() => ({
  multicall: vi.fn(),
  call: vi.fn(),
  getCode: vi.fn(async () => '0x6000'),
  readContract: vi.fn(),
  request: vi.fn(),
}))

const realCall = vi.hoisted(() => ({ enabled: false }))

vi.mock('@/lib/wagmi', () => ({ publicClient: client }))
// Route the standalone action to the mocked method unless a case opts into viem's real call.
vi.mock('viem/actions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('viem/actions')>()
  return {
    ...actual,
    call: vi.fn((c: PublicClient, args: CallParameters) =>
      realCall.enabled ? actual.call(c, args) : c.call(args),
    ),
  }
})
vi.mock('./changeResolver', () => ({
  resolveNameRegistry: vi.fn(async () => ({
    label: 'leon',
    registryAddress: RESOLVER,
  })),
  readNameResolver: vi.fn(
    async () => '0x0000000000000000000000000000000000000000',
  ),
  hasV2NameEntry: vi.fn(async () => false),
  NameRegistryNotFoundError: class extends Error {},
}))

vi.mock('./profileEthAddress', async () => {
  const { okAsync } = await import('neverthrow')
  return {
    getProfileEthAddressSnapshot: vi.fn(() =>
      okAsync({ resolverAddress: RESOLVER, ethAddress: null }),
    ),
  }
})

const { getResolverWriteState } = await import('./resolverWriteAccess')

const supportsNameSetters = (supported: boolean) =>
  client.multicall.mockResolvedValue([{ status: 'success', result: supported }])

const probedSelector = () => {
  const call = client.call.mock.calls[0]
  if (!call) throw new Error('expected the resolver to be probed via call')
  return (call[0] as { data: string }).data.slice(0, 10)
}

beforeEach(() => {
  vi.mocked(hasV2NameEntry).mockResolvedValue(false)
  vi.mocked(readNameResolver).mockResolvedValue(zeroAddress)
  client.multicall.mockReset()
  client.call.mockReset()
  client.readContract.mockReset()
  client.readContract.mockResolvedValue(zeroAddress)
  client.request.mockReset()
  realCall.enabled = false
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const offchainLookupRevert = encodeErrorResult({
  abi: parseAbi([
    'error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)',
  ]),
  errorName: 'OffchainLookup',
  args: [
    RESOLVER,
    ['https://gateway.example/{sender}/{data}.json'],
    '0x',
    '0x00000000',
    '0x',
  ],
})

describe('getResolverWriteState', () => {
  // The probe must dry-run the same calldata the write sends; otherwise a
  // resolver passes the check and the save reverts.
  it('probes a PermissionedResolver with the name-based setter', async () => {
    supportsNameSetters(true)
    client.call.mockResolvedValue({ data: '0x' })

    const result = await getResolverWriteState('leon.eth', OWNER)

    expect(result._unsafeUnwrap().canWrite).toBe(true)
    expect(client.call).toHaveBeenCalledWith(
      expect.objectContaining({ account: OWNER, to: RESOLVER }),
    )
    expect(probedSelector()).toBe(
      toFunctionSelector('setAddress(bytes,uint256,bytes)'),
    )
  })

  it('probes a public or legacy resolver with the node-based setter', async () => {
    supportsNameSetters(false)
    client.call.mockResolvedValue({ data: '0x' })

    const result = await getResolverWriteState('leon.eth', OWNER)

    expect(result._unsafeUnwrap().canWrite).toBe(true)
    expect(probedSelector()).toBe(
      toFunctionSelector('setAddr(bytes32,uint256,bytes)'),
    )
  })

  it('reports no access when the dry run reverts', async () => {
    supportsNameSetters(false)
    client.call.mockRejectedValue(
      new ContractFunctionExecutionError(new ExecutionRevertedError(), {
        abi: [],
        functionName: 'setAddr',
      }),
    )

    const result = await getResolverWriteState('leon.eth', OWNER)

    expect(result._unsafeUnwrap().canWrite).toBe(false)
  })

  it('reports no access without contacting the gateway of a resolver that answers with an offchain lookup', async () => {
    supportsNameSetters(false)
    realCall.enabled = true
    // The shared client follows offchain lookups, as the production client does.
    const ccipClient = createClient({
      transport: custom({ request: client.request }, { retryCount: 0 }),
    })
    client.call.mockImplementation((args: CallParameters) =>
      call(ccipClient, args),
    )
    // The callback after a gateway answer succeeds, so a followed lookup ends instead of looping.
    client.request.mockResolvedValue('0x')
    client.request.mockRejectedValueOnce(
      new RpcRequestError({
        body: {},
        url: 'http://rpc.test',
        error: {
          code: 3,
          message: 'execution reverted',
          data: offchainLookupRevert,
        },
      }),
    )
    const fetch = vi.fn(async () => Response.json({ data: '0x' }))
    vi.stubGlobal('fetch', fetch)

    const result = await getResolverWriteState('leon.eth', OWNER)

    expect(fetch).not.toHaveBeenCalled()
    expect(result).toEqual(ok({ resolverAddress: RESOLVER, canWrite: false }))
  })

  it('surfaces a non-revert failure instead of reporting no access', async () => {
    supportsNameSetters(true)
    client.call.mockRejectedValue(new Error('rpc down'))

    const result = await getResolverWriteState('leon.eth', OWNER)

    expect(result.isErr()).toBe(true)
  })
  it('reports no resolver as not writable with no address', async () => {
    vi.mocked(getProfileEthAddressSnapshot).mockReturnValueOnce(
      okAsync({ resolverAddress: undefined, ethAddress: undefined }),
    )

    const result = await getResolverWriteState('pookie.eth', OWNER)

    expect(result._unsafeUnwrap()).toEqual({
      resolverAddress: undefined,
      canWrite: false,
    })
    expect(client.call).not.toHaveBeenCalled()
  })

  it('reports the resolver address alongside a successful probe', async () => {
    client.multicall.mockResolvedValue([{ status: 'success', result: false }])
    client.call.mockResolvedValue({ data: '0x' })

    const result = await getResolverWriteState('pookie.eth', OWNER)

    expect(result._unsafeUnwrap()).toEqual({
      resolverAddress: RESOLVER,
      canWrite: true,
    })
  })

  it.each([
    { case: 'ENSv1 subname', isRegisteredInV2: false, expected: V1_RESOLVER },
    {
      case: 'ENSv1 .eth name the v2 registry falls back for',
      isRegisteredInV2: false,
      v2Resolver: FALLBACK_RESOLVER,
      expected: V1_RESOLVER,
    },
    {
      case: 'registered ENSv2 name',
      isRegisteredInV2: true,
      v2Resolver: V2_RESOLVER,
      expected: V2_RESOLVER,
    },
  ])(
    'probes the resolver that holds the records of an $case',
    async ({ isRegisteredInV2, v2Resolver, expected }) => {
      vi.mocked(hasV2NameEntry).mockResolvedValue(isRegisteredInV2)
      if (v2Resolver) vi.mocked(readNameResolver).mockResolvedValue(v2Resolver)
      client.readContract.mockResolvedValue(V1_RESOLVER)
      supportsNameSetters(false)
      client.call.mockResolvedValue({ data: '0x' })

      const result = await getResolverWriteState('2.testname1234.eth', OWNER)

      expect(result._unsafeUnwrap()).toEqual({
        resolverAddress: expected,
        canWrite: true,
      })
      expect(client.call).toHaveBeenCalledWith(
        expect.objectContaining({ to: expected }),
      )
    },
  )

  it('keeps a name resolution cannot reach unwritable despite an ENSv1 registry resolver', async () => {
    client.readContract.mockResolvedValue(V1_RESOLVER)
    vi.mocked(getProfileEthAddressSnapshot).mockReturnValueOnce(
      okAsync({ resolverAddress: undefined, ethAddress: undefined }),
    )

    const result = await getResolverWriteState('1.qa-ens.eth', OWNER)

    expect(result._unsafeUnwrap().canWrite).toBe(false)
    expect(client.call).not.toHaveBeenCalled()
  })
})
