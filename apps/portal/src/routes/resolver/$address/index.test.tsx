import { computeDedicatedResolverAddress } from '@ens-apps/transaction-manager'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { Address } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeDefaultResolver } from '@/features/resolver/defaultResolver/defaultResolver'
import { useIsPermissionedResolver } from '@/features/resolver/hooks/useIsPermissionedResolver'
import {
  getResolverOverviewQueryOptions,
  type ResolverOverview,
} from '@/features/resolver/hooks/useResolverOverview'
import { encodeResolverRoleBitmap } from '@/lib/roles/resolverRoles'
import { ensChain } from '@/lib/wagmi'
import { createTestQueryClient, TEST_ACCOUNTS } from '@/test-utils'

const wallet = TEST_ACCOUNTS.alice
const walletResolver = computeDedicatedResolverAddress({
  chainId: ensChain.id,
  deployer: wallet,
  owner: wallet,
})
const OTHER: Address = '0x00000000000000000000000000000000000000Aa'
const route = vi.hoisted(() => ({ address: '' }))

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useParams: () => route,
  }),
}))
vi.mock('wagmi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useConnection: () => ({ address: wallet }),
}))
vi.mock('@/features/resolver/hooks/useIsPermissionedResolver', () => ({
  useIsPermissionedResolver: vi.fn(() => ({ data: true })),
}))
vi.mock('@/hooks/useSupportsInterfaces', () => ({
  useSupportsInterfaces: () => ({ data: [], isLoading: false }),
}))
vi.mock('@/components/ContractOverview', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ContractOverview')>()),
  ContractCounterCard: ({ children }: { readonly children: ReactNode }) => (
    <div>{children}</div>
  ),
}))
vi.mock('@/components/EntityBadge', () => ({
  EntityBadge: ({ children }: { readonly children: ReactNode }) => (
    <span>{children}</span>
  ),
}))
vi.mock('@/features/roles/components/RoleAccountBadge', () => ({
  RoleAccountBadge: ({ account }: { readonly account: string }) => (
    <span>{account}</span>
  ),
}))

const { Route } = await import('./index')
const ResolverPage = Route.options.component
if (!ResolverPage) throw new Error('Resolver route must have a component')

const overview = (address: string): ResolverOverview => ({
  address,
  nodeCount: 1,
  nodeCountIsLowerBound: false,
  mirrorRegistry: null,
  linkCount: 0,
  linksStatus: 'full',
  rolesStatus: 'full',
  roleHolderCount: 2,
  links: [],
  namedResources: [],
  roles: [wallet, TEST_ACCOUNTS.bob].map((account) => ({
    account,
    resource: '0',
    roleBitmap: encodeResolverRoleBitmap(['ROLE_SET_TEXT']).toString(),
    blockNumber: 1,
    transactionHash: null,
    timestamp: null,
    name: null,
  })),
  events: [],
  eventsHasMore: false,
})

const renderPage = (
  address: Address,
  data: ResolverOverview | null = overview(address),
) => {
  route.address = address
  const client = createTestQueryClient()
  client.setQueryData(
    getResolverOverviewQueryOptions({ address }).queryKey,
    data,
  )
  return render(
    <QueryClientProvider client={client}>
      <ResolverPage />
    </QueryClientProvider>,
  )
}

const DEFAULT_STATUS = /New names you register use this resolver by default/

afterEach(() => localStorage.clear())

describe('resolver page', () => {
  it('lists who holds which permissions on the names it serves', () => {
    renderPage(OTHER)

    expect(
      screen.getByText(
        'These addresses can edit the records of every name on this resolver',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText(TEST_ACCOUNTS.bob)).toBeInTheDocument()
  })

  it.each([
    ['a resolver that is not permissioned', { data: false }],
    ['a resolver whose type is still being read', { data: undefined }],
  ])('shows no permission list on %s', (_, read) => {
    vi.mocked(useIsPermissionedResolver).mockReturnValueOnce(
      read as ReturnType<typeof useIsPermissionedResolver>,
    )
    renderPage(OTHER)

    expect(screen.queryByText(/permissions/i)).toBeNull()
    expect(
      screen.queryByRole('list', { name: 'Permission holders' }),
    ).toBeNull()
  })

  it('says the permissions are unavailable for a permissioned resolver the indexer does not know', () => {
    renderPage(OTHER, null)

    expect(
      screen.getByText('Resolver permissions unavailable'),
    ).toBeInTheDocument()
  })

  it("calls the wallet's own resolver its default while no other is saved", () => {
    renderPage(walletResolver)

    expect(screen.getByText(DEFAULT_STATUS)).toBeInTheDocument()
  })

  it('does not call another resolver the default', () => {
    renderPage(OTHER)

    expect(screen.queryByText(DEFAULT_STATUS)).toBeNull()
  })

  it('follows the saved default once it changes', () => {
    renderPage(OTHER)
    expect(screen.queryByText(DEFAULT_STATUS)).toBeNull()

    act(() => {
      writeDefaultResolver(localStorage, ensChain.id, wallet, OTHER)
      window.dispatchEvent(new StorageEvent('storage'))
    })

    expect(screen.getByText(DEFAULT_STATUS)).toBeInTheDocument()
  })
})
