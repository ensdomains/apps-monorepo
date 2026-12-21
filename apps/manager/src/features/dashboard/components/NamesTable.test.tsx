import {
  type IndexerClient,
  IndexerReadError,
  type NameDetail,
  type NameSummary,
} from '@ens-apps/indexer/reads'
import { qk } from '@ens-apps/utils/tanstack-query/queryKey'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { errAsync, okAsync } from 'neverthrow'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { indexer } from '@/lib/indexer'
import { render } from '@/utils/test-utils'
import { invalidateDashboardNames } from '../service/queries/getDashboardNames'
import { NamesTable } from './NamesTable'

const io = vi.hoisted(() => ({
  owner: vi.fn(),
  favorites: vi.fn(),
  isAuthed: { current: true },
  subnamesTotal: { current: 2 },
  isRealHook: { current: false },
  isGraceDown: { current: false },
  hasGraceName: { current: true },
  // The owner's current names, empty until the indexer has them.
  ownerHasNames: { current: false },
  // The protocol the indexer serves `held.eth` under.
  heldAuthority: { current: 'ens_v2' },
  account: '0x0000000000000000000000000000000000000abc',
  smartAccount: '0x0000000000000000000000000000000000000def',
  // The smart account's address, null until it initialises.
  smartAccountAddress: { current: null as string | null },
}))
beforeEach(() => {
  vi.clearAllMocks()
  io.favorites.mockReset()
  io.owner.mockResolvedValue({ protocol: 'v1' })
  io.isAuthed.current = true
  io.subnamesTotal.current = 2
  io.isRealHook.current = false
  io.isGraceDown.current = false
  io.hasGraceName.current = true
  io.ownerHasNames.current = false
  io.heldAuthority.current = 'ens_v2'
  io.smartAccountAddress.current = io.account
})

vi.mock(import('@xstate/store-react'), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtom: () => io.isAuthed.current,
}))
// `isRealHook` is set before render, so the hook order never changes.
vi.mock('../useDashboardNames', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../useDashboardNames')>()
  type Options = Parameters<typeof actual.useDashboardNames>[0]
  const fakeAddresses = () => []
  const fakeNames = (options: Options = {}) => ({
    total: options.isSubnamesOnly ? io.subnamesTotal.current : 5,
    isPending: false,
    isError: false,
    isComplete: true,
  })
  return {
    useDashboardAddresses: () => {
      const readAddresses = io.isRealHook.current
        ? actual.useDashboardAddresses
        : fakeAddresses
      return readAddresses()
    },
    useDashboardNames: (options: Options = {}) => {
      const readNames = io.isRealHook.current
        ? actual.useDashboardNames
        : fakeNames
      return readNames(options)
    },
  }
})
vi.mock('@/lib/smart-account/SmartAccountContext', () => ({
  useSmartAccountContextSafe: () => ({
    accountAddress: io.smartAccountAddress.current,
    ownerAddress: io.account,
  }),
}))
vi.mock('@/features/bulk-renew', () => ({ BulkRenewDialog: () => null }))
// Rows have their own tests; 25 full rows a page pushed these toward the 5s timeout.
vi.mock('./NameRow', () => ({
  NameRow: ({ label }: { readonly label: string }) => <div>{label}</div>,
}))
vi.mock('./MyNamesList', () => ({
  MyNamesList: ({ isSubnamesOnly }: { readonly isSubnamesOnly?: boolean }) => (
    <div data-testid="my-names">
      {isSubnamesOnly ? 'subnames only' : 'every name'}
    </div>
  ),
}))
vi.mock('../service/queries/getFavorites', () => ({
  favoritesQueryOptions: {
    queryKey: [{ service: 'test-favorites' }],
    // As the real options: an empty list until the first read lands.
    placeholderData: [],
    queryFn: async () =>
      io.favorites() ?? [
        ...Array.from({ length: 6 }, (_, index) => ({
          name: `old-${index}.eth`,
          created_at: '2026-01-01',
        })),
        { name: 'v2.eth', created_at: '2026-01-01' },
      ],
  },
}))
vi.mock('@/lib/indexer', () => {
  const summary = (
    name: string,
    overrides: Partial<NameSummary> = {},
  ): NameSummary => ({
    name,
    displayName: name,
    namehash: '0x0a',
    protocol: 'v2',
    relations: ['owner'],
    isPrimary: false,
    isMigrated: false,
    isWrapped: false,
    registrationStatus: 'active',
    expiresAt: null,
    servedExpiry: null,
    graceEndsAt: null,
    registeredAt: null,
    createdAt: null,
    ...overrides,
  })
  const DAY = 86_400
  const isSmartAccount = (address: string) =>
    address.toLowerCase() === io.smartAccount.toLowerCase()
  return {
    indexer: {
      // The owner holds nothing now; the smart account owns `held.eth`.
      getNamesForAddress: vi.fn<IndexerClient['getNamesForAddress']>(
        ({ address, protocol }) => {
          const now = Math.floor(Date.now() / 1000)
          const held = summary('held.eth', {
            protocol: io.heldAuthority.current === 'ens_v1' ? 'v1' : 'v2',
            expiresAt: new Date((now + 300 * DAY) * 1000),
            servedExpiry: BigInt(now + 300 * DAY),
          })
          const items =
            (isSmartAccount(address) || io.ownerHasNames.current) &&
            (protocol === undefined || protocol === held.protocol)
              ? [held]
              : []
          return okAsync({ items, nextCursor: null, totalCount: items.length })
        },
      ),
      // The owner's only other name is an ENSv2 name in grace.
      getGraceNames: vi.fn<IndexerClient['getGraceNames']>(({ address }) => {
        if (io.isGraceDown.current)
          return errAsync(
            new IndexerReadError({ kind: 'unavailable', cause: null }),
          )
        const now = Math.floor(Date.now() / 1000)
        return okAsync(
          io.hasGraceName.current && !isSmartAccount(address)
            ? [
                summary('lapsed.eth', {
                  namehash: '0x09',
                  relations: [],
                  registrationStatus: 'expired',
                  expiresAt: new Date((now - 3 * DAY) * 1000),
                  servedExpiry: BigInt(now - 3 * DAY),
                  graceEndsAt: new Date((now + 25 * DAY) * 1000),
                }),
              ]
            : [],
        )
      }),
      getNames: vi.fn<IndexerClient['getNames']>(({ names }) => {
        if (names.includes('z-missing.eth'))
          return errAsync(
            new IndexerReadError({ kind: 'unavailable', cause: null }),
          )
        return okAsync(
          names.map((name): NameDetail | null =>
            name === 'old-5.eth'
              ? null
              : {
                  name,
                  displayName: name,
                  namehash: '0x01',
                  protocol:
                    name === 'v2.eth' || name.startsWith('a-v2-') ? 'v2' : 'v1',
                  isSupported: true,
                  owner: null,
                  manager: null,
                  registrant: null,
                  resolver: null,
                  registrationStatus: null,
                  expiresAt: null,
                  graceEndsAt: null,
                  registeredAt: null,
                  registrationId: null,
                  createdAt: null,
                  migratedAt: null,
                  unresolvableReason: null,
                  addressCoinTypes: null,
                },
          ),
        )
      }),
    },
  }
})
vi.mock('@/features/profile/service/profileOwner', () => ({
  profileOwnerQuery: (name: string) => ({
    queryKey: [{ service: 'test-owner', name }],
    queryFn: () => io.owner(name),
  }),
}))
vi.mock('@/features/profile/service/profileAvatarRecords', () => ({
  profileAvatarRecordsQuery: (name: string) => ({
    queryKey: [{ service: 'test-records', name }],
    queryFn: async () => ({ texts: [] }),
  }),
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({
    children,
    to,
  }: {
    readonly children: ReactNode
    readonly to: string
  }) => <a href={to}>{children}</a>,
}))

describe('NamesTable version controls', () => {
  it('keeps both version controls and their selection when switching collections', async () => {
    const resolveOwner = vi.fn<(value: { readonly protocol: 'v1' }) => void>()
    io.owner.mockReturnValue(
      new Promise<{ readonly protocol: 'v1' }>((resolve) =>
        resolveOwner.mockImplementation(resolve),
      ),
    )
    // More than a page of favorites, so the version change must leave page 2.
    io.favorites.mockReturnValue([
      ...Array.from({ length: 31 }, (_, index) => ({
        name: `old-${index}.eth`,
        created_at: '2026-01-01',
      })),
      { name: 'v2.eth', created_at: '2026-01-01' },
    ])
    render(<NamesTable />)
    expect(indexer.getNames).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /^Favorites/ }))
    await screen.findByText('Showing 1-25 of 32')
    expect(indexer.getNames).not.toHaveBeenCalled()
    expect(io.owner).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(screen.getByText('Showing 26-32 of 32')).toBeInTheDocument()
    expect(screen.getByText('v2.eth')).toBeInTheDocument()
    expect(screen.queryByText('old-0.eth')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'V1' }))
    expect(await screen.findByText('old-0.eth')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Loading...')
    resolveOwner({ protocol: 'v1' })
    expect(await screen.findByText('Showing 1-25 of 31')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'V1' }))
    expect(screen.getByText('Showing 1-25 of 32')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'V2' }))
    expect(await screen.findByText('v2.eth')).toBeInTheDocument()
    expect(screen.getByText('Showing 1-1 of 1')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('Search my names'), {
      target: { value: 'old' },
    })
    expect(
      await screen.findByText('No favorites to display'),
    ).toBeInTheDocument()
    // Under Owned the chips carry their counts.
    fireEvent.click(screen.getByRole('button', { name: /^Owned/ }))
    expect(screen.getByRole('button', { name: /^V1/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(screen.getByRole('button', { name: /^V2/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    fireEvent.click(screen.getByRole('button', { name: /^Favorites/ }))
    expect(await screen.findByText('v2.eth')).toBeInTheDocument()
    expect(indexer.getNames).toHaveBeenCalledTimes(1)
    expect(io.owner).toHaveBeenCalledTimes(1)
  })

  it('keeps indexed matches when a separate lookup batch fails', async () => {
    io.owner.mockRejectedValue(new Error('Owner unavailable'))
    io.favorites.mockReturnValue([
      ...Array.from({ length: 1000 }, (_, index) => ({
        name: `a-v2-${index}.eth`,
        created_at: '2026-01-01',
      })),
      { name: 'z-missing.eth', created_at: '2026-01-01' },
    ])
    render(<NamesTable />)
    fireEvent.click(screen.getByRole('button', { name: /^Favorites/ }))
    fireEvent.click(screen.getByRole('button', { name: 'V2' }))
    expect(await screen.findByText('a-v2-0.eth')).toBeInTheDocument()
    expect(screen.getByText('Showing 1-25 of 1000')).toBeInTheDocument()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Some names could not be loaded',
    )
  })
})

describe('NamesTable filters', () => {
  it('keeps the Favorites chip while favorites are still loading', () => {
    io.favorites.mockReturnValue(new Promise(() => undefined))
    render(<NamesTable />)

    expect(screen.getByRole('button', { name: /^Favorites/ })).toBeVisible()
  })

  it('hides Favorites while signed out, as it has nothing to show', () => {
    io.isAuthed.current = false
    render(<NamesTable />)

    expect(screen.queryByRole('button', { name: /^Favorites/ })).toBeNull()
  })

  it('offers select-all for every name but not under Subnames', () => {
    render(<NamesTable />)
    expect(
      screen.getByRole('button', { name: 'Select all names' }),
    ).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: /^Subnames/ }))
    expect(
      screen.queryByRole('button', { name: 'Select all names' }),
    ).toBeNull()
  })

  it('does not reopen a filter that emptied once it has names again', () => {
    const { rerender } = render(<NamesTable />)
    fireEvent.click(screen.getByRole('button', { name: /^Subnames/ }))
    expect(screen.getByTestId('my-names')).toHaveTextContent('subnames only')

    io.subnamesTotal.current = 0
    rerender(<NamesTable />)
    expect(screen.getByTestId('my-names')).toHaveTextContent('every name')

    io.subnamesTotal.current = 1
    rerender(<NamesTable />)
    expect(screen.getByTestId('my-names')).toHaveTextContent('every name')
  })

  it('offers Subnames on the owned list only', () => {
    render(<NamesTable />)
    fireEvent.click(screen.getByRole('button', { name: /^Favorites/ }))

    expect(screen.queryByRole('button', { name: /^Subnames/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'V1' })).toBeVisible()
  })

  it('keeps Owned and the chosen scope for a grace-only wallet when the grace read fails, and after it recovers', async () => {
    io.isRealHook.current = true
    io.isGraceDown.current = true
    const client: { current: QueryClient | null } = { current: null }
    const GrabClient = () => {
      client.current = useQueryClient()
      return null
    }
    render(
      <>
        <NamesTable />
        <GrabClient />
      </>,
    )
    const graceStatus = () =>
      client.current
        ?.getQueryCache()
        .findAll({ queryKey: qk('dashboard', 'grace_names') })[0]?.state.status

    // Favorites has names, so a wrong fallback would have somewhere to go.
    await screen.findByRole('button', { name: 'Favorites 7' })
    await waitFor(() => expect(graceStatus()).toBe('error'))
    expect(screen.getByRole('button', { name: /^Owned/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByTestId('my-names')).toBeInTheDocument()
    // The scope the user picks while grace is failing survives the recovery.
    fireEvent.click(screen.getByRole('button', { name: /^V2/ }))
    expect(screen.getByRole('button', { name: /^V2/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    io.isGraceDown.current = false
    await act(async () => {
      if (client.current) await invalidateDashboardNames(client.current)
    })
    expect(
      await screen.findByRole('button', { name: 'Owned 1' }),
    ).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'V2 1' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByTestId('my-names')).toBeInTheDocument()
  })

  it('keeps Owned while the smart account address resolves, and shows its names once it arrives', async () => {
    io.isRealHook.current = true
    io.hasGraceName.current = false
    io.smartAccountAddress.current = null
    const view = render(<NamesTable />)

    // Favorites has names, so a wrong fallback would have somewhere to go.
    await screen.findByRole('button', { name: 'Favorites 7' })
    expect(screen.getByRole('button', { name: /^Owned/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByTestId('my-names')).toBeInTheDocument()

    io.smartAccountAddress.current = io.smartAccount
    view.rerender(<NamesTable />)
    expect(
      await screen.findByRole('button', { name: 'Owned 1' }),
    ).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('my-names')).toBeInTheDocument()
  })

  it('falls back to Favorites for accounts without names, but not for the next accounts', async () => {
    io.isRealHook.current = true
    io.hasGraceName.current = false
    const view = render(<NamesTable />)

    // These accounts are resolved and own nothing, so Favorites opens.
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Favorites 7' }),
      ).toHaveAttribute('aria-pressed', 'true'),
    )
    expect(screen.queryByRole('button', { name: /^Owned/ })).toBeNull()

    io.smartAccountAddress.current = io.smartAccount
    view.rerender(<NamesTable />)
    expect(
      await screen.findByRole('button', { name: 'Owned 1' }),
    ).toHaveAttribute('aria-pressed', 'true')
  })

  it('shows Owned again once its names load after reading none at first', async () => {
    io.isRealHook.current = true
    io.hasGraceName.current = false
    const client: { current: QueryClient | null } = { current: null }
    const GrabClient = () => {
      client.current = useQueryClient()
      return null
    }
    render(
      <>
        <NamesTable />
        <GrabClient />
      </>,
    )

    // Owned reads none yet, so the table shows Favorites without saving it.
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Favorites 7' }),
      ).toHaveAttribute('aria-pressed', 'true'),
    )

    io.ownerHasNames.current = true
    await act(async () => {
      if (client.current) await invalidateDashboardNames(client.current)
    })
    expect(
      await screen.findByRole('button', { name: 'Owned 1' }),
    ).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('my-names')).toBeInTheDocument()
  })

  it('keeps V1 and a selected V1 scope while the smart account, which holds the only V1 name, resolves', async () => {
    io.isRealHook.current = true
    io.hasGraceName.current = false
    io.heldAuthority.current = 'ens_v1'
    io.smartAccountAddress.current = null
    const view = render(<NamesTable />)

    await screen.findByRole('button', { name: 'Favorites 7' })
    fireEvent.click(await screen.findByRole('button', { name: /^V1/ }))
    // Give the owner's own V1 read, which answers with none, time to land.
    await screen.findByRole('button', { name: 'Favorites 7' })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(screen.getByRole('button', { name: /^V1/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    io.smartAccountAddress.current = io.smartAccount
    view.rerender(<NamesTable />)
    expect(await screen.findByRole('button', { name: 'V1 1' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('hides an empty Subnames chip even when the grace read fails', async () => {
    io.isRealHook.current = true
    io.isGraceDown.current = true
    render(<NamesTable />)

    await screen.findByRole('button', { name: 'Favorites 7' })
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /^Subnames/ })).toBeNull(),
    )
    // Grace can add second-level names, so Owned stays unknown and shown.
    expect(screen.getByRole('button', { name: /^Owned/ })).toBeVisible()
  })
})
