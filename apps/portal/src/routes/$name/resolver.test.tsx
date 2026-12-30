import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

let routeName = 'jobintime.xyz'
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    params = {},
  }: {
    children: React.ReactNode
    to: string
    params?: Record<string, string>
  }) => (
    <a
      href={Object.entries(params).reduce(
        (href, [key, value]) => href.replace(`$${key}`, value),
        to,
      )}
    >
      {children}
    </a>
  ),
  createFileRoute: () => (options: Record<string, unknown>) => options,
  useParams: () => ({ name: routeName }),
}))

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>()
  return {
    ...actual,
    useConnection: () => ({
      address: '0x55e55C649895940826a852820d9e1A076Ec47b09',
    }),
  }
})

type QueryResult = {
  isFetching?: boolean
  data: unknown
  error: unknown
  isLoading: boolean
  isSuccess: boolean
}
const settled = (data: unknown): QueryResult => ({
  data,
  error: null,
  isLoading: false,
  isSuccess: true,
})
let ownerResult: QueryResult
let resolverResult: QueryResult
let v1StateResult: QueryResult
let profileResult: QueryResult
let permissionedResult: QueryResult
let overviewResult: QueryResult

vi.mock('@tanstack/react-query', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-query')>(
    '@tanstack/react-query',
  )
  return {
    ...actual,
    useQueries: () => [ownerResult, resolverResult],
    // Roles are granted unconditionally, so a missing "Change resolver" button
    // on a V2 name can only mean the route found no registry entry. A V1 name
    // never consults them: its authority is the registry slot, which comes
    // from the V1 name state below.
    useQuery: (options: { queryKey: readonly unknown[] }) => {
      const key = options.queryKey[0]
      if (key === 'hasRoles') return settled(true)
      if (key === 'get-ens-owner') return ownerResult
      if (key === 'transfer-v1-name-state') return v1StateResult
      if (key === 'profile') return profileResult
      if (key === 'is-permissioned-resolver') return permissionedResult
      if (key === 'resolver-overview') return overviewResult
      return settled(undefined)
    },
  }
})

type Offchain = { isLoading: boolean; resolvedAddress: string | null }
let offchain: Offchain
vi.mock('@/features/dns-import/hooks/useDnsOffchainName', () => ({
  useDnsOffchainName: () => offchain,
}))
vi.mock('@/features/dns-import/components/DnsClaimableMessage', () => ({
  DnsClaimableMessage: ({ name }: { name: string }) => (
    <div data-testid="dns-claimable" data-name={name} />
  ),
}))
// Leaf components with their own router/wagmi needs, covered by their tests.
vi.mock('@/features/history/components/HistoryTimeline', () => ({
  HistoryTimeline: () => null,
}))
// The warning's own rules are covered in PrivilegeWarnings.test.tsx; the route
// only has to place it and hand it the owner.
vi.mock('@/features/roles/components/PrivilegeWarnings', () => ({
  ResolverPrivilegeWarning: ({
    name,
    ownerData,
  }: {
    name: string
    ownerData: { owner: string }
  }) => (
    <div
      data-testid="resolver-warning"
      data-name={name}
      data-owner={ownerData.owner}
    />
  ),
}))
vi.mock('@/components/EntityBadge', () => ({
  EntityBadge: ({ children }: { children?: React.ReactNode }) => (
    <span>{children}</span>
  ),
}))

// `Route` is the mocked options object (see createFileRoute above).
const { Route } = await import('./resolver')
const ResolverRoute = (
  Route as unknown as { component: () => React.ReactElement }
).component

// contracts-v2's ENSV1Resolver on Sepolia: the v2 UniversalResolver's
// fallback for every name that only exists in v1 — which is every DNS name,
// imported or not.
const ENS_V1_RESOLVER = '0xae66c62AcAE72098BdAc57d8E8AED53EF000b2Ba'

beforeEach(() => {
  routeName = 'jobintime.xyz'
  ownerResult = settled(null)
  resolverResult = settled(ENS_V1_RESOLVER)
  // No registry entry by default — the gasless DNS name the first case covers.
  v1StateResult = settled({ subject: null })
  offchain = { isLoading: false, resolvedAddress: null }
  profileResult = settled(undefined)
  permissionedResult = settled(undefined)
  overviewResult = settled(undefined)
})

describe('resolver route', () => {
  // jobintime.xyz on Sepolia: ENS1 record, no registry entry, resolves fine.
  it('shows the resolver of a gasless DNS name, read-only', () => {
    offchain = {
      isLoading: false,
      resolvedAddress: '0x55e55C649895940826a852820d9e1A076Ec47b09',
    }

    render(<ResolverRoute />)

    expect(screen.getByText(ENS_V1_RESOLVER)).toBeInTheDocument()
    expect(screen.queryByText('Change resolver')).not.toBeInTheDocument()
    expect(screen.queryByText('Name not registered')).not.toBeInTheDocument()
  })

  it('hands an unimported DNS name to the DNS message', () => {
    routeName = 'google.com'

    render(<ResolverRoute />)

    expect(screen.getByTestId('dns-claimable')).toHaveAttribute(
      'data-name',
      'google.com',
    )
    expect(screen.queryByText(ENS_V1_RESOLVER)).not.toBeInTheDocument()
  })

  it('still reports an ownerless .eth name as not registered', () => {
    routeName = 'nobody.eth'

    render(<ResolverRoute />)

    expect(screen.getByText('Name not registered')).toBeInTheDocument()
    expect(screen.queryByTestId('dns-claimable')).not.toBeInTheDocument()
  })

  // An offchain (CCIP-Read) subname has no registry entry; its records show it exists.
  it.each([
    {
      label: 'waits for ownerless discovery',
      owner: null,
      profile: {
        ...settled({ records: { texts: [], coins: [] }, isPartial: true }),
        isFetching: true,
      },
      expected: 'Loading profile...',
    },
    {
      label: 'reports partial discovery without declaring the name missing',
      owner: null,
      profile: {
        ...settled({ records: { texts: [], coins: [] }, isPartial: true }),
        isFetching: false,
      },
      expected: 'Records unavailable',
    },
    {
      label: 'shows the resolver of an ownerless subname whose records resolve',
      owner: null,
      profile: settled({
        records: { texts: [{ key: 'name', value: 'Jesse' }] },
      }),
      expected: ENS_V1_RESOLVER,
    },
    {
      label: 'reports a failed record read as an error, not a missing name',
      owner: null,
      profile: { ...settled(undefined), error: new Error('bigname 503') },
      expected: 'Error loading records',
    },
    {
      label: 'shows a registered subname without waiting for its records',
      owner: { owner: '0x55e55C649895940826a852820d9e1A076Ec47b09' },
      profile: { ...settled(undefined), isLoading: true, isSuccess: false },
      expected: ENS_V1_RESOLVER,
    },
  ])('$label', ({ owner, profile, expected }) => {
    routeName = 'jesse.base.eth'
    ownerResult = settled(owner)
    profileResult = profile

    render(<ResolverRoute />)

    expect(screen.getByText(expected)).toBeInTheDocument()
    expect(screen.queryByText('Name not registered')).not.toBeInTheDocument()
  })

  it('keeps the Change resolver button for a name with a registry entry', () => {
    routeName = 'v1rtl.site'
    ownerResult = settled({
      owner: '0x55e55C649895940826a852820d9e1A076Ec47b09',
      registryAddress: '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e',
      protocolVersion: 'ENSv1',
    })
    v1StateResult = settled({
      subject: {
        kind: 'v1-registry',
        owner: '0x55e55C649895940826a852820d9e1A076Ec47b09',
      },
    })

    render(<ResolverRoute />)

    expect(screen.getByText('Change resolver')).toBeInTheDocument()
    expect(screen.getByText(ENS_V1_RESOLVER)).toBeInTheDocument()
  })

  it('hides it from someone who does not hold the V1 registry slot', () => {
    routeName = 'v1rtl.site'
    ownerResult = settled({
      owner: '0x55e55C649895940826a852820d9e1A076Ec47b09',
      registryAddress: '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e',
      protocolVersion: 'ENSv1',
    })
    v1StateResult = settled({
      subject: {
        kind: 'v1-registry',
        owner: '0x1111111111111111111111111111111111111111',
      },
    })

    render(<ResolverRoute />)

    expect(screen.queryByText('Change resolver')).not.toBeInTheDocument()
  })

  describe('missing resolver privileges (contracts-v2#432)', () => {
    const V2_OWNER = '0x55e55C649895940826a852820d9e1A076Ec47b09'
    const v2Name = () => {
      routeName = 'alice.eth'
      ownerResult = settled({
        owner: V2_OWNER,
        registryAddress: '0x1111111111111111111111111111111111111111',
        protocolVersion: 'ENSv2',
      })
    }

    it("flags the owner's resolver privileges beside the contract", () => {
      v2Name()

      render(<ResolverRoute />)

      const warning = screen.getByTestId('resolver-warning')
      expect(warning).toHaveAttribute('data-name', 'alice.eth')
      expect(warning).toHaveAttribute('data-owner', V2_OWNER)
      expect(screen.getByText(ENS_V1_RESOLVER)).toBeInTheDocument()
    })

    it('flags them on a name with no resolver at all', () => {
      v2Name()
      resolverResult = settled('0x0000000000000000000000000000000000000000')

      render(<ResolverRoute />)

      expect(
        screen.getByText('This name does not have a resolver set.'),
      ).toBeInTheDocument()
      expect(screen.getByTestId('resolver-warning')).toBeInTheDocument()
    })

    it('has nothing to flag on a name without a registry entry', () => {
      offchain = {
        isLoading: false,
        resolvedAddress: '0x55e55C649895940826a852820d9e1A076Ec47b09',
      }

      render(<ResolverRoute />)

      expect(screen.queryByTestId('resolver-warning')).not.toBeInTheDocument()
    })
  })

  describe('permissions row', () => {
    beforeEach(() => {
      routeName = 'alice.eth'
      ownerResult = settled({
        owner: '0x55e55C649895940826a852820d9e1A076Ec47b09',
        registryAddress: '0x1111111111111111111111111111111111111111',
        protocolVersion: 'ENSv2',
      })
      permissionedResult = settled(true)
    })

    it('shows the role holders and links to the contract page', () => {
      overviewResult = settled({
        links: [],
        roleHolderCount: 2,
        rolesStatus: 'full',
      })

      render(<ResolverRoute />)

      expect(screen.getByText('Permissions')).toBeInTheDocument()
      expect(screen.getByText('2 role holders.')).toBeInTheDocument()
      expect(
        screen.getByRole('link', { name: 'View and manage' }),
      ).toHaveAttribute('href', `/resolver/${ENS_V1_RESOLVER}`)
    })

    it('keeps the link when the role holders fail to load', () => {
      overviewResult = {
        ...settled(undefined),
        error: new Error('bigname 503'),
      }

      render(<ResolverRoute />)

      expect(
        screen.getByText('Failed to load role holders.'),
      ).toBeInTheDocument()
      expect(
        screen.getByRole('link', { name: 'View and manage' }),
      ).toBeInTheDocument()
    })

    it('leaves the row off a resolver without roles', () => {
      permissionedResult = settled(false)

      render(<ResolverRoute />)

      expect(screen.getByText(ENS_V1_RESOLVER)).toBeInTheDocument()
      expect(screen.queryByText('Permissions')).not.toBeInTheDocument()
    })
  })
})
