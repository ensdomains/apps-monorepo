import { QueryClient } from '@tanstack/react-query'
import { createWalletClient, custom } from 'viem'
import { sepolia } from 'viem/chains'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  nonce: vi.fn(),
  login: vi.fn(),
  signMessage: vi.fn(),
  signIn: vi.fn(),
}))

vi.mock('@/utils/backend-client', () => ({
  backendClient: {
    auth: {
      nonce: { $post: mocks.nonce },
      login: { $post: mocks.login },
    },
  },
  backendAuthStore: { trigger: { signIn: mocks.signIn } },
  getSiweDomain: () => 'app.ens.domains',
  getSiweUri: () => 'https://app.ens.domains',
}))
vi.mock('viem/actions', () => ({ signMessage: mocks.signMessage }))

import { signInBackendMutation } from './auth'

const ADDRESS = '0x1111111111111111111111111111111111111111'
// signMessage is mocked, so the transport is never asked anything.
const walletClient = createWalletClient({
  account: ADDRESS,
  chain: sepolia,
  transport: custom({ request: async () => null }),
})

const signIn = (onWalletRequestChange: (isOpen: boolean) => void) => {
  const { mutationFn } = signInBackendMutation
  if (!mutationFn) throw new Error('mutationFn missing')
  return mutationFn(
    { walletClient, onWalletRequestChange },
    { client: new QueryClient(), meta: undefined, mutationKey: undefined },
  )
}

describe('signInBackendMutation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.nonce.mockResolvedValue({
      ok: true,
      json: async () => ({ nonce: 'abcdefgh12345678', redemptionToken: 't' }),
    })
    mocks.login.mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'jwt' }),
    })
  })

  it('reports the wallet open only while the sign-in message waits for a signature', async () => {
    const onWalletRequestChange = vi.fn<(isOpen: boolean) => void>()
    mocks.signMessage.mockImplementation(async () => {
      expect(onWalletRequestChange.mock.calls).toEqual([[true]])
      return '0xsigned'
    })

    await signIn(onWalletRequestChange)

    expect(mocks.nonce.mock.invocationCallOrder[0]).toBeLessThan(
      onWalletRequestChange.mock.invocationCallOrder[0] ?? 0,
    )
    expect(onWalletRequestChange.mock.calls).toEqual([[true], [false]])
    expect(mocks.signIn).toHaveBeenCalledOnce()
  })

  it('never reports the wallet open when the nonce request fails', async () => {
    const onWalletRequestChange = vi.fn<(isOpen: boolean) => void>()
    mocks.nonce.mockResolvedValue({
      ok: false,
      statusText: 'Bad Gateway',
      json: async () => ({ error: 'down' }),
    })

    await expect(signIn(onWalletRequestChange)).rejects.toThrow(/nonce/)
    expect(onWalletRequestChange).not.toHaveBeenCalled()
  })

  it('reports the wallet closed when the user rejects the signature', async () => {
    const onWalletRequestChange = vi.fn<(isOpen: boolean) => void>()
    mocks.signMessage.mockRejectedValue(new Error('User rejected the request'))

    await expect(signIn(onWalletRequestChange)).rejects.toThrow(/rejected/)
    expect(onWalletRequestChange.mock.calls).toEqual([[true], [false]])
    expect(mocks.login).not.toHaveBeenCalled()
  })
})
