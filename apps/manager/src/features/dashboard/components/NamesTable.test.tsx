import {
  type IndexerClient,
  IndexerReadError,
  type NameDetail,
} from '@ens-apps/indexer/reads'
import { fireEvent, screen } from '@testing-library/react'
import { errAsync, okAsync } from 'neverthrow'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { indexer } from '@/lib/indexer'
import { render } from '@/utils/test-utils'
import { NamesTable } from './NamesTable'

const io = vi.hoisted(() => ({
  owner: vi.fn(),
  favorites: vi.fn(),
}))
beforeEach(() => {
  vi.clearAllMocks()
  io.favorites.mockReset()
  io.owner.mockResolvedValue({ protocol: 'v1' })
})

vi.mock(import('@xstate/store-react'), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtom: () => true,
}))
vi.mock('../useDashboardNames', () => ({
  useDashboardAddresses: () => [],
  useDashboardNames: () => ({ total: 0, isComplete: true }),
}))
vi.mock('@/features/bulk-renew', () => ({ BulkRenewDialog: () => null }))
vi.mock('./MyNamesList', () => ({ MyNamesList: () => null }))
vi.mock('../service/queries/getFavorites', () => ({
  favoritesQueryOptions: {
    queryKey: [{ service: 'test-favorites' }],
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
vi.mock('@/lib/indexer', () => ({
  indexer: {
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
}))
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
    render(<NamesTable />)
    expect(indexer.getNames).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /^Favorites/ }))
    await screen.findByText('Showing 1-5 of 7')
    expect(indexer.getNames).not.toHaveBeenCalled()
    expect(io.owner).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(screen.getByText('Showing 6-7 of 7')).toBeInTheDocument()
    expect(screen.getByText('old-5.eth')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'V1' }))
    expect(await screen.findByText('old-0.eth')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Loading...')
    resolveOwner({ protocol: 'v1' })
    expect(await screen.findByText('Showing 1-5 of 6')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'V1' }))
    expect(screen.getByText('Showing 1-5 of 7')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'V2' }))
    expect(await screen.findByText('v2.eth')).toBeInTheDocument()
    expect(screen.getByText('Showing 1-1 of 1')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('Search my names'), {
      target: { value: 'old' },
    })
    expect(
      await screen.findByText('No favorites to display'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Owned' }))
    expect(screen.getByRole('button', { name: 'V1' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(screen.getByRole('button', { name: 'V2' })).toHaveAttribute(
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
    expect(screen.getByText('Showing 1-5 of 1000')).toBeInTheDocument()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Some names could not be loaded',
    )
  })
})
