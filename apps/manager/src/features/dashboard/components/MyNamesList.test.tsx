import { skipToken } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { createContext, type ReactNode, useContext } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render as renderWithProviders } from '@/utils/test-utils'
import type { DashboardName } from '../dashboardNames'
import { getDashboardSearch } from '../pagination'
import { MyNamesList } from './MyNamesList'

const TestSurface = createContext<ReactNode>(null)
const DashboardSurface = () => useContext(TestSurface)

const makeRouter = (initialPath = '/dashboard') => {
  const root = createRootRoute()
  const dashboard = createRoute({
    getParentRoute: () => root,
    path: '/dashboard',
    validateSearch: getDashboardSearch,
    component: DashboardSurface,
  })
  return createRouter({
    routeTree: root.addChildren([dashboard]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  })
}

let router: ReturnType<typeof makeRouter>

const render = (ui: ReactNode) => {
  const wrap = (surface: ReactNode) => (
    <TestSurface.Provider value={surface}>
      <RouterProvider router={router} />
    </TestSurface.Provider>
  )
  const result = renderWithProviders(wrap(ui))
  return {
    ...result,
    rerender: (surface: ReactNode) => result.rerender(wrap(surface)),
  }
}

const dashboardNamesMock = vi.hoisted(() => ({
  useDashboardNames: vi.fn(),
}))

const rolesMock = vi.hoisted(() => ({
  read: vi.fn(() => Promise.resolve(new Map())),
}))

const subnameCountsMock = vi.hoisted(() => ({
  read: vi.fn<() => Promise<ReadonlyMap<string, number>>>(),
}))

const eligibilityMock = vi.hoisted(() => ({
  useDashboardMigrationEligibility: vi.fn(),
}))

const expirySecondsByName = vi.hoisted(() => new Map<string, bigint>())

vi.mock('@/features/profile/service/profileExpiry', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/features/profile/service/profileExpiry')
  >()),
  profileExpiryQuery: (name: string) => ({
    queryKey: ['profile-expiry', name],
    queryFn: skipToken,
    initialData: {
      expiry: expirySecondsByName.get(name) ?? null,
      isNonExpiring: false,
      protocol: 'v2',
    },
  }),
}))

vi.mock('./ChoosePrimaryNameDialog', () => ({
  ChoosePrimaryNameDialog: ({ open }: { readonly open?: boolean }) =>
    open ? <div aria-label="Choose Primary Name" role="dialog" /> : null,
}))
vi.mock('../useDashboardNames', () => ({
  ...dashboardNamesMock,
  DASHBOARD_PAGE_SIZE: 5,
}))
vi.mock('../service/queries/getDashboardNames', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../service/queries/getDashboardNames')
  >()),
  // One query per test: the shared test client keeps its cache between tests.
  getDashboardSubnameCountsQueryOptions: () => ({
    queryKey: ['subname-counts', expect.getState().currentTestName],
    queryFn: () => subnameCountsMock.read(),
  }),
}))
vi.mock('../useDashboardMigrationEligibility', () => eligibilityMock)
vi.mock('../service/queries/getDashboardRoles', () => ({
  getDashboardRolesQueryOptions: () => ({
    queryKey: ['dashboard', 'roles'],
    queryFn: rolesMock.read,
  }),
}))
vi.mock('./DashboardPagination', () => ({
  DashboardPagination: ({
    onPageChange,
  }: {
    readonly onPageChange: (page: number) => void
  }) => (
    <button
      data-testid="dashboard-pagination"
      onClick={() => onPageChange(2)}
      type="button"
    >
      Go to page 2
    </button>
  ),
}))
vi.mock('./NameRow', () => ({
  NameRow: ({
    cta,
    expiryLabel,
    isSelected,
    label,
    nameRole,
    heldRoles,
    nameRoles,
    primaryNameAction,
    selectable,
    status,
    subnameCount,
  }: {
    readonly heldRoles?: string | { readonly count: number }
    readonly cta?: string | null
    readonly expiryLabel?: string
    readonly isSelected?: boolean
    readonly label: string
    readonly nameRole?: string | null
    readonly nameRoles?: readonly string[] | null
    readonly primaryNameAction?: ReactNode
    readonly selectable?: boolean
    readonly status?: string | null
    readonly subnameCount?: number | string
  }) => (
    <div
      data-cta={cta ?? ''}
      data-expiry={expiryLabel ?? ''}
      data-held-roles={
        typeof heldRoles === 'object' ? heldRoles.count : (heldRoles ?? '')
      }
      data-role={nameRole ?? ''}
      data-roles={nameRoles?.join(',') ?? ''}
      data-selectable={String(selectable ?? false)}
      data-selected={String(isSelected ?? false)}
      data-status={status ?? ''}
      data-subname-count={String(subnameCount ?? '')}
      data-testid="name-row"
    >
      {label}
      {primaryNameAction}
    </div>
  ),
}))

const makeName = (overrides: Partial<DashboardName> = {}): DashboardName => ({
  key: '0x01',
  name: 'alaska.eth',
  protocol: 'v2',
  expiryDate: 1811808000n,
  servedExpiry: null,
  graceEndsAt: null,
  createdAt: 0n,
  nameRoles: ['owner'],
  isLapsed: false,
  ...overrides,
})

const mockNames = (
  names: readonly DashboardName[],
  state: { readonly isError?: boolean; readonly isGraceError?: boolean } = {},
) =>
  dashboardNamesMock.useDashboardNames.mockReturnValue({
    pageNames: names,
    total: names.length,
    addresses: [],
    hasAddresses: true,
    isPending: false,
    isPagePending: false,
    isError: state.isError ?? false,
    isGraceError: state.isGraceError ?? false,
  })

const renderList = (
  props: { readonly selectedLabels?: ReadonlySet<string> } = {},
) =>
  render(
    <MyNamesList
      favoriteLabels={new Set()}
      isAuthenticated
      onToggleFavorite={() => undefined}
      sort="name-asc"
      {...props}
    />,
  )

describe('MyNamesList', () => {
  beforeEach(async () => {
    router = makeRouter()
    await router.load()
    vi.clearAllMocks()
    expirySecondsByName.clear()
    eligibilityMock.useDashboardMigrationEligibility.mockReturnValue({
      eligibleKeys: new Set(),
      isPending: false,
      isError: false,
    })
    subnameCountsMock.read.mockReturnValue(new Promise(() => {}))
    mockNames([
      makeName({
        key: '0x02',
        name: 'fgeorgescu.eth',
        protocol: 'v1',
        expiryDate: 1793442936n,
      }),
      makeName({
        key: '0x03',
        name: 'pokemon.fgeorgescu.eth',
        protocol: 'v1',
        expiryDate: 0n,
      }),
    ])
  })

  it('asks the hook for the page in the chosen order, search and version', () => {
    render(
      <MyNamesList
        favoriteLabels={new Set()}
        isAuthenticated
        onToggleFavorite={() => undefined}
        searchQuery="ali"
        sort="expiry-desc"
        version="v1"
      />,
    )

    expect(dashboardNamesMock.useDashboardNames).toHaveBeenCalledWith({
      sortField: 'expiry',
      sortDir: 'desc',
      search: 'ali',
      version: 'v1',
      page: 1,
    })
  })

  it('reads the page it moves to and keeps navigation in browser history', async () => {
    dashboardNamesMock.useDashboardNames.mockReturnValue({
      pageNames: [],
      total: 12,
      addresses: [],
      hasAddresses: true,
      isPending: false,
      isPagePending: false,
      isError: false,
      isGraceError: false,
    })

    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Go to page 2' }))

    await waitFor(() =>
      expect(dashboardNamesMock.useDashboardNames).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2 }),
      ),
    )
    expect(router.history.location.search).toBe('?page=2')

    await act(async () => router.history.back())
    await waitFor(() =>
      expect(dashboardNamesMock.useDashboardNames).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1 }),
      ),
    )
    await act(async () => router.history.forward())
    await waitFor(() =>
      expect(dashboardNamesMock.useDashboardNames).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2 }),
      ),
    )
  })

  it('uses the page from a direct dashboard link', async () => {
    router = makeRouter('/dashboard?page=3')
    await router.load()
    renderList()

    expect(dashboardNamesMock.useDashboardNames).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 3 }),
    )
  })

  it('goes back to the first page when the connected accounts change', async () => {
    const state = {
      pageNames: [],
      total: 12,
      hasAddresses: true,
      isPending: false,
      isPagePending: false,
      isError: false,
      isGraceError: false,
    }
    dashboardNamesMock.useDashboardNames.mockReturnValue({
      ...state,
      addresses: ['0xa'],
    })

    const { rerender } = renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Go to page 2' }))
    await waitFor(() =>
      expect(dashboardNamesMock.useDashboardNames).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2 }),
      ),
    )

    dashboardNamesMock.useDashboardNames.mockReturnValue({
      ...state,
      addresses: ['0xb'],
    })
    rerender(
      <MyNamesList
        favoriteLabels={new Set()}
        isAuthenticated
        onToggleFavorite={() => undefined}
        sort="name-asc"
      />,
    )

    await waitFor(() =>
      expect(dashboardNamesMock.useDashboardNames).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1 }),
      ),
    )
    expect(router.history.location.search).toBe('')
  })

  it('goes back to the first page when the list switches to subnames only', async () => {
    router = makeRouter('/dashboard?page=2')
    await router.load()

    const { rerender } = renderList()
    rerender(
      <MyNamesList
        favoriteLabels={new Set()}
        isAuthenticated
        isSubnamesOnly
        onToggleFavorite={() => undefined}
        sort="name-asc"
      />,
    )

    await waitFor(() =>
      expect(dashboardNamesMock.useDashboardNames).toHaveBeenLastCalledWith(
        expect.objectContaining({ isSubnamesOnly: true, page: 1 }),
      ),
    )
    expect(router.history.location.search).toBe('')
  })

  it('offers only the primary row action and keeps its chooser open when the primary row changes', () => {
    mockNames([
      makeName({ key: '0x01', name: 'alpha.eth' }),
      makeName({ key: '0x02', name: 'beta.eth' }),
    ])
    const surface = (primaryName: string) => (
      <MyNamesList
        favoriteLabels={new Set()}
        isAuthenticated
        onToggleFavorite={() => undefined}
        primaryLabel={primaryName}
        sort="name-asc"
      />
    )
    const { rerender } = render(surface('alpha.eth'))
    const action = screen.getByRole('button', { name: 'Primary Name' })
    expect(action).toHaveClass('h-5', 'py-0')
    expect(action.closest('[data-testid="name-row"]')).toHaveTextContent(
      'alpha.eth',
    )
    fireEvent.click(action)
    expect(
      screen.getByRole('dialog', { name: 'Choose Primary Name' }),
    ).toBeInTheDocument()
    rerender(surface('beta.eth'))
    expect(
      screen.getByRole('dialog', { name: 'Choose Primary Name' }),
    ).toBeInTheDocument()
    expect(
      screen
        .getByRole('button', { name: 'Primary Name' })
        .closest('[data-testid="name-row"]'),
    ).toHaveTextContent('beta.eth')
  })

  it('shows skeletons while the page is still being read', () => {
    dashboardNamesMock.useDashboardNames.mockReturnValue({
      pageNames: [],
      total: 12,
      addresses: [],
      hasAddresses: true,
      isPending: false,
      isPagePending: true,
      isError: false,
      isGraceError: false,
    })

    renderList()

    expect(screen.queryByTestId('name-row')).not.toBeInTheDocument()
    expect(screen.queryByText('No names to display')).not.toBeInTheDocument()
  })

  it('renders owned V1 names when migration is disabled', () => {
    renderList()

    expect(screen.queryByText('No names to display')).not.toBeInTheDocument()
    const rows = screen.getAllByTestId('name-row')
    expect(rows.map((row) => row.textContent)).toEqual([
      'fgeorgescu.eth',
      'pokemon.fgeorgescu.eth',
    ])
    expect(rows.every((row) => row.dataset.status === 'ensv1Only')).toBe(true)
    expect(rows.every((row) => row.dataset.cta === 'manageExplorer')).toBe(true)
  })

  it('dates an ENSv2 subname by its parent when the parent expires first', () => {
    const parentExpiry = BigInt(Date.UTC(2027, 10, 26, 12) / 1000)
    expirySecondsByName.set('parent.eth', parentExpiry)
    mockNames([
      makeName({ key: '0x04', name: 'parent.eth', expiryDate: parentExpiry }),
      makeName({
        key: '0x05',
        name: 'sub.parent.eth',
        expiryDate: BigInt(Date.UTC(2030, 11, 2, 12) / 1000),
      }),
    ])

    renderList()

    const [parent, sub] = screen.getAllByTestId('name-row')
    expect(sub?.dataset.expiry).toBe(parent?.dataset.expiry)
    expect(sub?.dataset.expiry).toMatch(/2027/)
  })

  it('dates an ENSv2 subname with no expiry of its own by its parent', () => {
    const parentExpiry = BigInt(Date.UTC(2030, 6, 20, 12) / 1000)
    expirySecondsByName.set('parent.eth', parentExpiry)
    mockNames([
      makeName({ key: '0x04', name: 'parent.eth', expiryDate: parentExpiry }),
      makeName({ key: '0x05', name: 'sub.parent.eth', expiryDate: 0n }),
    ])

    renderList()

    const [parent, sub] = screen.getAllByTestId('name-row')
    expect(sub?.dataset.expiry).toBe(parent?.dataset.expiry)
    expect(sub?.dataset.expiry).toMatch(/2030/)
  })

  it('shows the names while migration eligibility is still loading', () => {
    eligibilityMock.useDashboardMigrationEligibility.mockReturnValue({
      eligibleKeys: new Set(),
      isPending: true,
      isError: false,
    })

    renderList()

    const rows = screen.getAllByTestId('name-row')
    expect(rows.map((row) => row.textContent)).toEqual([
      'fgeorgescu.eth',
      'pokemon.fgeorgescu.eth',
    ])
    expect(rows.every((row) => row.dataset.status === '')).toBe(true)
    expect(rows.every((row) => row.dataset.cta === '')).toBe(true)
  })

  it('marks an eligible V1 name for upgrade', () => {
    eligibilityMock.useDashboardMigrationEligibility.mockReturnValue({
      eligibleKeys: new Set(['0x02']),
      isPending: false,
      isError: false,
    })

    renderList()

    expect(
      screen.getAllByTestId('name-row').map((row) => row.dataset.status),
    ).toEqual(['eligibleUpgrade', 'ensv1Only'])
  })

  it('labels a name its holder can upgrade but the viewer cannot as ENSv1', () => {
    eligibilityMock.useDashboardMigrationEligibility.mockReturnValue({
      eligibleKeys: new Set(),
      upgradeableKeys: new Set(['0x02']),
      isPending: false,
      isError: false,
    })

    renderList()

    const rows = screen.getAllByTestId('name-row')
    expect(rows.map((row) => row.dataset.status)).toEqual([
      'ensv1',
      'ensv1Only',
    ])
    expect(rows.every((row) => row.dataset.cta === 'manageExplorer')).toBe(true)
  })

  it('passes roles through to the name row', () => {
    mockNames([
      makeName({
        key: '0x04',
        name: 'manager-only.eth',
        nameRoles: ['manager'],
      }),
      makeName({
        key: '0x05',
        name: 'wrapped.eth',
        nameRoles: ['owner', 'manager'],
      }),
    ])

    renderList()

    const rows = screen.getAllByTestId('name-row')
    expect(rows.map((row) => row.dataset.roles)).toEqual([
      'manager',
      'owner,manager',
    ])
    expect(rows.every((row) => row.dataset.role === '')).toBe(true)
  })

  it('passes each row its ENSv2 roles', async () => {
    mockNames([
      makeName({ key: '0x06', name: 'roles.eth', nameRoles: ['roles'] }),
      makeName({ key: '0x07', name: 'unread.eth', nameRoles: ['roles'] }),
    ])
    rolesMock.read.mockResolvedValue(
      new Map([['roles.eth', { count: 2, roles: [] }]]),
    )

    renderList()

    await waitFor(() =>
      expect(
        screen.getAllByTestId('name-row').map((row) => row.dataset.heldRoles),
      ).toEqual(['2', 'unavailable']),
    )
  })

  it('shows an error when names fail and none are available', () => {
    mockNames([], { isError: true })

    renderList()

    expect(screen.getByText('Error loading names')).toBeInTheDocument()
    expect(screen.queryByText('No names to display')).not.toBeInTheDocument()
  })

  it('shows a partial error when eligibility fails but names are available', () => {
    mockNames([makeName({ name: 'alaska.eth' })])
    eligibilityMock.useDashboardMigrationEligibility.mockReturnValue({
      eligibleKeys: new Set(),
      isPending: false,
      isError: true,
    })

    renderList()

    expect(
      screen.getByText('Some names could not be loaded'),
    ).toBeInTheDocument()
    expect(screen.getByText('alaska.eth')).toBeInTheDocument()
  })

  it('shows a partial error when the names in grace fail to load', () => {
    mockNames([makeName({ name: 'alaska.eth' })], { isGraceError: true })

    renderList()

    expect(
      screen.getByText('Some names could not be loaded'),
    ).toBeInTheDocument()
    expect(screen.getByText('alaska.eth')).toBeInTheDocument()
  })

  it('gives each row the number of names the accounts own below it once they are read', async () => {
    subnameCountsMock.read.mockResolvedValue(new Map([['fgeorgescu.eth', 1]]))

    renderList()

    const counts = () =>
      screen
        .getAllByTestId('name-row')
        .map((row) => [row.textContent, row.dataset.subnameCount])
    expect(counts()).toEqual([
      ['fgeorgescu.eth', 'pending'],
      ['pokemon.fgeorgescu.eth', 'pending'],
    ])
    await waitFor(() =>
      expect(counts()).toEqual([
        ['fgeorgescu.eth', '1'],
        ['pokemon.fgeorgescu.eth', '0'],
      ]),
    )
  })

  it('marks every row count unavailable when the subname counts could not be read', async () => {
    subnameCountsMock.read.mockRejectedValue(new Error('bigname is down'))

    renderList()

    await waitFor(() =>
      expect(
        screen
          .getAllByTestId('name-row')
          .map((row) => row.dataset.subnameCount),
      ).toEqual(['unavailable', 'unavailable']),
    )
  })

  it('offers bulk renewal only for names the accounts hold', () => {
    const renewable = BigInt(Math.floor(Date.now() / 1000) + 3 * 86_400)
    mockNames([
      makeName({
        key: '0x0a',
        name: 'lapsed.eth',
        expiryDate: BigInt(Math.floor(Date.now() / 1000) - 86_400),
        nameRoles: [],
        isLapsed: true,
      }),
      makeName({
        key: '0x08',
        name: 'managed.eth',
        expiryDate: renewable,
        nameRoles: ['manager'],
      }),
      makeName({ key: '0x09', name: 'owned.eth', expiryDate: renewable }),
    ])

    renderList()

    const rows = screen.getAllByTestId('name-row')
    expect(
      rows.map((row) => [row.textContent, row.dataset.selectable]),
    ).toEqual([
      ['lapsed.eth', 'true'],
      ['managed.eth', 'false'],
      ['owned.eth', 'true'],
    ])
  })

  it('selects only the name whose exact label is selected', () => {
    mockNames([
      makeName({ key: '0x06', name: 'alice.eth' }),
      makeName({ key: '0x07', name: 'ALICE.eth' }),
    ])

    renderList({ selectedLabels: new Set(['alice.eth']) })

    const rows = screen.getAllByTestId('name-row')
    const byLabel = new Map(rows.map((row) => [row.textContent, row] as const))

    expect(byLabel.get('alice.eth')?.dataset.selected).toBe('true')
    expect(byLabel.get('ALICE.eth')?.dataset.selected).toBe('false')
    expect(byLabel.get('ALICE.eth')?.dataset.selectable).toBe('false')
  })
})
