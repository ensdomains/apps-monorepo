import {
  QueryClient,
  QueryClientProvider,
  skipToken,
} from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { Suspense } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditProfileDialog } from '@/features/profile/components/dialogs/edit-profile/EditProfileDialog'
import type { ProfileExpiryResult } from '@/features/profile/service/profileExpiry'
import type { ProfileRecordsResult } from '@/features/profile/service/profileRecords'
import type { ProfileRecords } from '@/features/profile/types'
import { getDefaultHeaderCover } from '@/features/profile/utils/defaultHeaderCover'
import { render, stubImagePreload } from '@/utils/test-utils'
import { ProfileView } from './ProfileView'

const mocks = vi.hoisted(() => ({
  getProfileRecords: vi.fn<() => Promise<ProfileRecordsResult>>(),
  expiryFails: false,
  expiry: null as ProfileExpiryResult | null,
  // Overrides `expiry` for the names it lists, such as a subname's parent.
  expiryByName: new Map<string, ProfileExpiryResult>(),
  // Names whose expiry read fails, such as a subname's parent.
  expiryFailsFor: new Set<string>(),
  includeEditor: false,
}))

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useBlocker: () => undefined,
  Link: ({ children }: { readonly children: React.ReactNode }) => (
    <a href="/">{children}</a>
  ),
}))
vi.mock('@/lib/posthog/useMigrationNftEnabled', () => ({
  useMigrationNftEnabled: () => false,
}))
vi.mock('@/lib/smart-account', () => ({
  useSmartAccountContext: () => ({ isConnected: false }),
}))
vi.mock('@/features/migration/hooks/useEligibleV1Names', () => ({
  useEligibleV1Names: () => ({ eligible: [], isPending: false }),
}))
vi.mock(
  '@/features/migration/components/success/CommemorativeNftProfileSection',
  () => ({ CommemorativeNftProfileSection: () => null }),
)

// Keep the query hooks and image resolution real; isolate network-backed
// profile data and features unrelated to displaying the saved images.
vi.mock('@/features/profile/service/profileRecords', () => ({
  profileRecordsQuery: (name: string) => ({
    queryKey: ['profile-records', name],
    queryFn: mocks.getProfileRecords,
  }),
}))
vi.mock('@/features/profile/service/profileOwner', () => ({
  profileOwnerQuery: (name: string) => ({
    queryKey: ['profile-owner', name],
    queryFn: skipToken,
    initialData: mocks.expiryFails
      ? { owner: '0x0000000000000000000000000000000000000001', protocol: 'v2' }
      : null,
  }),
}))
vi.mock('@/features/profile/service/profileExpiry', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/features/profile/service/profileExpiry')
  >()),
  profileExpiryQuery: (name: string) =>
    mocks.expiryFails || mocks.expiryFailsFor.has(name)
      ? {
          queryKey: ['profile-expiry', name],
          queryFn: () => Promise.reject(new Error('indexer down')),
        }
      : {
          queryKey: ['profile-expiry', name],
          queryFn: skipToken,
          initialData: mocks.expiryByName.get(name) ?? mocks.expiry,
        },
}))
vi.mock('@/features/profile/service/profileRegistration', () => ({
  profileRegistrationQuery: (name: string) => ({
    queryKey: ['profile-registration', name],
    queryFn: skipToken,
    initialData: null,
  }),
}))
vi.mock('@/features/profile/service/profileReverseName', () => ({
  profileReverseNameQuery: () => ({
    queryKey: ['profile-reverse-name'],
    queryFn: skipToken,
    initialData: null,
  }),
}))
vi.mock('./ProfileCards', () => ({ ProfileCards: () => null }))
vi.mock('./ProfileStatusBanners', () => ({
  ProfileGracePeriodBanner: () => null,
}))
vi.mock('@/features/migration/components/UpgradeBanner', () => ({
  UpgradeBanner: () => null,
}))
vi.mock('./ProfileActions', () => ({
  ProfileDesktopActions: () => null,
  // Simulate the editor's successful-save callback without a wallet transaction.
  ProfileActions: ({
    onUpdated,
    records,
  }: {
    onUpdated: () => Promise<unknown>
    records: ProfileRecords
  }) => (
    <>
      <button onClick={() => void onUpdated()} type="button">
        Save profile
      </button>
      {mocks.includeEditor ? (
        <EditProfileDialog
          editButtonClassName=""
          name="example.eth"
          onUpdated={onUpdated}
          records={records}
        />
      ) : null}
    </>
  ),
}))

const savedAvatar = 'https://example.com/avatar.png'
const savedHeader = 'https://example.com/header.png'
const updatedAvatar = 'https://example.com/updated-avatar.png'
const updatedHeader = 'https://example.com/updated-header.png'

const imageRecords = (
  avatar: string,
  header: string,
): ProfileRecordsResult => ({
  texts: [
    { key: 'avatar', value: avatar },
    { key: 'header', value: header },
  ],
  coins: [],
})

// The loading skeleton shows the name too; only the full profile has actions.
const profileLoaded = () =>
  screen.findByRole('button', { name: 'Save profile' })

const renderProfile = (name = 'example.eth') =>
  render(
    <Suspense fallback={<p>Loading profile</p>}>
      <ProfileView name={name} />
    </Suspense>,
  )

const expectFallbacks = (container: HTMLElement) => {
  expect(
    screen.getAllByRole('img', { name: 'example.eth pattern' }),
  ).toHaveLength(2)
  expect(
    screen.queryByRole('img', { name: 'example.eth avatar' }),
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('img', { name: 'example.eth banner' }),
  ).not.toBeInTheDocument()
  expect(container.querySelector('img[aria-hidden="true"]')).toHaveAttribute(
    'src',
    getDefaultHeaderCover({}),
  )
}

const expectImages = (
  avatar: string,
  header: string,
  container: HTMLElement,
) => {
  const avatars = screen.getAllByRole('img', { name: 'example.eth avatar' })
  expect(avatars).toHaveLength(2)
  for (const image of avatars) {
    expect(image).toHaveAttribute('src', avatar)
  }
  expect(
    screen.getByRole('img', { name: 'example.eth banner' }),
  ).toHaveAttribute('src', header)
  expect(
    screen.queryByRole('img', { name: 'example.eth pattern' }),
  ).not.toBeInTheDocument()
  expect(container.querySelector('img[aria-hidden="true"]')).toBeNull()
}

describe('ProfileView images', () => {
  const probes = stubImagePreload()

  beforeEach(() => {
    mocks.getProfileRecords.mockReset()
    mocks.getProfileRecords.mockResolvedValue(
      imageRecords(savedAvatar, savedHeader),
    )
  })

  const loadImages = async (avatar: string, header: string) => {
    await waitFor(() => {
      expect(probes.filter(({ src }) => src === avatar)).toHaveLength(2)
      expect(probes.filter(({ src }) => src === header)).toHaveLength(1)
    })
    act(() => {
      for (const probe of probes) {
        if (probe.src === avatar || probe.src === header) {
          probe.dispatchEvent(new Event('load'))
        }
      }
    })
  }

  it('renders saved HTTP avatar and header records after the images load', async () => {
    const { container } = renderProfile()

    await profileLoaded()
    expectFallbacks(container)
    await loadImages(savedAvatar, savedHeader)

    expectImages(savedAvatar, savedHeader, container)
  })

  it('shows the pattern avatars and default cover when image records are missing', async () => {
    mocks.getProfileRecords.mockResolvedValue({ texts: [], coins: [] })
    const { container } = renderProfile()

    await profileLoaded()

    expectFallbacks(container)
    expect(probes.every(({ src }) => src === '')).toBe(true)
  })

  it('updates both rendered images when saving refetches changed records', async () => {
    const { container } = renderProfile()
    await loadImages(savedAvatar, savedHeader)
    expectImages(savedAvatar, savedHeader, container)

    mocks.getProfileRecords.mockResolvedValue(
      imageRecords(updatedAvatar, updatedHeader),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))
    await loadImages(updatedAvatar, updatedHeader)

    expect(mocks.getProfileRecords).toHaveBeenCalledTimes(2)
    expectImages(updatedAvatar, updatedHeader, container)
  })

  it.each([
    { age: 0, reads: 1 },
    { age: 31_000, reads: 2 },
  ])(
    'reuses loader records until stale (age: $age)',
    async ({ age, reads }) => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      const queryKey = ['profile-records', 'example.eth']
      const data = await client.fetchQuery({
        queryKey,
        queryFn: mocks.getProfileRecords,
      })
      client.setQueryData(queryKey, data, { updatedAt: Date.now() - age })
      const { container, unmount } = render(
        <QueryClientProvider client={client}>
          <ProfileView name="example.eth" />
        </QueryClientProvider>,
      )

      await loadImages(savedAvatar, savedHeader)
      expectImages(savedAvatar, savedHeader, container)
      expect(mocks.getProfileRecords).toHaveBeenCalledTimes(reads)

      mocks.getProfileRecords.mockResolvedValue(
        imageRecords(updatedAvatar, updatedHeader),
      )
      await act(() => client.invalidateQueries({ queryKey }))
      await loadImages(updatedAvatar, updatedHeader)
      expectImages(updatedAvatar, updatedHeader, container)
      expect(mocks.getProfileRecords).toHaveBeenCalledTimes(reads + 1)

      unmount()
      client.clear()
    },
  )

  it('restores the fallbacks when saving clears previously loaded image records', async () => {
    const { container } = renderProfile()
    await loadImages(savedAvatar, savedHeader)
    expectImages(savedAvatar, savedHeader, container)

    mocks.getProfileRecords.mockResolvedValue(imageRecords('', ''))
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))

    await waitFor(() => expectFallbacks(container))
    expect(mocks.getProfileRecords).toHaveBeenCalledTimes(2)
  })
})

describe('ProfileView with a constructor text record', () => {
  beforeEach(() => {
    mocks.includeEditor = true
    mocks.getProfileRecords.mockReset()
    mocks.getProfileRecords.mockResolvedValue({
      texts: [{ key: 'constructor', value: 'x' }],
      coins: [],
    })
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
  })

  afterEach(() => {
    mocks.includeEditor = false
    vi.unstubAllGlobals()
  })

  it('renders the profile and opens the Edit Profile dialog', async () => {
    const { container } = renderProfile()

    await profileLoaded()
    fireEvent.click(screen.getByRole('button', { name: /Edit Profile/i }))

    expect(
      await screen.findByRole('button', { name: 'Cancel' }),
    ).toBeInTheDocument()
    expect(container.querySelector('[data-open="true"]')).not.toBeNull()
  })
})

describe('ProfileView expiry read failure', () => {
  beforeEach(() => {
    mocks.expiryFails = true
    mocks.getProfileRecords.mockReset()
    mocks.getProfileRecords.mockResolvedValue({ texts: [], coins: [] })
  })

  afterEach(() => {
    mocks.expiryFails = false
  })

  it('keeps an owned profile visible and says editing is paused', async () => {
    renderProfile()

    expect(
      await screen.findByText(/Couldn’t check when this name expires/),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Failed to load registration data for this name.'),
    ).not.toBeInTheDocument()
  })
})

describe('ProfileView expiry details', () => {
  const expiresAt = new Date('2026-08-29T12:00:00Z')

  const detailValue = (label: string) =>
    screen.getByText(label).parentElement?.nextElementSibling

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    mocks.expiry = {
      expiry: BigInt(expiresAt.getTime() / 1000),
      isNonExpiring: false,
      protocol: 'v1',
    }
    mocks.getProfileRecords.mockReset()
    mocks.getProfileRecords.mockResolvedValue({ texts: [], coins: [] })
  })

  afterEach(() => {
    mocks.expiry = null
    mocks.expiryByName.clear()
    mocks.expiryFailsFor.clear()
    vi.useRealTimers()
  })

  it('shows when a name in grace expired, and beside it when grace ends', async () => {
    vi.setSystemTime(new Date('2026-11-03T12:00:00Z'))
    renderProfile()
    await profileLoaded()

    expect(detailValue('Expires')).toHaveTextContent('Aug 29, 2026')
    expect(detailValue('Grace period ends')).toHaveTextContent('Nov 27, 2026')
  })

  it('shows only the expiry for an active name', async () => {
    vi.setSystemTime(new Date('2026-08-01T12:00:00Z'))
    renderProfile()
    await profileLoaded()

    expect(detailValue('Expires')).toHaveTextContent('Aug 29, 2026')
    expect(screen.queryByText('Grace period ends')).not.toBeInTheDocument()
  })

  it('shows the expiry date, with the time left on hover', async () => {
    vi.setSystemTime(new Date('2026-08-01T12:00:00Z'))
    renderProfile()
    await profileLoaded()

    const expiry = screen.getByText('Aug 29, 2026')
    expect(expiry).toHaveAttribute('dateTime', expiresAt.toISOString())

    fireEvent.pointerMove(expiry, { pointerType: 'mouse' })
    expect(await screen.findByRole('tooltip')).toHaveTextContent('in 28 days')
  })

  it('shows the time left on keyboard focus', async () => {
    vi.setSystemTime(new Date('2026-08-01T12:00:00Z'))
    renderProfile()
    await profileLoaded()

    const expiry = screen.getByRole('button', {
      name: /^Aug 29, 2026\s*, in 28 days$/,
    })
    expect(expiry).toHaveAttribute('type', 'button')
    act(() => expiry.focus())

    expect(document.activeElement).toBe(expiry)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('in 28 days')
  })

  it('keeps the time left current while the page stays open', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date('2026-08-29T11:30:00Z'))
    renderProfile()
    await profileLoaded()
    expect(detailValue('Expires')).toHaveTextContent('in 30 minutes')

    act(() => vi.advanceTimersByTime(60_000))

    expect(detailValue('Expires')).toHaveTextContent('in 29 minutes')
  })

  it('shows how long ago a name in grace expired', async () => {
    vi.setSystemTime(new Date('2026-11-03T12:00:00Z'))
    renderProfile()
    await profileLoaded()

    expect(detailValue('Expires')).toHaveTextContent('2 months ago')
  })

  it('shows a subname’s parent’s expiry when the parent expires first', async () => {
    vi.setSystemTime(new Date('2026-08-01T12:00:00Z'))
    mocks.expiryByName.set('sub.example.eth', {
      expiry: BigInt(new Date('2030-12-02T12:00:00Z').getTime() / 1000),
      isNonExpiring: false,
      protocol: 'v2',
      isSubname: true,
    })
    mocks.expiryByName.set('example.eth', {
      expiry: BigInt(expiresAt.getTime() / 1000),
      isNonExpiring: false,
      protocol: 'v2',
    })
    renderProfile('sub.example.eth')
    await profileLoaded()

    expect(detailValue('Expires')).toHaveTextContent('Aug 29, 2026')
  })

  it('shows a subname’s parent’s expiry when the subname never expires on its own', async () => {
    vi.setSystemTime(new Date('2026-08-01T12:00:00Z'))
    // ENSv2 reads uint64 max for a subname with no expiry of its own.
    mocks.expiryByName.set('sub.example.eth', {
      expiry: 2n ** 64n - 1n,
      isNonExpiring: false,
      protocol: 'v2',
      isSubname: true,
    })
    mocks.expiryByName.set('example.eth', {
      expiry: BigInt(expiresAt.getTime() / 1000),
      isNonExpiring: false,
      protocol: 'v2',
    })
    renderProfile('sub.example.eth')
    await profileLoaded()

    expect(detailValue('Expires')).toHaveTextContent('Aug 29, 2026')
  })

  it('shows no expiry for a subname whose parent’s expiry couldn’t be read, rather than its own', async () => {
    vi.setSystemTime(new Date('2026-08-01T12:00:00Z'))
    mocks.expiryByName.set('sub.example.eth', {
      expiry: BigInt(new Date('2030-12-02T12:00:00Z').getTime() / 1000),
      isNonExpiring: false,
      protocol: 'v2',
      isSubname: true,
    })
    mocks.expiryFailsFor.add('example.eth')
    renderProfile('sub.example.eth')
    await profileLoaded()

    // Let the parent's failed read settle before checking.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

    expect(screen.queryByText('Expires')).not.toBeInTheDocument()
    expect(screen.queryByText('Dec 2, 2030')).not.toBeInTheDocument()
  })
})

describe('ProfileView records read failure', () => {
  beforeEach(() => {
    mocks.getProfileRecords.mockReset()
    mocks.getProfileRecords.mockRejectedValueOnce(new Error('rate limited'))
  })

  it('keeps the profile visible, says why records are missing, and retries', async () => {
    mocks.getProfileRecords.mockResolvedValue(
      imageRecords(savedAvatar, savedHeader),
    )
    renderProfile()

    const retry = await screen.findByRole('button', { name: 'Try again' })
    expect(
      screen.getByText(/Couldn’t load this name’s records/),
    ).toBeInTheDocument()
    expect(screen.getAllByText('example.eth').length).toBeGreaterThan(0)

    fireEvent.click(retry)

    await waitFor(() =>
      expect(
        screen.queryByText(/Couldn’t load this name’s records/),
      ).not.toBeInTheDocument(),
    )
    expect(mocks.getProfileRecords).toHaveBeenCalledTimes(2)
  })
})
