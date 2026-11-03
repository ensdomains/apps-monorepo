import { QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { okAsync } from 'neverthrow'
import { match } from 'ts-pattern'
import { type Address, maxUint64 } from 'viem'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockTimeZone } from '@/test-utils/mockTimeZone'
import { createTestQueryClient } from '@/test-utils/providers'

const navigate = vi.fn()
const NAME = 'parent.eth'
const CONNECTED: Address = '0x0000000000000000000000000000000000000011'
const OTHER: Address = '0x0000000000000000000000000000000000000022'
const SUBREGISTRY: Address = '0x00000000000000000000000000000000000000bb'

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  useNavigate: () => navigate,
  Navigate: ({ to }: { to: string }) => <div data-testid="navigate">{to}</div>,
  createFileRoute: () => (options: Record<string, unknown>) => ({
    ...options,
    options,
    useParams: () => ({ name: NAME }),
  }),
}))

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>()
  return {
    ...actual,
    useConnection: () => ({ address: CONNECTED, isConnected: true }),
  }
})

vi.mock('@/features/address/components/AddressNameInput', () => ({
  AddressNameInput: () => <input aria-label="owner" />,
}))
vi.mock('@/features/address/hooks/useAddressResolution', () => ({
  useAddressResolution: () => ({ status: 'resolved', address: CONNECTED }),
}))

let protocolVersion: 'ENSv1' | 'ENSv2' = 'ENSv1'
vi.mock('@/features/profile/hooks/useEnsOwner', () => ({
  getEnsOwnerQueryOptions: () => ({
    queryKey: ['ensOwner', NAME, protocolVersion],
    queryFn: () => ({ protocolVersion, owner: CONNECTED }),
  }),
}))

let v1State: Record<string, unknown> | null = null
vi.mock('@/features/transfer/v1/getV1NameState', () => ({
  getV1NameStateQueryOptions: () => ({
    queryKey: ['v1NameState', NAME],
    queryFn: () => v1State,
  }),
}))
let wrapperAccess:
  | { canModifyName: boolean; canModifyParent: boolean }
  | Error = { canModifyName: false, canModifyParent: false }
vi.mock('@/features/transfer/v1/getV1WrapperAccess', () => ({
  getV1WrapperAccessQueryOptions: () => ({
    queryKey: ['v1WrapperAccess', NAME],
    queryFn: async () => {
      if (wrapperAccess instanceof Error) throw wrapperAccess
      return wrapperAccess
    },
  }),
}))

const isRegistryPendingUpgrade = vi.hoisted(() => vi.fn(() => false))
vi.mock('@/features/registry/queries/getIsRegistryPendingUpgrade', () => ({
  getIsRegistryPendingUpgradeQueryOptions: () => ({
    queryKey: ['isRegistryPendingUpgrade'],
    queryFn: () => isRegistryPendingUpgrade(),
  }),
}))

vi.mock('@/features/registry/hooks/useNameRegistryDiscovery', () => ({
  getNameRegistriesQueryOptions: () => ({
    queryKey: ['nameRegistries', NAME],
    queryFn: () => [SUBREGISTRY],
  }),
}))

/** How the label lookup answers: never (a slow read), by failing, or with a status. */
let labelLookup: 'pending' | 'error' | 'available' | 'reserved' | 'registered' =
  'pending'
const labelLookupCalls = vi.fn()
vi.mock('@/features/profile/hooks/useSubnames', () => ({
  getSubnameLabelStatusQueryOptions: (params: Record<string, unknown>) => ({
    queryKey: ['subnameLabelStatus', JSON.stringify(params)],
    queryFn: () => {
      labelLookupCalls()
      return match(labelLookup)
        .with('pending', () => new Promise(() => {}))
        .with('error', () => Promise.reject(new Error('rpc down')))
        .otherwise((status) => Promise.resolve(status))
    },
  }),
}))

/** The connected wallet's root roles on the subregistry. */
let rootRoles: readonly string[] = []
const rootRoleReads = vi.fn()
vi.mock('@/features/roles/hooks/useNameRolesForAccount', () => ({
  getNameRolesForAccountQueryOptions: (params: Record<string, unknown>) => ({
    queryKey: ['nameRolesForAccount', String(params.resource)],
    queryFn: () => {
      rootRoleReads(params)
      return { decoded: rootRoles, raw: 0n }
    },
  }),
}))

vi.mock('@/features/registry/helpers/prepareCreateSubnameSubmit', () => ({
  prepareCreateSubnameSubmit: ({ target }: { target: object }) =>
    okAsync({ ...target, resolverAddress: OTHER }),
}))

/** Whether the creation transaction has gone through. */
let isCreated = false
const createSubname = vi.hoisted(() => vi.fn())
vi.mock('@/features/registry/hooks/useCreateSubname', () => ({
  useCreateSubname: () => ({
    createSubname,
    isPending: false,
    isSuccess: isCreated,
  }),
}))
/** What the wallet can do, as the transaction manager's hooks report it. */
let canBatchAtomically = false
let hasDeclinedUpgrade = false
vi.mock('@ens-apps/transaction-manager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ens-apps/transaction-manager')>()),
  useAtomicBatchSupport: () => canBatchAtomically,
  useHasDeclinedAtomicUpgrade: () => hasDeclinedUpgrade,
}))

type ModalTransaction = { onStart: () => void; onDone: () => void }
/** The transactions the modal was last rendered with. */
let modalTransactions: readonly ModalTransaction[] = []
vi.mock('@/features/transaction-manager/components/TransactionModal', () => ({
  TransactionModal: ({
    transactions,
  }: {
    transactions: readonly ModalTransaction[]
  }) => {
    modalTransactions = transactions
    return (
      <>
        <button type="button" onClick={() => transactions[0].onStart()}>
          Start creation
        </button>
        <button type="button" onClick={() => transactions[0].onDone()}>
          Complete creation
        </button>
      </>
    )
  },
}))
vi.mock('@/features/transaction-manager/hooks/useTransactionModal', () => ({
  useTransactionModal: () => ({
    openModal: vi.fn(),
    closeModal: vi.fn(),
    clearTransaction: vi.fn(),
  }),
}))

const { Route } = await import('./create-subname')
const CreateSubnameRoute = (
  Route as unknown as { component: () => React.ReactElement }
).component

const renderRoute = () => {
  const queryClient = createTestQueryClient()
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <CreateSubnameRoute />
      </QueryClientProvider>,
    ),
  }
}

const v1 = (overrides: Record<string, unknown> = {}) => {
  protocolVersion = 'ENSv1'
  v1State = {
    subject: { kind: 'v1-registry', owner: CONNECTED },
    registration: null,
    resolverAddress: null,
    parent: null,
    ancestorRegistration: null,
    ...overrides,
  }
}

beforeEach(() => {
  protocolVersion = 'ENSv1'
  v1State = null
  wrapperAccess = { canModifyName: false, canModifyParent: false }
  labelLookup = 'pending'
  labelLookupCalls.mockReset()
  rootRoles = []
  rootRoleReads.mockReset()
  isCreated = false
  createSubname.mockReset()
  canBatchAtomically = false
  hasDeclinedUpgrade = false
  modalTransactions = []
})

it.each([
  {
    name: 'parent.eth',
    protocol: 'ENSv2',
    path: '/parent.eth/create-subname',
  },
  {
    name: 'deep.parent.eth',
    protocol: 'ENSv2',
    path: '/deep.parent.eth/create-subname',
  },
  { name: 'parent.eth', protocol: undefined, path: '/parent.eth/subnames' },
  { name: 'parent.eth', protocol: 'ENSv1', path: '/parent.eth/create-subname' },
] as const)(
  'sends the creation URL for $name ($protocol) to $path',
  async ({ name, protocol, path }) => {
    const beforeLoad: unknown = Route.options.beforeLoad
    const root = createRootRoute()
    const subnames = createRoute({
      getParentRoute: () => root,
      path: '/$name/subnames',
    })
    const create = createRoute({
      getParentRoute: () => root,
      path: '/$name/create-subname',
      beforeLoad: ({ params }) => {
        if (typeof beforeLoad === 'function')
          return beforeLoad({ params, context: { protocolVersion: protocol } })
      },
    })
    const router = createRouter({
      routeTree: root.addChildren([subnames, create]),
      history: createMemoryHistory({
        initialEntries: [`/${name}/create-subname`],
      }),
      isServer: false,
    })

    await router.load()

    expect(router.state.location.pathname).toBe(path)
    expect(router.state.matches.at(-1)?.status).toBe('success')
  },
)

describe('create subname under a V1 parent', () => {
  it.each([
    [
      'a wallet that does not hold the name',
      { subject: { kind: 'v1-registry', owner: OTHER } },
      'Only its owner can create subnames',
    ],
    [
      'a .eth 2LD in its grace period',
      { subject: null, registration: 'gracePeriod' },
      'This name is in its grace period',
    ],
    // A lapsed emancipated name has no holder at all, not someone else.
    ['a name nobody holds', { subject: null }, 'Nobody holds this name'],
    [
      'a wrapped name that burned CANNOT_CREATE_SUBDOMAIN',
      {
        subject: {
          kind: 'v1-wrapped',
          owner: CONNECTED,
          fuses: {
            cannotTransfer: false,
            cannotSetResolver: false,
            cannotUnwrap: true,
            cannotCreateSubdomain: true,
            parentCannotControl: true,
          },
          expiry: null,
        },
      },
      'Subnames are locked',
    ],
  ])('refuses %s', async (_, state, title) => {
    v1(state)
    renderRoute()

    expect(await screen.findByText(title)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /create subname/i })).toBeNull()
  })

  it('offers the form to the wrapped holder’s NameWrapper operator', async () => {
    wrapperAccess = { canModifyName: true, canModifyParent: false }
    v1({
      subject: {
        kind: 'v1-wrapped',
        owner: OTHER,
        fuses: {
          cannotTransfer: false,
          cannotSetResolver: false,
          cannotUnwrap: false,
          cannotCreateSubdomain: false,
          parentCannotControl: false,
        },
        expiry: null,
      },
    })
    renderRoute()

    await screen.findByLabelText('Subname')
    expect(screen.queryByText('Only its owner can create subnames')).toBeNull()
  })

  // Only `not-holder` waits on the access read: an approval can't lift anything else.
  it.each([
    ['offers the holder the form', CONNECTED, 'Subname'],
    ['can’t answer a non-holder', OTHER, 'Couldn’t check this name'],
  ])('when the access read fails, %s', async (_, owner, text) => {
    wrapperAccess = new Error('rpc down')
    v1({ subject: { kind: 'v1-registry', owner } })
    renderRoute()

    expect(await screen.findByText(text)).toBeInTheDocument()
  })

  // Protocol terminology: the V1 registry and NameWrapper both call it owner.
  it('labels the new address Owner', async () => {
    v1()
    renderRoute()

    expect(await screen.findByText('Owner')).toBeInTheDocument()
  })

  // setSubnodeRecord would overwrite a subname the lookup has not ruled out.
  it('keeps the submit disabled until the label lookup has answered', async () => {
    v1()
    renderRoute()

    await userEvent.type(await screen.findByLabelText('Subname'), 'sub')

    expect(
      screen.getByRole('button', { name: /create subname/i }),
    ).toBeDisabled()
  })

  it('shows a failed label lookup and retries it', async () => {
    labelLookup = 'error'
    v1()
    renderRoute()

    await userEvent.type(await screen.findByLabelText('Subname'), 'sub')
    expect(
      await screen.findByText(/could not check whether sub\.parent\.eth/i),
    ).toBeInTheDocument()
    const callsBeforeRetry = labelLookupCalls.mock.calls.length

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(labelLookupCalls.mock.calls.length).toBeGreaterThan(callsBeforeRetry)
  })

  describe('sending the create', () => {
    // Waits for the modal to hold `count` transactions, which only a submit settles.
    const submitCreate = async (count: number) => {
      v1()
      labelLookup = 'available'
      const rendered = renderRoute()
      await userEvent.type(await screen.findByLabelText('Subname'), 'sub')
      const button = screen.getByRole('button', { name: /create subname/i })
      await waitFor(() => expect(button).toBeEnabled())
      await userEvent.click(button)
      await waitFor(() => expect(modalTransactions).toHaveLength(count))
      return rendered
    }

    it('sends one bundle on a wallet that can bundle', async () => {
      canBatchAtomically = true
      await submitCreate(1)

      await userEvent.click(
        screen.getByRole('button', { name: 'Start creation' }),
      )

      expect(createSubname).toHaveBeenCalledOnce()
      expect(createSubname).toHaveBeenCalledWith(
        expect.objectContaining({ stepIndex: 0, canBatchAtomically: true }),
      )
    })

    it('sends the transactions one after another otherwise, and opens the subname after the last', async () => {
      await submitCreate(3)

      await userEvent.click(
        screen.getByRole('button', { name: 'Start creation' }),
      )
      act(() => modalTransactions[0]?.onDone())
      act(() => modalTransactions[1]?.onDone())

      expect(
        createSubname.mock.calls.map(([{ stepIndex }]) => stepIndex),
      ).toEqual([0, 1, 2])
      expect(createSubname).toHaveBeenCalledWith(
        expect.objectContaining({ canBatchAtomically: false }),
      )
      expect(navigate).not.toHaveBeenCalled()

      act(() => modalTransactions[2]?.onDone())

      expect(navigate).toHaveBeenCalledWith({
        to: '/$name',
        params: { name: 'sub.parent.eth' },
      })
    })

    // A declined account upgrade sent nothing from the bundle.
    it('falls back to separate transactions once the account upgrade is declined', async () => {
      canBatchAtomically = true
      const { rerender, queryClient } = await submitCreate(1)

      // The hook would re-render the form by itself.
      hasDeclinedUpgrade = true
      rerender(
        <QueryClientProvider client={queryClient}>
          <CreateSubnameRoute />
        </QueryClientProvider>,
      )
      await waitFor(() => expect(modalTransactions).toHaveLength(3))
      await userEvent.click(
        screen.getByRole('button', { name: 'Start creation' }),
      )

      expect(createSubname).toHaveBeenCalledWith(
        expect.objectContaining({ stepIndex: 0, canBatchAtomically: false }),
      )
    })
  })

  it('tells the owner of a half-created subname where to look', async () => {
    labelLookup = 'registered'
    v1()
    renderRoute()

    await userEvent.type(await screen.findByLabelText('Subname'), 'sub')

    expect(
      await screen.findByText('sub.parent.eth is already registered.'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Open sub.parent.eth' }),
    ).toHaveAttribute('href', '/$name')
  })
})

describe('create subname under a V2 parent', () => {
  const typeLabel = async () =>
    userEvent.type(await screen.findByLabelText('Subname'), 'sub')
  const submit = () => screen.getByRole('button', { name: /create subname/i })

  beforeEach(() => {
    protocolVersion = 'ENSv2'
    isRegistryPendingUpgrade.mockReturnValue(false)
  })

  it.each([
    ['is pending an upgrade', () => true],
    [
      'could not be checked',
      () => {
        throw new Error('rpc')
      },
    ],
  ])('pauses creation while the registry %s', async (_case, answer) => {
    isRegistryPendingUpgrade.mockImplementation(answer)
    renderRoute()

    expect(await screen.findByTestId('navigate')).toHaveTextContent(
      '/$name/subnames',
    )
    expect(screen.queryByLabelText('Subname')).not.toBeInTheDocument()
  })

  it('refuses a wallet with neither registrar role on the subregistry root', async () => {
    rootRoles = ['ROLE_UNREGISTER']
    renderRoute()

    expect(
      await screen.findByText('You can’t create subnames here'),
    ).toBeInTheDocument()
    expect(screen.queryByLabelText('Subname')).toBeNull()
    expect(rootRoleReads).toHaveBeenCalledWith(
      expect.objectContaining({ registryAddress: SUBREGISTRY, resource: 0n }),
    )
  })

  it('keeps the submit disabled until the label lookup has answered', async () => {
    rootRoles = ['ROLE_REGISTRAR']
    renderRoute()

    await typeLabel()

    expect(screen.getByText('Owner')).toBeInTheDocument()
    expect(submit()).toBeDisabled()
  })

  it('lets a registrar create an available label', async () => {
    rootRoles = ['ROLE_REGISTRAR']
    labelLookup = 'available'
    renderRoute()

    await typeLabel()

    await waitFor(() => expect(submit()).toBeEnabled())
  })

  it('refuses a reserved label to a wallet without ROLE_REGISTER_RESERVED', async () => {
    rootRoles = ['ROLE_REGISTRAR']
    labelLookup = 'reserved'
    renderRoute()

    await typeLabel()

    expect(
      await screen.findByText(/sub\.parent\.eth is reserved/),
    ).toBeInTheDocument()
    expect(submit()).toBeDisabled()
  })

  it('lets a reserved-registration holder promote a reserved label, and only that', async () => {
    rootRoles = ['ROLE_REGISTER_RESERVED']
    labelLookup = 'reserved'
    const { unmount } = renderRoute()

    await typeLabel()
    await waitFor(() => expect(submit()).toBeEnabled())
    unmount()

    labelLookup = 'available'
    renderRoute()
    await typeLabel()

    expect(
      await screen.findByText(/can only register reserved labels/),
    ).toBeInTheDocument()
    expect(submit()).toBeDisabled()
  })

  it('says a registered label is taken', async () => {
    rootRoles = ['ROLE_REGISTRAR']
    labelLookup = 'registered'
    renderRoute()

    await typeLabel()

    expect(
      await screen.findByText('sub.parent.eth is already registered.'),
    ).toBeInTheDocument()
    expect(submit()).toBeDisabled()
  })

  describe('expiry', () => {
    const NOW = new Date('2027-01-15T12:00:00Z')
    const NOW_SECONDS = BigInt(NOW.getTime() / 1000)

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(NOW)
      // The picker's today is local, so pin it for the dates to hold on any machine.
      mockTimeZone('UTC')
    })

    afterEach(() => {
      vi.useRealTimers()
      vi.restoreAllMocks()
    })

    const create = async (isTicked: boolean) => {
      rootRoles = ['ROLE_REGISTRAR']
      labelLookup = 'available'
      renderRoute()
      await typeLabel()
      await waitFor(() => expect(submit()).toBeEnabled())
      if (isTicked) {
        await userEvent.click(
          screen.getByRole('checkbox', { name: /Set expiration/ }),
        )
      }

      await userEvent.click(submit())
      await userEvent.click(
        screen.getByRole('button', { name: 'Start creation' }),
      )
    }

    it.each([
      ['no expiry of its own when left unticked', false, maxUint64],
      [
        'the date a year out when Set expiration is ticked',
        true,
        NOW_SECONDS + 365n * 86_400n,
      ],
    ])('sends %s', async (_, isTicked, expires) => {
      await create(isTicked)

      expect(createSubname).toHaveBeenCalledWith(
        expect.objectContaining({ expires }),
      )
    })

    it.each([
      [
        'UTC−8 at 20:00, already the next day in UTC',
        'America/Los_Angeles',
        '2027-01-16T04:00:00Z',
      ],
      [
        'UTC+14 at 10:00, still the day before in UTC',
        'Pacific/Kiritimati',
        '2027-01-14T20:00:00Z',
      ],
    ])(
      'keeps the day a year out on its UTC day for a viewer at %s',
      async (_, timeZone, now) => {
        vi.setSystemTime(new Date(now))
        mockTimeZone(timeZone)

        await create(true)

        expect(createSubname).toHaveBeenCalledWith(
          expect.objectContaining({
            expires: BigInt(Date.UTC(2028, 0, 15, 12) / 1000),
          }),
        )
      },
    )
  })

  it('doesn’t call the subname it just created taken', async () => {
    rootRoles = ['ROLE_REGISTRAR']
    labelLookup = 'available'
    const { queryClient } = renderRoute()
    await typeLabel()
    await waitFor(() => expect(submit()).toBeEnabled())

    isCreated = true
    labelLookup = 'registered'
    await queryClient.invalidateQueries()

    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Transaction Complete' }),
      ).toBeDisabled(),
    )
    expect(
      screen.queryByText('sub.parent.eth is already registered.'),
    ).toBeNull()
  })
})

it('opens the newly created child profile after completion', async () => {
  protocolVersion = 'ENSv2'
  rootRoles = ['ROLE_REGISTRAR']
  labelLookup = 'available'
  renderRoute()
  await userEvent.type(await screen.findByLabelText('Subname'), 'child')
  await userEvent.click(
    screen.getByRole('button', { name: 'Complete creation' }),
  )
  expect(navigate).toHaveBeenCalledWith({
    to: '/$name',
    params: { name: 'child.parent.eth' },
  })
})
