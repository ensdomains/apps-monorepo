import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ok } from 'neverthrow'
import { type Address, zeroAddress } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RegistryRootRoles } from '@/features/roles/hooks/useRegistryRootRoleHolders'
import { createTestQueryClient } from '@/test-utils/providers'

const CONNECTED: Address = '0x0000000000000000000000000000000000000011'
const PARENT_REGISTRY: Address = '0x00000000000000000000000000000000000000aa'
const PREVIOUS_REGISTRY: Address = '0x00000000000000000000000000000000000000bb'
const LIVE_REGISTRY: Address = '0x00000000000000000000000000000000000000cc'
const OTHER_ACCOUNT: Address = '0x0000000000000000000000000000000000000022'

let connectedAccount: Address | undefined = CONNECTED
vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>()
  return { ...actual, useConnection: () => ({ address: connectedAccount }) }
})

const discoverRegistries = vi.fn()
vi.mock('@/features/registry/hooks/useNameRegistryDiscovery', () => ({
  getNameRegistriesQueryOptions: ({ name }: { name: string }) => ({
    queryKey: ['nameRegistries', name] as const,
    queryFn: () => discoverRegistries(),
  }),
}))

const toastWarning = vi.fn()
vi.mock('sonner', () => ({
  toast: { warning: (...args: unknown[]) => toastWarning(...args) },
}))

vi.mock('@/features/registry/hooks/useHasRoles', () => ({
  getHasRolesQueryOptions: () => ({
    queryKey: ['hasRoles'] as const,
    queryFn: () => true,
  }),
}))

const readIsPendingUpgrade = vi.fn()
vi.mock('@/features/registry/queries/getIsRegistryPendingUpgrade', () => ({
  getIsRegistryPendingUpgradeQueryOptions: ({
    registryAddress,
  }: {
    registryAddress: Address
  }) => ({
    queryKey: ['isPendingUpgrade', registryAddress] as const,
    queryFn: () => readIsPendingUpgrade(registryAddress),
  }),
}))

const readIsUntrusted = vi.fn()
vi.mock('@/features/registry/hooks/useIsUntrustedRegistry', () => ({
  getIsUntrustedRegistryQueryOptions: ({ address }: { address: Address }) => ({
    queryKey: ['isUntrusted', address] as const,
    queryFn: () => readIsUntrusted(address),
  }),
}))

const readRootRoles = vi.fn()
vi.mock('@/features/roles/hooks/useRegistryRootRoleHolders', () => ({
  getRegistryRootRolesQueryOptions: ({
    registryAddress,
  }: {
    registryAddress: Address
  }) => ({
    queryKey: ['rootRoles', registryAddress] as const,
    queryFn: () => readRootRoles(registryAddress),
  }),
}))

vi.mock('@/features/roles/components/RoleAccountBadge', () => ({
  RoleAccountBadge: ({ account }: { account: Address }) => (
    <span>{account}</span>
  ),
}))

const readSubregistry = vi.fn()
vi.mock('@/features/registry/helpers/readSubregistry', () => ({
  readSubregistry: (params: unknown) => readSubregistry(params),
}))

const setSubregistry = vi.fn()
vi.mock('@/features/registry/hooks/useSetSubregistry', () => ({
  useSetSubregistry: () => ({ setSubregistry }),
}))

const openModal = vi.fn()
const closeModal = vi.fn()
vi.mock('@/features/transaction-manager/hooks/useTransactionModal', () => ({
  useTransactionModal: () => ({
    openModal,
    closeModal,
    clearTransaction: vi.fn(),
  }),
}))

vi.mock('@/features/transaction-manager/hooks/useFlowAttempt', () => ({
  useFlowAttempt: () => ({
    scope: { account: CONNECTED.toLowerCase(), nonce: 'scope1' },
    start: openModal,
    end: vi.fn(),
  }),
}))

// Exposes each step's `onStart`, which is how the modal drives the write.
vi.mock('@/features/transaction-manager/components/TransactionModal', () => ({
  TransactionModal: ({
    transactions,
  }: {
    transactions: readonly {
      id: string
      onStart?: () => void | Promise<void>
    }[]
  }) => (
    <>
      {transactions.map((transaction) => (
        <button
          key={transaction.id}
          type="button"
          onClick={() => transaction.onStart?.()}
        >
          start:{transaction.id}
        </button>
      ))}
    </>
  ),
}))

const { RestorePreviousRegistry } = await import('./RestorePreviousRegistry')

const run = () => {
  const user = userEvent.setup()
  const queryClient = createTestQueryClient()
  render(
    <QueryClientProvider client={queryClient}>
      <RestorePreviousRegistry
        name="foo.eth"
        previousRegistry={PREVIOUS_REGISTRY}
      />
    </QueryClientProvider>,
  )
  const restoreButton = () =>
    screen.getByRole('button', { name: /restore previous registry/i })
  return {
    // A disabled button with the same name shows while the checks load.
    restore: async () => {
      await waitFor(() => expect(restoreButton()).toBeEnabled())
      await user.click(restoreButton())
    },
    startWrite: async () =>
      user.click(screen.getByRole('button', { name: /^start:/ })),
    queryClient,
  }
}

beforeEach(() => {
  connectedAccount = CONNECTED
  discoverRegistries
    .mockReset()
    .mockResolvedValue([zeroAddress, PARENT_REGISTRY, PARENT_REGISTRY])
  readIsPendingUpgrade.mockReset().mockResolvedValue(false)
  readIsUntrusted.mockReset().mockResolvedValue(false)
  readRootRoles.mockReset().mockResolvedValue({
    holders: [{ account: CONNECTED, roles: ['ROLE_REGISTRAR'] }],
    areOperatorRolesUnlisted: false,
  } satisfies RegistryRootRoles)
  toastWarning.mockReset()
  readSubregistry.mockReset()
  setSubregistry.mockReset()
  openModal.mockReset()
  closeModal.mockReset()
})

/** Restore into an empty slot, up to the write. */
const restoreIntoEmptySlot = async () => {
  readSubregistry.mockResolvedValue(ok(zeroAddress))
  const { restore, startWrite } = run()
  await restore()
  await waitFor(() => expect(openModal).toHaveBeenCalledOnce())
  await startWrite()
}

describe('RestorePreviousRegistry', () => {
  it('points the name back at the previous registry while its slot is empty', async () => {
    await restoreIntoEmptySlot()

    await waitFor(() => expect(setSubregistry).toHaveBeenCalledOnce())
    expect(setSubregistry.mock.calls[0]?.[0]).toBe(PREVIOUS_REGISTRY)
    expect(readSubregistry).toHaveBeenCalledWith({
      registryAddress: PARENT_REGISTRY,
      label: 'foo',
    })
  })

  // The refetch a landed restore triggers unmounts this view, and with it the
  // modal's Done, so the shared modal must not be left open behind it.
  it('closes the shared modal as soon as the restore lands', async () => {
    setSubregistry.mockImplementation(
      (_registry: Address, options?: { onSuccess?: () => void }) =>
        options?.onSuccess?.(),
    )
    await restoreIntoEmptySlot()

    await waitFor(() => expect(closeModal).toHaveBeenCalledOnce())
  })

  it('refuses to restore over a registry configured since the page loaded', async () => {
    readSubregistry.mockResolvedValue(ok(LIVE_REGISTRY))
    const { restore } = run()

    await restore()

    await waitFor(() => expect(toastWarning).toHaveBeenCalledOnce())
    expect(openModal).not.toHaveBeenCalled()
    expect(setSubregistry).not.toHaveBeenCalled()
  })

  it('explains, rather than going blank, when the parent registry is unknown', async () => {
    discoverRegistries.mockResolvedValue([
      zeroAddress,
      zeroAddress,
      zeroAddress,
    ])
    run()

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /restore previous registry/i }),
    ).not.toBeInTheDocument()
  })

  it('re-checks before the write, refusing a slot filled meanwhile', async () => {
    readSubregistry
      .mockResolvedValueOnce(ok(zeroAddress))
      .mockResolvedValue(ok(LIVE_REGISTRY))
    const { restore, startWrite } = run()

    await restore()
    await waitFor(() => expect(openModal).toHaveBeenCalledOnce())
    await startWrite()

    await waitFor(() => expect(toastWarning).toHaveBeenCalledOnce())
    expect(setSubregistry).not.toHaveBeenCalled()
  })

  it.each([
    { holder: OTHER_ACCOUNT, isTold: true },
    { holder: CONNECTED, isTold: false },
  ])(
    'lists the previous registry root role holders and still offers the restore (says the connected account is not one: $isTold)',
    async ({ holder, isTold }) => {
      readRootRoles.mockResolvedValue({
        holders: [{ account: holder, roles: ['ROLE_REGISTRAR'] }],
        areOperatorRolesUnlisted: false,
      } satisfies RegistryRootRoles)
      readSubregistry.mockResolvedValue(ok(zeroAddress))
      const { restore } = run()

      expect(await screen.findByText(holder)).toBeInTheDocument()
      expect(readRootRoles).toHaveBeenCalledWith(PREVIOUS_REGISTRY)
      expect(screen.queryByText(/not one of them/i) !== null).toBe(isTold)

      await restore()
      await waitFor(() => expect(openModal).toHaveBeenCalledOnce())
    },
  )

  it.each<{
    case: string
    connected: Address | undefined
    roots: RegistryRootRoles
    shown: string | RegExp
  }>([
    {
      case: 'that no account holds root roles',
      connected: CONNECTED,
      roots: { holders: [], areOperatorRolesUnlisted: false },
      shown: /no account holds root roles/i,
    },
    {
      case: 'that the list may be partial',
      connected: CONNECTED,
      roots: {
        holders: [{ account: CONNECTED, roles: ['ROLE_REGISTRAR'] }],
        areOperatorRolesUnlisted: true,
      },
      shown: /may not be listed/i,
    },
    {
      case: 'the holders to a visitor with no wallet',
      connected: undefined,
      roots: {
        holders: [{ account: OTHER_ACCOUNT, roles: ['ROLE_REGISTRAR'] }],
        areOperatorRolesUnlisted: false,
      },
      shown: OTHER_ACCOUNT,
    },
  ])(
    'shows $case without singling out the connected account',
    async ({ connected, roots, shown }) => {
      connectedAccount = connected
      readRootRoles.mockResolvedValue(roots)
      run()

      expect(await screen.findByText(shown)).toBeInTheDocument()
      expect(screen.queryByText(/not one of them/i)).not.toBeInTheDocument()
    },
  )

  it('blocks the restore while the previous registry has to be upgraded', async () => {
    readIsPendingUpgrade.mockResolvedValue(true)
    run()

    expect(
      await screen.findByText(/has to be upgraded before a name can use it/i),
    ).toBeInTheDocument()
    expect(readIsPendingUpgrade).toHaveBeenCalledWith(PREVIOUS_REGISTRY)
    expect(
      screen.getByRole('button', { name: /restore previous registry/i }),
    ).toBeDisabled()
  })

  it('warns when the previous registry runs an untrusted implementation', async () => {
    readIsUntrusted.mockResolvedValue(true)
    run()

    expect(await screen.findByText('Untrusted registry')).toBeInTheDocument()
    expect(readIsUntrusted).toHaveBeenCalledWith(PREVIOUS_REGISTRY)
  })

  it.each([
    { pending: 'upgrade check', read: readIsPendingUpgrade },
    { pending: 'root role holders', read: readRootRoles },
  ])('waits for the $pending before offering the restore', async ({ read }) => {
    read.mockReturnValue(new Promise(() => {}))
    run()

    expect(
      await screen.findByText('Checking the previous registry...'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /restore previous registry/i }),
    ).toBeDisabled()
  })

  it('pauses the restore when the upgrade check fails', async () => {
    readIsPendingUpgrade.mockRejectedValue(new Error('read failed'))
    run()

    expect(
      await screen.findByText(
        /couldn't check whether the previous registry has to be upgraded/i,
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /restore previous registry/i }),
    ).toBeDisabled()
  })

  it('still offers the restore when the root role holders cannot be read', async () => {
    readRootRoles.mockRejectedValue(new Error('read failed'))
    readSubregistry.mockResolvedValue(ok(zeroAddress))
    const { restore } = run()

    expect(
      await screen.findByText(
        /couldn't check who controls the previous registry/i,
      ),
    ).toBeInTheDocument()
    await restore()
    await waitFor(() => expect(openModal).toHaveBeenCalledOnce())
  })

  it('stops an open restore when the upgrade check fails before it is sent', async () => {
    readSubregistry.mockResolvedValue(ok(zeroAddress))
    const { restore, startWrite, queryClient } = run()
    await restore()
    await waitFor(() => expect(openModal).toHaveBeenCalledOnce())

    readIsPendingUpgrade.mockRejectedValue(new Error('read failed'))
    await queryClient.refetchQueries({ queryKey: ['isPendingUpgrade'] })
    await screen.findByText(
      /couldn't check whether the previous registry has to be upgraded/i,
    )
    await startWrite()

    await waitFor(() => expect(closeModal).toHaveBeenCalledOnce())
    expect(setSubregistry).not.toHaveBeenCalled()
  })
})
