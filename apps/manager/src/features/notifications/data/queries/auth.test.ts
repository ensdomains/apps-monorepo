import { MutationObserver, QueryClient } from '@tanstack/react-query'
import { createWalletClient, custom } from 'viem'
import { mainnet } from 'viem/chains'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { backendAuthStore } from '@/utils/backend-client'
import { signInBackendMutation } from './auth'

const api = vi.hoisted(() => ({ nonce: vi.fn(), login: vi.fn() }))

vi.mock('@/utils/backend-client', async (original) => ({
  ...(await original<typeof import('@/utils/backend-client')>()),
  backendClient: {
    auth: {
      nonce: { $post: api.nonce },
      login: { $post: api.login },
    },
  },
}))

const ACCOUNT = '0x1111111111111111111111111111111111111111'

const signIn = (
  ensureChain = vi.fn(async (_chainId: number): Promise<void> => {}),
) => {
  api.nonce.mockResolvedValue({
    ok: true,
    json: async () => ({ nonce: 'abcdefgh12345678', redemptionToken: 'token' }),
  })
  api.login.mockResolvedValue({
    ok: true,
    json: async () => ({ token: 'jwt' }),
  })
  const wallet = vi.fn(
    async (_args: { method: string }) => `0x${'ab'.repeat(65)}`,
  )
  const walletClient = createWalletClient({
    account: ACCOUNT,
    chain: mainnet,
    transport: custom({ request: wallet }),
  })
  const result = new MutationObserver(
    new QueryClient(),
    signInBackendMutation,
  ).mutate({ walletClient, ensureChain })
  return { result, wallet, ensureChain }
}

describe('signInBackendMutation', () => {
  afterEach(() => {
    backendAuthStore.trigger.signOut()
    vi.clearAllMocks()
  })

  it('moves the wallet to the app chain before it signs', async () => {
    const { result, wallet, ensureChain } = signIn()
    await result
    expect(ensureChain).toHaveBeenCalledExactlyOnceWith(mainnet.id)
    expect(ensureChain).toHaveBeenCalledBefore(wallet)
    expect(wallet.mock.calls.map(([{ method }]) => method)).toEqual([
      'personal_sign',
    ])
  })

  it('signs nothing when the wallet does not move', async () => {
    const { result, wallet } = signIn(
      vi.fn(async () => {
        throw new Error('User rejected the request.')
      }),
    )
    await expect(result).rejects.toThrow('User rejected the request.')
    expect(wallet).not.toHaveBeenCalled()
    expect(api.login).not.toHaveBeenCalled()
  })
})
