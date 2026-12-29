import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { match } from 'ts-pattern'
import { type Address, keccak256, labelhash, toHex } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestQueryClient } from '@/test-utils/providers'

const NAME = 'sugh003.eth'
const CONNECTED: Address = '0x0000000000000000000000000000000000000011'
const SUBREGISTRY: Address = '0x00000000000000000000000000000000000000bb'
const PARENT_REGISTRY: Address = '0x00000000000000000000000000000000000000aa'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  useNavigate: () => vi.fn(),
  createFileRoute: () => (options: Record<string, unknown>) => ({
    ...options,
    useParams: () => ({ name: NAME }),
  }),
}))

// Rows render an avatar that reaches for wagmi config; this file provides only
// a QueryClient, and an unmounting tree would cancel the reads under test.
vi.mock('@/components/EntityBadge', () => ({
  EntityBadge: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}))

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>()
  return { ...actual, useAccount: () => ({ address: CONNECTED }) }
})

let protocolVersion: 'ENSv1' | 'ENSv2' = 'ENSv2'
let isRegistered = true
vi.mock('@/features/profile/hooks/useEnsOwner', () => ({
  getEnsOwnerQueryOptions: () => ({
    queryKey: ['ensOwner', NAME, protocolVersion, isRegistered],
    queryFn: () =>
      isRegistered ? { protocolVersion, owner: CONNECTED } : null,
  }),
}))

// Served as `initialData`, so the gate is settled on the first render and a
// missing Create link can't just mean "not read yet". `null` fails the read.
let v1State: Record<string, unknown> | null = null
// Serves the name with no owner, which reads as no state at all.
let isV1Unowned = false
vi.mock('@/features/transfer/v1/getV1NameState', () => ({
  getV1NameStateQueryOptions: () => ({
    queryKey: ['v1NameState', NAME],
    queryFn: () => (isV1Unowned ? null : Promise.reject(new Error('rpc down'))),
    ...(v1State ? { initialData: v1State } : {}),
  }),
}))

let isAvailable = false
vi.mock('@/features/profile/hooks/useNameAvailability', () => ({
  getNameAvailabilityQueryOptions: () => ({
    queryKey: ['availability', NAME, isAvailable],
    queryFn: () => ({ isAvailable }),
  }),
}))

// A subname whose label is written literally as `[<64 hex>]`. Those 66
// characters are what the registry hashed at registration, so the row's id is
// `labelhash('[<hex>]')` — NOT the `vault` labelhash the brackets spell out.
const VAULT_LABELHASH = labelhash('vault')
const ENCODED_LABEL = `[${VAULT_LABELHASH.slice(2)}]`
const ENCODED_SUBNAME = `${ENCODED_LABEL}.${NAME}`
const ENCODED_SUBNAME_LABELHASH = keccak256(toHex(ENCODED_LABEL))

let subnames: readonly Record<string, unknown>[] = []
let subnamesFail = false
let hasEmptyFirstPage = false
let expiringCursor = false
let firstPageReads = 0

vi.mock('@/features/profile/hooks/useSubnames', () => ({
  getSubnamePagesQueryOptions: () => ({
    queryKey: ['subnames', NAME],
    queryFn: ({ pageParam }: { readonly pageParam: number }) => {
      if (pageParam === 0) firstPageReads++
      if (expiringCursor && pageParam > 0 && (pageParam === 1 || subnamesFail))
        return Promise.reject({ cause: { kind: 'stale' } })
      return subnamesFail
        ? Promise.reject(new Error('bigname down'))
        : {
            subnames: hasEmptyFirstPage && pageParam === 0 ? [] : subnames,
            totalCount: subnames.length,
            cursor: firstPageReads,
          }
    },
    initialPageParam: 0,
    getNextPageParam: (
      page: { readonly cursor: number },
      pages: readonly unknown[],
    ) =>
      (hasEmptyFirstPage || expiringCursor) && pages.length === 1
        ? page.cursor
        : undefined,
  }),
  getV1SubnamesQueryOptions: () => ({
    queryKey: ['v1Subnames', NAME],
    queryFn: () => ({ subnames: [], hasNextPage: false }),
    initialPageParam: undefined,
    getNextPageParam: () => undefined,
  }),
}))

let registriesFail = false
const isRegistryPendingUpgrade = vi.hoisted(() => vi.fn(() => true))
vi.mock('@/features/registry/queries/getIsRegistryPendingUpgrade', () => ({
  getIsRegistryPendingUpgradeQueryOptions: () => ({
    queryKey: ['isRegistryPendingUpgrade'],
    queryFn: () => isRegistryPendingUpgrade(),
  }),
}))

vi.mock('@/features/registry/hooks/useNameRegistryDiscovery', () => ({
  getNameRegistriesQueryOptions: () => ({
    queryKey: ['nameRegistries', NAME],
    queryFn: () =>
      registriesFail
        ? Promise.reject(new Error('rpc down'))
        : [SUBREGISTRY, PARENT_REGISTRY, PARENT_REGISTRY],
  }),
}))

/** Whether the subregistry reports `IRegistry`; `null` fails the read. */
let subregistryIsRegistry: boolean | null = true
const isRegistryParams = vi.fn()
vi.mock('@/features/registry/hooks/useIsRegistry', () => ({
  getIsRegistryQueryOptions: (params: Record<string, unknown>) => {
    isRegistryParams(params)
    return {
      queryKey: ['isRegistry', String(params.address)],
      queryFn: () =>
        subregistryIsRegistry === null
          ? Promise.reject(new Error('rpc down'))
          : subregistryIsRegistry,
    }
  },
}))

/**
 * Stands in for the registry's own answer: roles granted registry-wide live on
 * the ROOT resource, which `hasRoles` reads only when no `label` is passed.
 * `hasRootUnregister` lets a test choose whether the caller holds
 * ROLE_UNREGISTER registry-wide, which decides whether the per-row question is
 * worth asking at all.
 */
let hasRootUnregister = false
/** Whether the caller holds ROLE_RENEW registry-wide, which gates changing an expiration. */
let hasRootRenew = true
const hasRolesParams = vi.fn()
vi.mock('@/features/registry/hooks/useHasRoles', () => ({
  getHasRolesQueryOptions: (params: Record<string, unknown>) => {
    hasRolesParams(params)
    const roles = params.roles as string[] | undefined
    return {
      queryKey: [
        'hasRoles',
        JSON.stringify(params, (_, v) =>
          typeof v === 'bigint' ? v.toString() : v,
        ),
      ],
      queryFn: () =>
        match(roles?.[0])
          .with('ROLE_UNREGISTER', () => hasRootUnregister)
          .with('ROLE_RENEW', () => hasRootRenew)
          .otherwise(() => !('label' in params)),
    }
  },
}))

/** The connected account's roles on the subregistry ROOT, which gate creation. */
let rootRoles: readonly string[] = ['ROLE_REGISTRAR']
const rootRoleParams = vi.fn()
vi.mock(
  '@/features/roles/hooks/useNameRolesForAccount',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@/features/roles/hooks/useNameRolesForAccount')
    >()),
    getNameRolesForAccountQueryOptions: (params: Record<string, unknown>) => {
      rootRoleParams(params)
      return {
        queryKey: [
          'nameRolesForAccount',
          String(params.registryAddress),
          String(params.resource),
        ],
        queryFn: () => ({ decoded: rootRoles, raw: 0n }),
      }
    },
  }),
)

// Per-row ROLE_UNREGISTER. `resourceRolesParams` records what the options were
// built for; `resourceRolesFetched` records the reads that actually ran, which
// is what the root fast path is supposed to avoid.
const resourceRolesParams = vi.fn()
const resourceRolesFetched = vi.fn()
/** Resources the connected account may unregister; `null` means all of them. */
let allowedResources: Set<string> | null = null
vi.mock(
  '@/features/registry/hooks/useResourceRoles',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@/features/registry/hooks/useResourceRoles')
      >()
    return {
      ...actual,
      getResourceRolesQueryOptions: (params: {
        readonly resources: readonly string[]
        readonly registryAddress: string
        readonly roles: readonly string[]
      }) => {
        resourceRolesParams(params)
        return {
          queryKey: ['resourceRoles', params],
          queryFn: () => {
            resourceRolesFetched(params)
            return new Map(
              params.resources.map((resource) => [
                resource,
                allowedResources === null || allowedResources.has(resource),
              ]),
            )
          },
        }
      },
    }
  },
)

/** The parent's own expiry, which every ENSv2 subname here lapses with. */
const PARENT_EXPIRY_SECONDS = Date.UTC(2029, 9, 13, 12) / 1000
vi.mock('@/features/profile/hooks/useRegistrationData', () => ({
  getRegistrationDataQueryOptions: ({ name }: { name: string }) => ({
    queryKey: ['registrationData', name],
    queryFn: () => ({ expiry: PARENT_EXPIRY_SECONDS }),
  }),
}))

vi.mock('@/features/registry/hooks/useDeleteSubname', () => ({
  useDeleteSubname: () => ({ deleteSubname: vi.fn(), isPending: false }),
}))

vi.mock('@/features/registry/hooks/useDeleteV1Subname', () => ({
  useDeleteV1Subname: () => ({
    checkAsync: vi.fn().mockResolvedValue(undefined),
    isChecking: false,
    deleteStepAsync: vi.fn(),
    isDeleting: false,
    error: null,
  }),
}))

vi.mock('@/features/transaction-manager/components/TransactionModal', () => ({
  TransactionModal: () => (
    <div role="dialog" aria-label="Delete transactions" />
  ),
}))

vi.mock('@/features/transaction-manager/hooks/useTransactionModal', () => ({
  useTransactionModal: () => ({
    isOpen: true,
    openModal: vi.fn(),
    closeModal: vi.fn(),
    clearTransaction: vi.fn(),
  }),
}))

// `createFileRoute` is mocked to hand back the options object, so `Route` is
// really `{ component, useParams, ... }` — the router's own types don't
// describe that shape, hence the cast.
const { Route } = await import('./subnames')
const SubnamesRoute = (
  Route as unknown as { component: () => React.ReactElement }
).component

const renderRoute = (queryClient = createTestQueryClient()) => {
  const Component = SubnamesRoute
  return render(
    <QueryClientProvider client={queryClient}>
      <Component />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  isRegistryPendingUpgrade.mockReturnValue(true)
  hasRolesParams.mockReset()
  rootRoleParams.mockReset()
  rootRoles = ['ROLE_REGISTRAR']
  resourceRolesParams.mockReset()
  resourceRolesFetched.mockReset()
  subnames = []
  hasRootUnregister = false
  hasRootRenew = true
  allowedResources = null
  protocolVersion = 'ENSv2'
  isRegistered = true
  isAvailable = false
  v1State = null
  isV1Unowned = false
  subnamesFail = false
  hasEmptyFirstPage = false
  expiringCursor = false
  firstPageReads = 0
  subregistryIsRegistry = true
  isRegistryParams.mockReset()
  registriesFail = false
})

// WEB-1885: bigname keeps serving a name's subnames after its subregistry is
// pointed at an address with no registry behind it, and every row then fails
// to open.
describe('subnames route with a subregistry that is not a registry', () => {
  beforeEach(() => {
    subnames = [
      {
        name: `cold.${NAME}`,
        labelhash: labelhash('cold'),
        owner: CONNECTED,
        protocol: 'v2',
      },
    ]
  })

  it('does not append from a cached cursor after the subregistry refresh fails', async () => {
    expiringCursor = true
    const client = createTestQueryClient()
    renderRoute(client)
    await screen.findByRole('button', { name: 'Load more subnames' })
    subnamesFail = true
    await act(() => client.invalidateQueries({ queryKey: ['subnames', NAME] }))
    expect(
      await screen.findByText('Failed to load subnames'),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Load more subnames' }),
    ).toBeNull()
  })

  it('asks the subregistry whether it is an IRegistry', async () => {
    renderRoute()

    await waitFor(() =>
      expect(isRegistryParams).toHaveBeenCalledWith({ address: SUBREGISTRY }),
    )
  })

  it('says the subregistry is invalid instead of listing its subnames', async () => {
    subregistryIsRegistry = false
    renderRoute()

    expect(await screen.findByText('Invalid subregistry')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByText(`cold.${NAME}`)).not.toBeInTheDocument()
  })

  it('says it could not check, rather than listing the subnames anyway', async () => {
    subregistryIsRegistry = null
    renderRoute()

    expect(
      await screen.findByText('Failed to check subregistry'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  // The listing owns the delete queue, so a failed refresh above it must not
  // unmount it mid bulk-delete.
  it.each([
    [
      'registry discovery',
      () => {
        registriesFail = true
      },
      ['nameRegistries', NAME],
    ],
    [
      'the subregistry check',
      () => {
        subregistryIsRegistry = null
      },
      ['isRegistry', SUBREGISTRY],
    ],
  ])(
    'keeps the subnames on screen when a refresh of %s fails',
    async (_, fail, queryKey) => {
      const queryClient = createTestQueryClient()
      renderRoute(queryClient)
      expect(await screen.findByRole('table')).toBeInTheDocument()

      fail()
      await act(() => queryClient.refetchQueries({ queryKey }))

      expect(queryClient.getQueryState(queryKey)?.status).toBe('error')
      expect(screen.getByRole('table')).toBeInTheDocument()
    },
  )
})

describe('V1 subname creation', () => {
  const v1 = (subject: Record<string, unknown>) => {
    protocolVersion = 'ENSv1'
    v1State = {
      subject,
      registration: null,
      resolverAddress: null,
      parent: null,
      ancestorRegistration: null,
    }
  }
  const wrapped = (cannotCreateSubdomain: boolean) => ({
    kind: 'v1-wrapped',
    owner: CONNECTED,
    fuses: {
      cannotTransfer: false,
      cannotSetResolver: false,
      cannotUnwrap: cannotCreateSubdomain,
      cannotCreateSubdomain,
      parentCannotControl: cannotCreateSubdomain,
    },
    expiry: null,
  })
  const createLink = () =>
    screen.queryByRole('link', { name: /create subname/i })

  it('offers subname creation to the holder of an unwrapped name', async () => {
    v1({ kind: 'v1-registry', owner: CONNECTED })
    renderRoute()

    await screen.findByText(/no subnames yet/i)
    expect(createLink()).toBeInTheDocument()
  })

  it('offers subname creation to the owner of a wrapped name', async () => {
    v1(wrapped(false))
    renderRoute()

    await screen.findByText(/no subnames yet/i)
    expect(createLink()).toBeInTheDocument()
  })

  it('offers nothing when the wrapped name burned CANNOT_CREATE_SUBDOMAIN', async () => {
    v1(wrapped(true))
    renderRoute()

    await screen.findByText(/no subnames yet/i)
    expect(createLink()).not.toBeInTheDocument()
  })

  it('offers nothing to an account that does not hold the name', async () => {
    v1({ kind: 'v1-registry', owner: PARENT_REGISTRY })
    renderRoute()

    await screen.findByText(/no subnames yet/i)
    expect(createLink()).not.toBeInTheDocument()
  })

  it('says so when it could not check, rather than just hiding the link', async () => {
    protocolVersion = 'ENSv1'
    renderRoute()

    expect(
      await screen.findByText(
        /couldn’t check whether you can create or delete subnames/i,
      ),
    ).toBeInTheDocument()
    expect(createLink()).not.toBeInTheDocument()
  })
})

describe('V1 subname deletion', () => {
  const holdUnwrapped = (owner: string) => {
    protocolVersion = 'ENSv1'
    v1State = {
      subject: { kind: 'v1-registry', owner },
      registration: null,
      resolverAddress: null,
      parent: null,
      ancestorRegistration: null,
    }
  }
  const v1Row = (
    label: string,
    subnameCount: number,
    owner = PARENT_REGISTRY,
  ) => ({
    name: `${label}.${NAME}`,
    labelName: label,
    labelhash: labelhash(label),
    owner,
    v1Wrapping: { isWrapped: false },
    subnameCount,
  })

  it('offers the holder a delete, and says why a subname with subnames has none', async () => {
    holdUnwrapped(CONNECTED)
    subnames = [v1Row('leaf', 0), v1Row('branch', 2)]
    renderRoute()

    expect(
      (await screen.findAllByRole('button', { name: `Delete leaf.${NAME}` }))
        .length,
    ).toBeGreaterThan(0)
    expect(
      screen.queryByRole('button', { name: `Delete branch.${NAME}` }),
    ).not.toBeInTheDocument()
    expect(
      screen.getAllByLabelText(/can’t delete branch\..*delete those first/i)
        .length,
    ).toBeGreaterThan(0)
  })

  // WEB-1909: the subname's own holder deletes it without holding the parent.
  it('offers the subname’s own holder a delete for it, and nothing else', async () => {
    holdUnwrapped(PARENT_REGISTRY)
    subnames = [v1Row('mine', 0, CONNECTED), v1Row('theirs', 0)]
    renderRoute()

    expect(
      (await screen.findAllByRole('button', { name: `Delete mine.${NAME}` }))
        .length,
    ).toBeGreaterThan(0)
    expect(
      screen.queryByRole('button', { name: `Delete theirs.${NAME}` }),
    ).not.toBeInTheDocument()
  })

  it('offers nothing to an account that does not hold the name', async () => {
    holdUnwrapped(PARENT_REGISTRY)
    subnames = [v1Row('leaf', 0)]
    renderRoute()

    await screen.findAllByText(`leaf.${NAME}`)
    expect(
      screen.queryByRole('button', { name: /delete/i }),
    ).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/can’t delete/i)).not.toBeInTheDocument()
  })
})

// WEB-2345: a deleted V1 name's subnames keep their owners, and only they can delete them.
describe('subnames of a name that is not registered', () => {
  const row = (label: string, protocol: 'v1' | 'v2') => ({
    name: `${label}.${NAME}`,
    labelName: label,
    labelhash: labelhash(label),
    owner: CONNECTED,
    protocol,
    v1Wrapping: protocol === 'v1' ? { isWrapped: false } : null,
    subnameCount: 0,
  })
  const notice = () => screen.queryByText(/still have owners/i)
  const notRegistered = /so there are no subnames to display/i

  beforeEach(() => {
    isRegistered = false
    isV1Unowned = true
  })

  it('lists the V1 subnames left under it, and offers only their own holder a delete', async () => {
    subnames = [
      row('rainbow', 'v1'),
      { ...row('cloud', 'v1'), owner: PARENT_REGISTRY },
    ]
    const queryClient = createTestQueryClient()
    renderRoute(queryClient)

    expect(
      (
        await screen.findAllByRole('button', {
          name: `Delete rainbow.${NAME}`,
        })
      ).length,
    ).toBeGreaterThan(0)
    expect(
      screen.queryByRole('button', { name: `Delete cloud.${NAME}` }),
    ).not.toBeInTheDocument()
    expect(notice()).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: /create subname/i }),
    ).not.toBeInTheDocument()
    // A parent with no owner reads as no state, not as a failed check.
    await waitFor(() =>
      expect(queryClient.getQueryState(['v1NameState', NAME])?.status).not.toBe(
        'pending',
      ),
    )
    expect(
      screen.queryByText(/couldn’t check whether you can create or delete/i),
    ).not.toBeInTheDocument()
  })

  it('lists them for a name past grace that still has a registry owner', async () => {
    isRegistered = true
    isAvailable = true
    subnames = [row('rainbow', 'v1')]
    renderRoute()

    expect(
      (
        await screen.findAllByRole('button', {
          name: `Delete rainbow.${NAME}`,
        })
      ).length,
    ).toBeGreaterThan(0)
    expect(notice()).toBeInTheDocument()
  })

  it('distinguishes a failed V1 refresh from a failed continuation', async () => {
    expiringCursor = true
    subnames = [row('survivor', 'v1')]
    const client = createTestQueryClient()
    renderRoute(client)
    await screen.findByRole('button', { name: 'Load more subnames' })
    const user = userEvent.setup()
    const [remove] = screen.getAllByRole('button', {
      name: `Delete survivor.${NAME}`,
    })
    if (!remove) return expect.fail('Missing delete action')
    await user.click(remove)
    const [confirm] = screen.getAllByRole('button', { name: 'Confirm' })
    if (!confirm) return expect.fail('Missing confirmation')
    await user.click(confirm)
    const modal = await screen.findByRole('dialog', {
      name: 'Delete transactions',
    })
    subnamesFail = true
    await act(() => client.invalidateQueries({ queryKey: ['subnames', NAME] }))
    expect(
      await screen.findByText('Failed to load subnames'),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Load more subnames' }),
    ).toBeNull()
    expect(modal).toBeInTheDocument()
  })

  it('keeps loaded rows and the retry button when restarting a stale cursor fails', async () => {
    expiringCursor = true
    subnames = [row('survivor', 'v1')]
    renderRoute()
    const user = userEvent.setup()
    const more = await screen.findByRole('button', {
      name: 'Load more subnames',
    })
    const readsBefore = firstPageReads
    subnamesFail = true
    await user.click(more)
    expect(await screen.findByText(/couldn’t load more/i)).toBeInTheDocument()
    expect(firstPageReads).toBeGreaterThan(readsBefore)
    expect(
      screen.getAllByRole('button', { name: `Delete survivor.${NAME}` })[0],
    ).toBeInTheDocument()
    subnamesFail = false
    expiringCursor = false
    subnames = [row('next', 'v1')]
    const readsAfterFailure = firstPageReads
    await user.click(screen.getByRole('button', { name: 'Load more subnames' }))
    expect(
      (
        await screen.findAllByRole('button', { name: `Delete next.${NAME}` })
      )[0],
    ).toBeInTheDocument()
    expect(firstPageReads).toBeGreaterThan(readsAfterFailure)
  })

  it('does not report an empty deleted parent when its unfinished lookup fails to refresh', async () => {
    hasEmptyFirstPage = true
    const client = createTestQueryClient()
    renderRoute(client)
    await screen.findByRole('button', { name: 'Load more subnames' })
    subnamesFail = true
    await act(() => client.invalidateQueries({ queryKey: ['subnames', NAME] }))
    expect(
      await screen.findByText('Failed to load subnames'),
    ).toBeInTheDocument()
    expect(screen.queryByText(notRegistered)).toBeNull()
    expect(
      screen.queryByRole('button', { name: 'Load more subnames' }),
    ).toBeNull()
  })

  it('refreshes the cursor from page one when the continuation has expired', async () => {
    hasEmptyFirstPage = true
    expiringCursor = true
    subnames = [row('survivor', 'v1')]
    renderRoute()
    const user = userEvent.setup()
    await user.click(
      await screen.findByRole('button', { name: 'Load more subnames' }),
    )
    expect(
      (
        await screen.findAllByRole('button', {
          name: `Delete survivor.${NAME}`,
        })
      )[0],
    ).toBeInTheDocument()
    expect(firstPageReads).toBeGreaterThan(1)
  })

  it('resumes a deleted name’s empty page and retries a failed continuation', async () => {
    const user = userEvent.setup()
    hasEmptyFirstPage = true
    subnames = [row('survivor', 'v1')]
    renderRoute()
    const more = await screen.findByRole('button', {
      name: 'Load more subnames',
    })
    expect(screen.queryByText(notRegistered)).toBeNull()
    expect(notice()).toBeNull()
    subnamesFail = true
    await user.click(more)
    expect(await screen.findByText(/couldn’t load more/i)).toBeInTheDocument()
    subnamesFail = false
    await user.click(more)
    expect(
      (
        await screen.findAllByRole('button', {
          name: `Delete survivor.${NAME}`,
        })
      )[0],
    ).toBeInTheDocument()
    expect(notice()).toBeInTheDocument()
  })

  it('only declares the deleted parent empty after exhausting the cursor', async () => {
    hasEmptyFirstPage = true
    renderRoute()
    await userEvent.click(
      await screen.findByRole('button', { name: 'Load more subnames' }),
    )
    expect(await screen.findByText(notRegistered)).toBeInTheDocument()
  })

  it.each([
    ['no subnames are left', []],
    ['only V2 subnames are left', [row('rainbow', 'v2')]],
  ])('says it is not registered when %s', async (_, served) => {
    subnames = served
    renderRoute()

    expect(await screen.findByText(notRegistered)).toBeInTheDocument()
    expect(notice()).not.toBeInTheDocument()
  })

  it('says it is not registered, and that it could not check its subnames', async () => {
    subnamesFail = true
    renderRoute()

    expect(await screen.findByText(notRegistered)).toBeInTheDocument()
    expect(
      screen.getByText(/couldn’t check for subnames left under it/i),
    ).toBeInTheDocument()
  })

  it('keeps the list once its last subname is deleted', async () => {
    subnames = [row('rainbow', 'v1')]
    const queryClient = createTestQueryClient()
    renderRoute(queryClient)
    await screen.findAllByText(`rainbow.${NAME}`)

    subnames = []
    await act(() => queryClient.invalidateQueries({ queryKey: ['subnames'] }))

    await waitFor(() =>
      expect(screen.queryByText(`rainbow.${NAME}`)).not.toBeInTheDocument(),
    )
    expect(notice()).toBeInTheDocument()
    expect(screen.queryByText(notRegistered)).not.toBeInTheDocument()
  })
})

describe('subnames route role checks', () => {
  // WEB-1249 QA: an account granted every role on the subregistry still saw no
  // "Create subname" button, because the checks passed `label: ''` and so asked
  // about `labelhash('')` instead of the ROOT resource the grant wrote to.
  it('asks about the subregistry ROOT resource, not a label', async () => {
    renderRoute()

    // The first renders run before registry discovery lands, so they ask with
    // no address yet; wait for the ones that name the subregistry.
    const subregistryCalls = () =>
      hasRolesParams.mock.calls
        .map(([params]) => params)
        .filter((params) => params.registryAddress === SUBREGISTRY)

    await waitFor(() => expect(subregistryCalls().length).toBeGreaterThan(0))

    for (const params of subregistryCalls()) {
      expect(params).not.toHaveProperty('label')
    }

    // The create gate reads the caller's roles on the subregistry's ROOT.
    await waitFor(() =>
      expect(rootRoleParams).toHaveBeenCalledWith(
        expect.objectContaining({ registryAddress: SUBREGISTRY, resource: 0n }),
      ),
    )
  })

  // WEB-1458: the delete gate used to be one ROOT question for the whole table,
  // so a row the caller has no role on was still offered. It is now asked per
  // row, about that row's own resource.
  it('asks about ROLE_UNREGISTER per row, using the id the indexer gave', async () => {
    subnames = [
      {
        name: ENCODED_SUBNAME,
        labelhash: ENCODED_SUBNAME_LABELHASH,
        owner: CONNECTED,
        protocol: 'v2',
      },
    ]

    renderRoute()

    const asked = () =>
      resourceRolesFetched.mock.calls
        .map(([params]) => params)
        .filter((params) => params.resources.length > 0)

    await waitFor(() => expect(asked().length).toBeGreaterThan(0))
    for (const params of asked()) {
      expect(params.registryAddress).toBe(SUBREGISTRY)
      expect(params.roles).toEqual(['ROLE_UNREGISTER'])
      // The literal label's hash, never the hash the brackets spell out.
      expect(params.resources).toEqual([
        BigInt(ENCODED_SUBNAME_LABELHASH).toString(),
      ])
      expect(params.resources).not.toContain(BigInt(VAULT_LABELHASH).toString())
    }

    // The registry-wide question is still asked, but as the ROOT question it
    // is — never keyed on a label or on one row's resource.
    for (const params of hasRolesParams.mock.calls
      .map(([params]) => params)
      .filter((params) => params.roles?.[0] === 'ROLE_UNREGISTER')) {
      expect(params).not.toHaveProperty('label')
      expect(params).not.toHaveProperty('resource')
    }
  })

  // The registry ORs root roles into every resource, so a registry-wide holder
  // needs no per-row reads at all.
  it('skips the per-row reads when the account holds the role registry-wide', async () => {
    hasRootUnregister = true
    subnames = [
      {
        name: ENCODED_SUBNAME,
        labelhash: ENCODED_SUBNAME_LABELHASH,
        owner: CONNECTED,
        protocol: 'v2',
      },
    ]

    renderRoute()

    // Wait until the row's resource is known, which is the point the per-row
    // read would have fired had the root answer not settled it.
    await waitFor(() =>
      expect(
        resourceRolesParams.mock.calls
          .map(([params]) => params)
          .filter((params) => params.resources.length > 0).length,
      ).toBeGreaterThan(0),
    )

    expect(resourceRolesFetched).not.toHaveBeenCalled()
  })

  // WEB-1887: bigname still serves a V1 child under a name registered again
  // on V2, and `unregister` on the new subregistry reverts for it.
  it('offers no delete for a V1 subname under a V2 name, and says why', async () => {
    hasRootUnregister = true
    subnames = [
      {
        name: `cloud.${NAME}`,
        labelhash: labelhash('cloud'),
        owner: CONNECTED,
        protocol: 'v1',
      },
      {
        name: `new.${NAME}`,
        labelhash: labelhash('new'),
        owner: CONNECTED,
        protocol: 'v2',
      },
      {
        name: `unsaid.${NAME}`,
        labelhash: labelhash('unsaid'),
        owner: CONNECTED,
        protocol: null,
      },
    ]

    renderRoute()

    const table = await screen.findByRole('table')
    expect(
      await within(table).findByRole('button', { name: `Delete new.${NAME}` }),
    ).toBeInTheDocument()
    expect(
      within(table).queryByRole('button', { name: `Delete cloud.${NAME}` }),
    ).not.toBeInTheDocument()
    expect(
      within(table).getByLabelText(
        new RegExp(`can’t delete cloud\\.${NAME}: this is a v1 subname`, 'i'),
      ),
    ).toBeInTheDocument()
    // An unsaid era is not claimed to be V1, and still blocks the delete.
    expect(
      within(table).getByLabelText(
        new RegExp(`can’t delete unsaid\\.${NAME}: couldn’t confirm`, 'i'),
      ),
    ).toBeInTheDocument()
  })

  it('shows paused subname creation to a registry-wide role holder', async () => {
    renderRoute()

    expect(
      await screen.findByRole('button', { name: /create subname/i }),
    ).toHaveAttribute('aria-disabled', 'true')
  })

  it('offers subname creation once the registry is not pending an upgrade', async () => {
    isRegistryPendingUpgrade.mockReturnValue(false)
    renderRoute()

    expect(
      await screen.findByRole('link', { name: /create subname/i }),
    ).toBeInTheDocument()
  })

  // A reserved label is registered under ROLE_REGISTER_RESERVED alone.
  it('shows paused subname creation to a reserved-registration holder', async () => {
    rootRoles = ['ROLE_REGISTER_RESERVED']
    renderRoute()

    expect(
      await screen.findByRole('button', { name: /create subname/i }),
    ).toHaveAttribute('aria-disabled', 'true')
  })

  it('offers no subname creation without either registrar role', async () => {
    rootRoles = ['ROLE_UNREGISTER']
    subnames = [
      {
        name: `cold.${NAME}`,
        labelhash: labelhash('cold'),
        owner: CONNECTED,
        protocol: 'v2',
      },
    ]
    renderRoute()

    await screen.findByRole('table')
    await waitFor(() => expect(rootRoleParams).toHaveBeenCalled())
    expect(
      screen.queryByRole('button', { name: /create subname/i }),
    ).not.toBeInTheDocument()
  })

  // WEB-1458 follow-up: with the delete gate now per row, selection has to
  // follow it. A table-wide checkbox over per-row permissions would let an
  // operator tick ten names and silently delete two.
  it.each([
    ['with ROLE_RENEW on the registry', true, null, ['dated']],
    [
      'with ROLE_RENEW on that subname only, which renew ignores',
      false,
      new Set([BigInt(labelhash('dated')).toString()]),
      [],
    ],
    ['without ROLE_RENEW', false, new Set<string>(), []],
  ])(
    'offers to change the expiration %s, only where its own expiry is still ahead',
    async (_, hasRenewRole, allowed, offered) => {
      hasRootRenew = hasRenewRole
      allowedResources = allowed
      const DAY_MS = 86_400_000
      subnames = [
        { expiryDate: new Date(Date.now() + 30 * DAY_MS), label: 'dated' },
        { expiryDate: null, label: 'undated' },
        { expiryDate: new Date(Date.now() - DAY_MS), label: 'lapsed' },
      ].map(({ expiryDate, label }) => ({
        name: `${label}.${NAME}`,
        labelhash: labelhash(label),
        owner: CONNECTED,
        protocol: 'v2',
        expiryDate,
      }))

      renderRoute()

      const table = await screen.findByRole('table')
      await waitFor(() =>
        expect(hasRolesParams).toHaveBeenCalledWith(
          expect.objectContaining({ roles: ['ROLE_RENEW'] }),
        ),
      )
      await waitFor(() =>
        expect(
          within(table)
            .queryAllByRole('button', { name: /^Change the expiration of / })
            .map((button) => button.getAttribute('aria-label')),
        ).toEqual(
          offered.map((label) => `Change the expiration of ${label}.${NAME}`),
        ),
      )
    },
  )

  it.each([
    [
      'tells a renewer to extend this name instead',
      true,
      `Can’t change the expiration of undated.${NAME}: This subname has no expiration date of its own. It stays active as long as ${NAME} does. To keep it longer, extend ${NAME}.`,
    ],
    ['says nothing to an account without ROLE_RENEW', false, null],
  ])(
    'on a subname with no expiry of its own, %s',
    async (_, hasRenewRole, hint) => {
      hasRootRenew = hasRenewRole
      subnames = [
        {
          name: `undated.${NAME}`,
          labelhash: labelhash('undated'),
          owner: CONNECTED,
          protocol: 'v2',
          expiryDate: null,
        },
      ]

      renderRoute()

      const table = await screen.findByRole('table')
      await waitFor(() =>
        expect(
          within(table).getByText(`undated.${NAME}`).closest('tr'),
        ).toHaveTextContent(`Expires with ${NAME}`),
      )
      await waitFor(() =>
        expect(
          within(table)
            .queryAllByLabelText(/^Can’t change the expiration of /)
            .map((element) => element.getAttribute('aria-label')),
        ).toEqual(hint ? [hint] : []),
      )
    },
  )

  it('shows a subname with no expiry of its own as lapsing with this name', async () => {
    subnames = [
      {
        name: `undated.${NAME}`,
        labelhash: labelhash('undated'),
        owner: CONNECTED,
        protocol: 'v2',
        expiryDate: null,
      },
    ]

    renderRoute()

    const table = await screen.findByRole('table')
    await waitFor(() =>
      expect(
        within(table).getByText(`undated.${NAME}`).closest('tr'),
      ).toHaveTextContent(`October 13, 2029 · Expires with ${NAME}`),
    )
  })

  it('offers selection only for the rows the account can delete', async () => {
    const otherLabelhash = labelhash('cold')
    subnames = [
      {
        name: ENCODED_SUBNAME,
        labelhash: ENCODED_SUBNAME_LABELHASH,
        owner: CONNECTED,
        protocol: 'v2',
      },
      {
        name: `cold.${NAME}`,
        labelhash: otherLabelhash,
        owner: CONNECTED,
        protocol: 'v2',
      },
    ]
    allowedResources = new Set([BigInt(otherLabelhash).toString()])

    renderRoute()

    // Scoped to the desktop table: the mobile card layout renders the same
    // controls again, and both are present in a test DOM.
    const table = await screen.findByRole('table')

    // The permitted row gets a Delete button; the other one does not.
    await waitFor(() =>
      expect(
        within(table).getByRole('button', { name: `Delete cold.${NAME}` }),
      ).toBeInTheDocument(),
    )
    expect(
      within(table).queryByRole('button', {
        name: `Delete ${ENCODED_SUBNAME}`,
      }),
    ).not.toBeInTheDocument()

    // And only the permitted row can be ticked, so "N selected" is always N
    // names Clear can really act on.
    expect(
      within(table).getAllByRole('checkbox', { name: 'Select row' }),
    ).toHaveLength(1)

    await userEvent.click(
      within(table).getByRole('checkbox', { name: 'Select all' }),
    )
    expect(await screen.findByText('1 selected')).toBeInTheDocument()
  })
})
