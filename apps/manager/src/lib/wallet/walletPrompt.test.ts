import { createWalletClient, custom, numberToHex } from 'viem'
import { sepolia } from 'viem/chains'
import { describe, expect, it, vi } from 'vitest'
import {
  reportWalletPrompt,
  trackWalletPrompts,
  walletPromptStore,
} from './walletPrompt'

const ACCOUNT = '0x1111111111111111111111111111111111111111'

const setup = (
  answer: (method: string) => Promise<unknown> = async (method) =>
    method === 'eth_chainId' ? numberToHex(sepolia.id) : `0x${'ab'.repeat(65)}`,
) => {
  const onChange = vi.fn<(isOpen: boolean) => void>()
  const forwarded = vi.fn(async ({ method }: { method: string }) => {
    return answer(method)
  })
  const raw = createWalletClient({
    account: ACCOUNT,
    chain: sepolia,
    transport: custom({ request: forwarded }),
  })
  return { client: trackWalletPrompts(raw, onChange), onChange, forwarded }
}

describe('trackWalletPrompts', () => {
  it('reports the wallet open only while it holds a signature request', async () => {
    const { client, onChange } = setup(async (method) => {
      if (method === 'personal_sign') {
        expect(onChange.mock.calls).toEqual([[true]])
      }
      return `0x${'ab'.repeat(65)}`
    })

    await client.signMessage({ message: 'hello' })

    expect(onChange.mock.calls).toEqual([[true], [false]])
  })

  it('reports the wallet closed when the user rejects', async () => {
    const { client, onChange } = setup(async () => {
      throw Object.assign(new Error('User rejected the request.'), {
        code: 4001,
      })
    })

    await expect(client.signMessage({ message: 'hello' })).rejects.toThrow()
    expect(onChange.mock.calls).toEqual([[true], [false]])
  })

  it('does not report reads such as the chain id', async () => {
    const { client, onChange, forwarded } = setup()

    await client.getChainId()

    expect(forwarded).toHaveBeenCalledOnce()
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('walletPromptStore', () => {
  it('stays open until every open request is answered', () => {
    reportWalletPrompt(true)
    reportWalletPrompt(true)
    reportWalletPrompt(false)
    expect(walletPromptStore.get().context.open).toBe(1)

    reportWalletPrompt(false)
    reportWalletPrompt(false)
    expect(walletPromptStore.get().context.open).toBe(0)
  })
})
