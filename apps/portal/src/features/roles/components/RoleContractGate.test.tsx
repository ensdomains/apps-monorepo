import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Address } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RoleContractKind } from '../utils/roleContractKind'

// Immunefi #91335 / #92771: each roles page applied its own bit layout to
// whatever address was in the URL. Both pages must refuse the other model.

const address = '0x1111111111111111111111111111111111111111' as Address
const caller = '0x9999999999999999999999999999999999999999' as Address

let kind: RoleContractKind = 'unsupported'
let isPendingUpgrade = false
let pendingUpgradeError: Error | null = null
let registryName = ''
let nameRegistry: Address | undefined

const navigate = vi.fn()
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  Link: ({ children }: { children: React.ReactNode }) => (
    <a href="/">{children}</a>
  ),
  createFileRoute: () => (options: Record<string, unknown>) => ({
    ...options,
    useParams: () => ({ address }),
  }),
}))

vi.mock('wagmi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useConnection: () => ({ address: caller }),
  useWalletClient: () => ({ data: { account: { address: caller } } }),
}))

// Everything below the gate reports the caller as an admin, so the only thing
// standing between them and a grant is the gate.
vi.mock('@tanstack/react-query', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-query')>(
    '@tanstack/react-query',
  )
  return {
    ...actual,
    useQuery: (options: { queryKey: readonly unknown[] }) => {
      const key = options.queryKey[0]
      if (key === 'role-contract-kind')
        return { data: kind, isLoading: false, error: null }
      if (key === 'is-registry-pending-upgrade')
        return {
          data: isPendingUpgrade,
          isLoading: false,
          error: pendingUpgradeError,
        }
      if (key === 'get-registry-info')
        return {
          data: { address, name: registryName, referencedBy: [] },
          isLoading: false,
          error: null,
        }
      if (key === 'nameRegistries')
        return {
          data: nameRegistry && [nameRegistry],
          isLoading: false,
          error: null,
        }
      if (key === 'resolver-overview')
        return {
          data: { roles: [{ account: caller }], namedResources: [] },
          isLoading: false,
          error: null,
        }
      return { data: undefined, isLoading: false, error: null }
    },
  }
})

vi.mock('@/features/roles/hooks/useCallerAdminRoles', () => ({
  useCallerAdminRoles: () => new Set(['ROLE_REGISTRAR_ADMIN']),
}))

vi.mock(
  '@/features/resolver/hooks/useResolverCallerAdminRoles',
  async (original) => ({
    ...(await original<
      typeof import('@/features/resolver/hooks/useResolverCallerAdminRoles')
    >()),
    useResolverCallerAdminRoles: () => new Set(['ROLE_SET_ADDRESS_ADMIN']),
  }),
)

vi.mock('@/components/PageHeading', () => ({
  PageHeading: ({ children }: { children: React.ReactNode }) => (
    <h1>{children}</h1>
  ),
}))
vi.mock('@/features/registry/components/v2/RegistryRolesTable', () => ({
  RegistryRolesTable: ({ disableEdit }: { disableEdit?: boolean }) => (
    <div>{disableEdit ? 'read-only roles table' : 'registry roles table'}</div>
  ),
}))
vi.mock('@/features/registry/components/v2/RegistryAddUserSheet', () => ({
  RegistryAddUserSheet: () => <div>registry add user sheet</div>,
}))
vi.mock('@/features/resolver/components/ResolverRolesTable', () => ({
  ResolverRolesTable: () => <div>resolver roles table</div>,
}))
vi.mock('@/features/resolver/components/ResolverAddUserSheet', () => ({
  ResolverAddUserSheet: () => <div>resolver add user sheet</div>,
}))

const { RoleContractGate } = await import('./RoleContractGate')
const { Route: RegistryRolesRoute } = await import(
  '@/routes/registry/$address/roles'
)
const { Route: ResolverRolesRoute } = await import(
  '@/routes/resolver/$address/roles/index'
)

const renderRoute = (route: unknown) => {
  const Component = (route as { component: () => React.ReactNode }).component
  return render(<Component />)
}

beforeEach(() => {
  navigate.mockClear()
  isPendingUpgrade = false
  pendingUpgradeError = null
  registryName = ''
  nameRegistry = undefined
})

describe('/registry/$address/roles', () => {
  it('refuses a permissioned resolver and points at its own roles page', async () => {
    kind = 'permissioned-resolver'
    renderRoute(RegistryRolesRoute)

    expect(screen.getByText('Not a registry')).toBeInTheDocument()
    expect(screen.queryByText('registry roles table')).toBeNull()
    expect(screen.queryByText('registry add user sheet')).toBeNull()
    expect(screen.queryByRole('button', { name: /Add User/i })).toBeNull()

    await userEvent.click(
      screen.getByRole('button', { name: 'Open resolver roles' }),
    )
    expect(navigate).toHaveBeenCalledWith({
      to: '/resolver/$address/roles',
      params: { address },
    })
  })

  it('refuses a contract that is neither, with nowhere to send the user', () => {
    kind = 'unsupported'
    renderRoute(RegistryRolesRoute)

    expect(screen.getByText('Not a registry')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Open/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Add User/i })).toBeNull()
  })

  it('shows the editor for a registry', () => {
    kind = 'registry'
    renderRoute(RegistryRolesRoute)

    expect(screen.getByText('registry roles table')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /Add User/i }),
    ).toBeInTheDocument()
  })

  it('keeps an outdated registry read-only and says it must be upgraded', () => {
    kind = 'registry'
    isPendingUpgrade = true
    renderRoute(RegistryRolesRoute)

    expect(screen.getByText('read-only roles table')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Add User/i })).toBeNull()
    expect(screen.getByText('Upgrade required')).toBeInTheDocument()
  })

  it('says an outdated registry is stale once its name points at another registry', () => {
    kind = 'registry'
    isPendingUpgrade = true
    registryName = 'parent.eth'
    nameRegistry = '0x2222222222222222222222222222222222222222'
    renderRoute(RegistryRolesRoute)

    expect(screen.getByText('read-only roles table')).toBeInTheDocument()
    expect(screen.getByText('Stale Version')).toBeInTheDocument()
    expect(screen.queryByText('Upgrade required')).toBeNull()
  })

  it('stays read-only when the update check fails after an earlier answer', () => {
    kind = 'registry'
    pendingUpgradeError = new Error('rpc down')
    renderRoute(RegistryRolesRoute)

    expect(screen.getByText('read-only roles table')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Add User/i })).toBeNull()
    expect(screen.queryByText('Upgrade required')).toBeNull()
  })
})

describe('/resolver/$address/roles', () => {
  it('refuses a registry and points at its own roles page', () => {
    kind = 'registry'
    renderRoute(ResolverRolesRoute)

    expect(screen.getByText('Not a permissioned resolver')).toBeInTheDocument()
    expect(screen.queryByText('resolver roles table')).toBeNull()
    expect(screen.queryByText('resolver add user sheet')).toBeNull()
    expect(screen.queryByRole('button', { name: /Add user/i })).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Open registry roles' }),
    ).toBeInTheDocument()
  })

  it('shows the editor for a permissioned resolver', () => {
    kind = 'permissioned-resolver'
    renderRoute(ResolverRolesRoute)

    expect(screen.getByText('resolver roles table')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /Add user/i }),
    ).toBeInTheDocument()
  })
})

describe('RoleContractGate embedded', () => {
  it('explains why nothing is shown, without a link', () => {
    kind = 'registry'
    render(
      <RoleContractGate
        address={address}
        expected="permissioned-resolver"
        variant="embedded"
      >
        <div>resolver roles</div>
      </RoleContractGate>,
    )

    expect(screen.getByText('No resolver roles')).toBeInTheDocument()
    expect(screen.queryByText('resolver roles')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
