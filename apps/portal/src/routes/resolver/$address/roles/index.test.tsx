import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import {
  getResolverOverviewQueryOptions,
  type ResolverOverview,
} from '@/features/resolver/hooks/useResolverOverview'
import { createTestQueryClient } from '@/test-utils'

const ADDRESS = '0x1111111111111111111111111111111111111111'

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useParams: () => ({ address: ADDRESS }),
  }),
}))
vi.mock('wagmi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useConnection: () => ({ address: undefined }),
}))
vi.mock('@/features/roles/components/RoleContractGate', () => ({
  RoleContractGate: ({ children }: { readonly children: ReactNode }) => (
    <>{children}</>
  ),
}))
vi.mock(
  '@/features/resolver/hooks/useResolverCallerAdminRoles',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@/features/resolver/hooks/useResolverCallerAdminRoles')
    >()),
    useResolverCallerAdminRoles: () => new Set(),
  }),
)
vi.mock('@/features/resolver/components/ResolverAddUserSheet', () => ({
  ResolverAddUserSheet: () => null,
}))
vi.mock('@/components/PageHeading', () => ({
  PageHeading: ({ children }: { readonly children: ReactNode }) => (
    <h1>{children}</h1>
  ),
}))
vi.mock('@/components/EntityBadge', () => ({
  EntityBadge: ({ children }: { readonly children: ReactNode }) => (
    <span>{children}</span>
  ),
}))

const { Route } = await import('./index')
const RolesPage = Route.options.component
if (!RolesPage) throw new Error('Roles route must have a component')

const emptyOverview: ResolverOverview = {
  address: ADDRESS,
  nodeCount: 0,
  nodeCountIsLowerBound: false,
  mirrorRegistry: null,
  linkCount: 0,
  linksStatus: 'full',
  rolesStatus: 'full',
  roleHolderCount: 0,
  links: [],
  namedResources: [],
  roles: [],
  events: null,
  eventsHasMore: false,
}

const renderWith = (overview: ResolverOverview | null) => {
  const client = createTestQueryClient()
  client.setQueryData(
    getResolverOverviewQueryOptions({ address: ADDRESS }).queryKey,
    overview,
  )
  return render(
    <QueryClientProvider client={client}>
      <RolesPage />
    </QueryClientProvider>,
  )
}

describe('resolver roles page', () => {
  it('says the roles are unavailable for a resolver the indexer does not know', () => {
    renderWith(null)

    expect(screen.getByText('Roles unavailable')).toBeInTheDocument()
    expect(screen.queryByText('No role holders yet')).toBeNull()
  })

  it('keeps the empty state for a complete read with no holders', () => {
    renderWith(emptyOverview)

    expect(screen.getByText('No role holders yet')).toBeInTheDocument()
  })

  it('shows loading, not an empty list, while the first read is paused offline', () => {
    onlineManager.setOnline(false)
    try {
      render(
        <QueryClientProvider client={createTestQueryClient()}>
          <RolesPage />
        </QueryClientProvider>,
      )

      expect(
        screen.getByText('Surfacing everything you need.'),
      ).toBeInTheDocument()
      expect(screen.queryByText('No role holders yet')).toBeNull()
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('does not call a partial list with no rows empty', () => {
    renderWith({ ...emptyOverview, rolesStatus: 'partial' })

    expect(screen.queryByText('No role holders yet')).toBeNull()
    expect(screen.queryByText('Roles unavailable')).toBeNull()
  })
})
