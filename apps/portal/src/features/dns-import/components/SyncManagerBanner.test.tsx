import { TransactionManagerProvider } from '@ens-apps/transaction-manager'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createPublicClient, custom } from 'viem'
import { mainnet } from 'viem/chains'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  closeTransactionModal,
  openTransactionModal,
} from '@/features/transaction-manager/hooks/useTransactionModal'
import { createTestQueryClient, createTestWrapper } from '@/test-utils'
import { isResolverKept } from '../helpers/oldResolver'

const REGISTRAR = '0x1111111111111111111111111111111111111111' as const
const OWNER = '0x5eb3Bc0a489C5A8288765d2336659EbCA68FCd00' as const
const OLD_RESOLVER = '0x2222222222222222222222222222222222222222' as const
const CALL = { to: REGISTRAR, data: '0x' } as const

vi.mock('@/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config')>()),
  dnsRegistrarV2: '0x1111111111111111111111111111111111111111',
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
}))
vi.mock('wagmi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useConfig: () => ({}),
  useConnection: () => ({ address: OWNER }),
  usePublicClient: () => undefined,
  useReadContract: () => ({ data: true }),
}))
vi.mock('../queries/getDnsClaim', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../queries/getDnsClaim')>()),
  getDnsClaimQueryOptions: () => ({
    queryKey: ['test-dns-claim'],
    queryFn: () => ({
      call: CALL,
      managerSync: CALL,
      oldResolver: { address: OLD_RESOLVER, replace: CALL },
    }),
  }),
}))

const { SyncManagerBanner } = await import('./SyncManagerBanner')

const publicClient = createPublicClient({
  chain: mainnet,
  transport: custom({ request: () => Promise.reject(new Error('offline')) }),
})

const renderBanner = () =>
  render(
    <TransactionManagerProvider publicClient={publicClient}>
      <SyncManagerBanner name="example.xyz" />
    </TransactionManagerProvider>,
    { wrapper: createTestWrapper(createTestQueryClient()) },
  )

beforeEach(() => localStorage.clear())
afterEach(() => {
  cleanup()
  closeTransactionModal()
})

it('stays out of a dialog that another flow opens', async () => {
  renderBanner()
  await screen.findByRole('radio', { name: /^Keep it/ })

  openTransactionModal()

  await expect(
    screen.findByRole('dialog', undefined, { timeout: 300 }),
  ).rejects.toThrow()
})

it('does not record "keep" before the import is done', async () => {
  const user = userEvent.setup()
  renderBanner()
  await user.click(await screen.findByRole('radio', { name: /^Keep it/ }))
  const start = screen.getByRole('button', { name: 'Import again' })
  await waitFor(() => expect(start).toBeEnabled())
  await user.click(start)

  await screen.findByRole('dialog')
  expect(isResolverKept('example.xyz', OLD_RESOLVER)).toBe(false)
})
