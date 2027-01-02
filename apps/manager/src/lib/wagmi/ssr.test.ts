import { encodeFunctionResult, multicall3Abi, toHex } from 'viem'
import { getChainId } from 'viem/actions'
import { afterEach, expect, it, vi } from 'vitest'
import { checkRealNameAvailability } from '@/features/shared/service/nameChainContractService'
import {
  getReadClient,
  publicClient,
  sepoliaWithEns,
  wagmiConfig,
} from '../wagmi'
import { safeGetClient } from './helpers'

afterEach(() => vi.unstubAllGlobals())

it('reuses the existing batched clients in the browser', () => {
  expect(getReadClient()).toBe(publicClient)
  expect(safeGetClient().unwrapOr(null)).toBe(
    wagmiConfig.getClient({ chainId: sepoliaWithEns.id }),
  )
})

it.each(['registration', 'renewal'])(
  'keeps concurrent SSR %s reads in separate HTTP requests',
  async (route) => {
    vi.stubGlobal('window', undefined)
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      const replies = (Array.isArray(body) ? body : [body]).map(
        ({ id, method }: { id: number; method: string }) => ({
          jsonrpc: '2.0',
          id,
          result:
            method === 'eth_chainId'
              ? '0xaa36a7'
              : encodeFunctionResult({
                  abi: multicall3Abi,
                  functionName: 'aggregate3',
                  result: [
                    { success: true, returnData: toHex(1n, { size: 32 }) },
                  ],
                }),
        }),
      )
      return Response.json(Array.isArray(body) ? replies : replies[0])
    })
    vi.stubGlobal('fetch', fetch)

    if (route === 'registration') {
      const results = await Promise.all(
        ['alpha.eth', 'bravo.eth'].map((name) =>
          checkRealNameAvailability(name),
        ),
      )
      expect(results.map((result) => result.isOk())).toEqual([true, true])
      expect(fetch).toHaveBeenCalledTimes(4)
    } else {
      const ids = await Promise.all(
        [safeGetClient(), safeGetClient()].map((result) =>
          result.match(getChainId, (error) => Promise.reject(error)),
        ),
      )
      expect(ids).toEqual([11155111, 11155111])
      expect(fetch).toHaveBeenCalledTimes(2)
    }
  },
)
