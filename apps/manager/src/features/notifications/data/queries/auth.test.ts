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
  {
    onWalletRequestChange,
    wallet = vi.fn(async (_args: { method: string }) => `0x${'ab'.repeat(65)}`),
  }: {
    readonly onWalletRequestChange?: (isOpen: boolean) => void
    readonly wallet?: ReturnType<
      typeof vi.fn<(args: { method: string }) => Promise<string>>
    >
  } = {},
) => {
  api.nonce.mockResolvedValue({
    ok: true,
    json: async () => ({ nonce: 'abcdefgh12345678', redemptionToken: 'token' }),
  })
  api.login.mockResolvedValue({
    ok: true,
    json: async () => ({ token: 'jwt' }),
  })
  const walletClient = createWalletClient({
    account: ACCOUNT,
    chain: mainnet,
    transport: custom({ request: wallet }),
  })
  const result = new MutationObserver(
    new QueryClient(),
    signInBackendMutation,
  ).mutate({ walletClient, ensureChain, onWalletRequestChange })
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

  it('reports the wallet open only while the sign-in message waits for a signature', async () => {
    const onWalletRequestChange = vi.fn<(isOpen: boolean) => void>()
    const wallet = vi.fn(async (_args: { method: string }) => {
      expect(onWalletRequestChange.mock.calls).toEqual([[true]])
      return `0x${'ab'.repeat(65)}`
    })

    await signIn(undefined, { onWalletRequestChange, wallet }).result

    expect(api.nonce.mock.invocationCallOrder[0]).toBeLessThan(
      onWalletRequestChange.mock.invocationCallOrder[0] ?? 0,
    )
    expect(onWalletRequestChange.mock.calls).toEqual([[true], [false]])
    expect(backendAuthStore.get().context.authKey).toBe('jwt')
  })

  it('never reports the wallet open when the nonce request fails', async () => {
    const onWalletRequestChange = vi.fn<(isOpen: boolean) => void>()
    const { result } = signIn(undefined, { onWalletRequestChange })
    api.nonce.mockResolvedValue({
      ok: false,
      statusText: 'Bad Gateway',
      json: async () => ({ error: 'down' }),
    })

    await expect(result).rejects.toThrow(/nonce/)
    expect(onWalletRequestChange).not.toHaveBeenCalled()
  })

  it('reports the wallet closed when the user rejects the signature', async () => {
    const onWalletRequestChange = vi.fn<(isOpen: boolean) => void>()
    const wallet = vi.fn(async (_args: { method: string }): Promise<string> => {
      throw new Error('User rejected the request')
    })

    await expect(
      signIn(undefined, { onWalletRequestChange, wallet }).result,
    ).rejects.toThrow(/rejected/)
    expect(onWalletRequestChange.mock.calls).toEqual([[true], [false]])
    expect(api.login).not.toHaveBeenCalled()
  })
})
