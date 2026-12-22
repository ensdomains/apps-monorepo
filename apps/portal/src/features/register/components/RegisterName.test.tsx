import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { type Address, getAddress } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import type { ResolverOverview } from '@/features/resolver/hooks/useResolverOverview'
import { getResolverOverviewQueryOptions } from '@/features/resolver/hooks/useResolverOverview'
import { encodeResolverRoleBitmap } from '@/lib/roles/resolverRoles'
import { createTestQueryClient, TEST_ACCOUNTS } from '@/test-utils'
import { RegisterName } from './RegisterName'

const wallet = TEST_ACCOUNTS.alice
const WALLET_RESOLVER: Address = getAddress(
  '0x00000000000000000000000000000000000000aa',
)
const PASTED: Address = getAddress('0x00000000000000000000000000000000000000bb')

vi.mock('wagmi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useConnection: () => ({ isConnected: true, address: wallet }),
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useBlocker: () => undefined,
  Link: ({ children }: { readonly children: ReactNode }) => (
    <a href="/">{children}</a>
  ),
}))
vi.mock('@/features/profile/hooks/useNameAvailability', () => ({
  getNameAvailabilityQueryOptions: (params: object) => ({
    queryKey: ['name-availability', params],
    queryFn: async () => ({ isAvailable: true }),
  }),
}))
// The run has not started, so the page reads the wallet's own resolver, deployed.
vi.mock('@/features/register/hooks/useRegistrationTransactions', () => ({
  useRegistrationTransactions: () => ({
    transactions: [],
    isRegistering: false,
    hasActiveRun: false,
    isSuccess: false,
    walletResolverAddress: WALLET_RESOLVER,
    walletResolverCode: { status: 'success', isDeployed: true },
  }),
}))
vi.mock('@/features/register/hooks/useRegistrationResolverChoice', () => ({
  useRegistrationResolverChoice: vi.fn(),
}))
vi.mock('@/features/register/hooks/useRegistrationResume', () => ({
  useRegistrationResume: () => ({ status: 'none' }),
}))
vi.mock('@/features/register/hooks/useRegistrationFlowView', () => ({
  useRegistrationFlowView: () => undefined,
}))
vi.mock('@/features/register/hooks/useRegistrationSuccessRedirect', () => ({
  useRegistrationSuccessRedirect: () => undefined,
}))
vi.mock('@/features/transaction-manager/hooks/useTransactionModal', () => ({
  useTransactionModal: () => ({ openModal: () => undefined }),
}))
vi.mock('@/features/transaction-manager/components/TransactionModal', () => ({
  TransactionModal: () => null,
}))
vi.mock('@/features/wallet/ConnectModalProvider', () => ({
  useConnectModal: () => ({ openConnectModal: () => undefined }),
}))
vi.mock('@/hooks/usePreventUnload', () => ({
  usePreventUnload: () => undefined,
}))
vi.mock('./RegisterNameSummary', () => ({
  RegisterNameCheckoutSummary: () => null,
}))
vi.mock('./RegisterNameForm', () => ({ RegisterNameForm: () => null }))
vi.mock('./PaymentTokenSection', () => ({ PaymentTokenSection: () => null }))
vi.mock('@/features/roles/components/RoleAccountBadge', () => ({
  RoleAccountBadge: ({ account }: { readonly account: string }) => (
    <span>{account}</span>
  ),
}))

const { useRegistrationResolverChoice } = await import(
  '@/features/register/hooks/useRegistrationResolverChoice'
)

/** Only the wallet holds a role on its own resolver. */
const walletOnlyOverview: ResolverOverview = {
  address: WALLET_RESOLVER,
  nodeCount: 0,
  nodeCountIsLowerBound: false,
  mirrorRegistry: null,
  linkCount: 0,
  linksStatus: 'full',
  rolesStatus: 'full',
  roleHolderCount: 1,
  links: [],
  namedResources: [],
  roles: [
    {
      account: wallet,
      resource: '0',
      roleBitmap: encodeResolverRoleBitmap(['ROLE_SET_TEXT']).toString(),
      blockNumber: 1,
      transactionHash: null,
      timestamp: null,
      name: null,
    },
  ],
  events: [],
  eventsHasMore: false,
}

type Choice = ReturnType<typeof useRegistrationResolverChoice>

const renderPage = (choice: Choice) => {
  vi.mocked(useRegistrationResolverChoice).mockReturnValue(choice)
  const client = createTestQueryClient()
  client.setDefaultOptions({ queries: { staleTime: Number.POSITIVE_INFINITY } })
  client.setQueryData(
    getResolverOverviewQueryOptions({ address: WALLET_RESOLVER }).queryKey,
    walletOnlyOverview,
  )
  return render(
    <QueryClientProvider client={client}>
      <RegisterName name="leon.eth" />
    </QueryClientProvider>,
  )
}

/** The page's resolver choice, with only what a case varies given. */
const choiceWith = (
  overrides: Pick<
    Choice,
    'draft' | 'outcome' | 'resolverChoice' | 'runResolverChoice'
  >,
): Choice => ({
  setDraft: vi.fn(),
  defaultResolver: { address: WALLET_RESOLVER, source: 'wallet' },
  otherResolvers: [],
  otherResolversStatus: 'success',
  confirmResolverChoice: vi.fn(),
  ...overrides,
})

describe('RegisterName resolver notice', () => {
  it('describes no resolver while a pasted one is still being checked', async () => {
    renderPage(
      choiceWith({
        draft: { kind: 'paste', input: PASTED },
        outcome: { kind: 'blocked', problem: 'checking' },
        resolverChoice: undefined,
        runResolverChoice: undefined,
      }),
    )

    expect(
      await screen.findByLabelText('Resolver for leon.eth'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Only you hold permissions/)).toBeNull()
    expect(screen.queryByText(/will use the resolver/)).toBeNull()
  })

  it('describes the chosen resolver once the choice is resolved', async () => {
    renderPage(
      choiceWith({
        draft: { kind: 'default' },
        outcome: {
          kind: 'ready',
          selection: { kind: 'resolver', address: WALLET_RESOLVER },
        },
        resolverChoice: { kind: 'wallet' },
        runResolverChoice: { kind: 'wallet' },
      }),
    )

    expect(
      await screen.findByText('Only you hold permissions on this resolver'),
    ).toBeInTheDocument()
  })
})
