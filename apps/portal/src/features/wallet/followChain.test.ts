import {
  createWalletClient,
  custom,
  numberToHex,
  UserRejectedRequestError,
} from 'viem'
import { mainnet } from 'viem/chains'
import { describe, expect, it, vi } from 'vitest'
import { followChain } from './followChain'

const ACCOUNT = '0x1111111111111111111111111111111111111111'

const setup = () => {
  const forwarded = vi.fn(async ({ method }: { method: string }) =>
    method === 'eth_chainId' ? numberToHex(mainnet.id) : '0x',
  )
  const raw = createWalletClient({
    account: ACCOUNT,
    transport: custom({ request: forwarded }),
  })
  const ensureChain = vi.fn(async (_chainId: number) => {})
  return {
    client: followChain(raw, mainnet, ensureChain),
    ensureChain,
    forwarded,
  }
}

describe('followChain', () => {
  it('moves the wallet to its chain before a transaction', async () => {
    const { client, ensureChain, forwarded } = setup()
    await client.sendTransaction({ to: ACCOUNT, value: 0n })
    expect(ensureChain.mock.calls).toEqual([[mainnet.id], [mainnet.id]])
    expect(ensureChain).toHaveBeenCalledBefore(forwarded)
    expect(forwarded.mock.calls.map(([{ method }]) => method)).toEqual([
      'eth_chainId',
      'eth_sendTransaction',
    ])
  })

  it('moves the wallet to its chain before a call bundle', async () => {
    const { client, ensureChain, forwarded } = setup()
    await client.request({
      method: 'wallet_sendCalls',
      params: [{ chainId: numberToHex(mainnet.id), calls: [] }],
    } as never)
    expect(ensureChain.mock.calls).toEqual([[mainnet.id]])
    expect(ensureChain).toHaveBeenCalledBefore(forwarded)
  })

  it('passes signatures straight through', async () => {
    const { client, ensureChain, forwarded } = setup()
    await client.signMessage({ message: 'hello' })
    expect(ensureChain).not.toHaveBeenCalled()
    expect(forwarded).toHaveBeenCalledOnce()
  })

  it('surfaces a declined switch as a rejection and sends nothing', async () => {
    const { client, ensureChain, forwarded } = setup()
    ensureChain.mockRejectedValueOnce(
      new UserRejectedRequestError(new Error('User rejected the request.')),
    )
    await expect(
      client.request({ method: 'eth_sendTransaction', params: [{}] } as never),
    ).rejects.toBeInstanceOf(UserRejectedRequestError)
    expect(forwarded).not.toHaveBeenCalled()
  })
})
